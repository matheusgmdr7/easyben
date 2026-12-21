import { NextResponse } from "next/server"
import { supabaseAdmin } from "@/lib/supabase-admin"
import { getCurrentTenantId } from "@/lib/tenant-query-helper"
import { resolveTenantIdForAdministradora } from "@/lib/resolve-tenant-administradora"
import { validarCPF } from "@/utils/validacoes"
import { FinanceirasService } from "@/services/financeiras-service"
import AsaasServiceInstance from "@/services/asaas-service"
import type { AsaasCustomer, AsaasCharge } from "@/services/asaas-service"
import { FaturasService } from "@/services/faturas-service"
import { gatewayAsaasComoNoBanco } from "@/lib/fatura-filtro-financeira"
import { dispararPrimeiroBoletoGeradoSafe } from "@/lib/whatsapp-billing/trigger-hooks"
import { calcularProRataFatura, textoDescricaoProRata } from "@/lib/desconto-pro-rata-fatura"
import {
  carregarVidasGrupoParaIsolamento,
  gravarIsolamentoNasVidas,
  vidaIdsPorClienteAdministradora,
} from "@/lib/isolamento-faturamento"

/** Telefone em `telefones` (JSONB) ou chaves comuns em `dados_adicionais`. */
function extrairTelefoneBeneficiario(telefones: unknown, dadosAdicionais: unknown): string {
  if (Array.isArray(telefones)) {
    for (const item of telefones) {
      if (item == null) continue
      if (typeof item === "string") {
        const s = item.trim()
        if (s) return s
      }
      if (typeof item === "object") {
        const o = item as Record<string, unknown>
        const n = o.numero ?? o.telefone ?? o.phone ?? o.celular
        if (n != null && String(n).trim()) return String(n).trim()
      }
    }
  }
  if (dadosAdicionais && typeof dadosAdicionais === "object") {
    const rec = dadosAdicionais as Record<string, unknown>
    for (const c of [
      rec["Telefone"],
      rec["telefone"],
      rec["Celular"],
      rec["celular"],
      rec["WhatsApp"],
      rec["whatsapp"],
      rec["Fone"],
      rec["fone"],
    ]) {
      if (c != null && String(c).trim()) return String(c).trim()
    }
  }
  return ""
}

/** Dígitos BR: remove 55 inicial se houver. */
function normalizarDigitosTelefoneBr(raw: string): string {
  let d = String(raw || "").replace(/\D/g, "")
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2)
  return d
}

/** Campos aceitos pelo Asaas em clientes (mobilePhone = celular 11 dígitos; phone = fixo 10). */
function patchTelefoneAsaas(telefoneRaw: string): Partial<AsaasCustomer> | null {
  const d = normalizarDigitosTelefoneBr(telefoneRaw)
  if (d.length === 11) return { mobilePhone: d }
  if (d.length === 10) return { phone: d }
  if (d.length >= 8 && d.length <= 9) return { phone: d }
  return null
}

function isErroClienteRemovidoAsaas(mensagem: string): boolean {
  const m = mensagem.toLowerCase()
  return (
    m.includes("invalid_customer") ||
    m.includes("cliente removido") ||
    m.includes("removed customer") ||
    m.includes("não é possível criar uma cobrança para um cliente removido")
  )
}

async function limparAsaasCustomerIdSalvo(clienteAdministradoraId: string, tenantId: string): Promise<void> {
  await supabaseAdmin
    .from("clientes_administradoras")
    .update({ asaas_customer_id: null })
    .eq("id", clienteAdministradoraId)
    .eq("tenant_id", tenantId)
}

type DependenteValor = { nome: string; valor_mensal: number }

/**
 * Dependentes ATIVOS vinculados ao CPF do titular (só entram no boleto se ativos).
 * Prefere o mesmo grupo; se não houver, usa ativos do mesmo CPF na administradora.
 */
async function buscarDependentesValorFamiliar(params: {
  administradoraId: string
  tenantId: string
  cpfTitularDigitos: string
  grupoIdPreferencial?: string | null
}): Promise<DependenteValor[]> {
  const cpf = String(params.cpfTitularDigitos || "").replace(/\D/g, "")
  if (cpf.length !== 11) return []

  const base = () =>
    supabaseAdmin
      .from("vidas_importadas")
      .select("nome, valor_mensal, cpf_titular, grupo_id, ativo")
      .eq("administradora_id", params.administradoraId)
      .eq("tenant_id", params.tenantId)
      .eq("tipo", "dependente")
      .neq("ativo", false)

  let { data: deps } = await base().eq("cpf_titular", cpf)

  // Fallback: cpf_titular com máscara no banco
  if (!deps?.length) {
    const amplo = await base().limit(5000)
    deps = (amplo.data || []).filter(
      (d) => String((d as { cpf_titular?: string }).cpf_titular || "").replace(/\D/g, "") === cpf
    )
  }

  const lista = (deps || []) as Array<{
    nome?: string
    valor_mensal?: number | null
    grupo_id?: string | null
  }>

  const grupoPref = params.grupoIdPreferencial ? String(params.grupoIdPreferencial) : ""
  const noGrupo = grupoPref ? lista.filter((d) => String(d.grupo_id || "") === grupoPref) : []
  const escolhidos = noGrupo.length > 0 ? noGrupo : lista

  return escolhidos.map((d) => ({
    nome: String(d.nome || "").trim(),
    valor_mensal: Number(d.valor_mensal) || 0,
  }))
}

/** Valor base do boleto = titular + dependentes (quando houver vidas importadas). */
async function resolverValorFamiliarBoleto(params: {
  administradoraId: string
  tenantId: string
  valorTitular: number
  cpfTitularDigitos: string
  grupoIdPreferencial?: string | null
  log: (msg: string, data?: unknown) => void
}): Promise<{ valorBase: number; dependentesNomes: string[] }> {
  const deps = await buscarDependentesValorFamiliar({
    administradoraId: params.administradoraId,
    tenantId: params.tenantId,
    cpfTitularDigitos: params.cpfTitularDigitos,
    grupoIdPreferencial: params.grupoIdPreferencial,
  })
  const somaDeps = deps.reduce((acc, d) => acc + (Number(d.valor_mensal) || 0), 0)
  const valorTitular = Number(params.valorTitular) || 0
  const valorBase = valorTitular + somaDeps
  const dependentesNomes = deps.map((d) => d.nome).filter(Boolean)
  params.log("Valor familiar (titular + dependentes)", {
    valor_titular: valorTitular,
    qtd_dependentes: deps.length,
    soma_dependentes: somaDeps,
    valor_base: valorBase,
    dependentes: dependentesNomes,
  })
  return { valorBase: valorBase > 0 ? valorBase : valorTitular, dependentesNomes }
}

/** Se o customer existir mas estiver removido no Asaas, tenta restaurar; senão retorna null. */
async function validarOuRestaurarCustomerAsaas(
  customerId: string,
  log: (msg: string, data?: unknown) => void
): Promise<string | null> {
  try {
    const cust = await AsaasServiceInstance.getCustomer(String(customerId))
    if (cust.deleted !== true) return String(customerId)
    log("asaas_customer_id removido no Asaas, tentando restaurar", { customerId })
    try {
      const restored = await AsaasServiceInstance.restoreCustomer(String(customerId))
      const id = restored.id ? String(restored.id) : String(customerId)
      log("Cliente Asaas restaurado", { customerId: id })
      return id
    } catch (restoreErr) {
      log("Falha ao restaurar cliente removido no Asaas", restoreErr)
      return null
    }
  } catch {
    log("asaas_customer_id ignorado (não existe na conta Asaas desta financeira)", { customerId })
    return null
  }
}

type ResolverCustomerAsaasParams = {
  idParaFatura: string
  tenantId: string
  nome: string
  cpf: string
  email: string
  telefone: string
  customerIdInicial?: string | null
  log: (msg: string, data?: unknown) => void
}

async function resolverCustomerIdAsaas(params: ResolverCustomerAsaasParams): Promise<string> {
  const { idParaFatura, tenantId, nome, cpf, email, telefone, log } = params
  let customerId = params.customerIdInicial ? String(params.customerIdInicial).trim() : ""
  if (!customerId) customerId = ""

  if (customerId) {
    const validado = await validarOuRestaurarCustomerAsaas(customerId, log)
    if (validado) customerId = validado
    else {
      customerId = ""
      await limparAsaasCustomerIdSalvo(idParaFatura, tenantId)
    }
  }

  const cpfApenasDigitos = (cpf || "").replace(/\D/g, "")

  if (!customerId && cpfApenasDigitos.length === 11) {
    try {
      const existente = await AsaasServiceInstance.getCustomerByCpfCnpj(cpfApenasDigitos)
      if (existente?.id) {
        if (existente.deleted === true) {
          const restaurado = await validarOuRestaurarCustomerAsaas(String(existente.id), log)
          if (restaurado) customerId = restaurado
        } else {
          customerId = String(existente.id)
          log("Cliente encontrado no Asaas por CPF", { customerId })
        }
      }
    } catch (buscaErr) {
      log("AVISO: falha ao buscar cliente por CPF no Asaas (seguindo para criação)", buscaErr)
    }
  }

  if (!customerId) {
    if (cpfApenasDigitos.length !== 11) {
      throw new Error(
        "O Asaas exige CPF válido (11 dígitos). Informe o CPF do beneficiário no cadastro (vida importada ou proposta) e tente novamente."
      )
    }
    if (!validarCPF(cpfApenasDigitos)) {
      throw new Error(
        "O CPF do beneficiário é inválido (dígitos verificadores incorretos). Corrija o CPF no cadastro do beneficiário e tente novamente."
      )
    }
    log("Criando cliente no Asaas (createCustomer)")
    const cpfParaAsaas = String(cpfApenasDigitos).replace(/\D/g, "").slice(0, 11)
    const asaasCustomer: AsaasCustomer = {
      name: nome || "Cliente",
      cpfCnpj: cpfParaAsaas,
      email: email || undefined,
      externalReference: idParaFatura,
    }
    const telPatch = patchTelefoneAsaas(String(telefone || ""))
    if (telPatch) Object.assign(asaasCustomer, telPatch)

    const customer = await AsaasServiceInstance.createCustomer(asaasCustomer)
    customerId = String(customer.id || "")
    log("Cliente Asaas criado", { customerId, telefone_enviado_gateway: !!telPatch })
  } else {
    const telPatch = patchTelefoneAsaas(String(telefone || ""))
    if (telPatch) {
      try {
        await AsaasServiceInstance.updateCustomer(String(customerId), telPatch)
        log("Cliente Asaas: telefone sincronizado no gateway", { customerId })
      } catch (syncErr) {
        log("AVISO: não foi possível atualizar telefone do cliente no Asaas (cobrança segue normalmente)", syncErr)
      }
    }
  }

  if (!customerId) {
    throw new Error("Não foi possível obter ou criar o cliente no Asaas.")
  }

  await supabaseAdmin
    .from("clientes_administradoras")
    .update({ asaas_customer_id: customerId })
    .eq("id", idParaFatura)
    .eq("tenant_id", tenantId)

  return customerId
}

function extrairColunaInexistenteFaturas(mensagem: string | undefined): string | null {
  const txt = String(mensagem || "")
  const m = txt.match(/column\s+"?([a-zA-Z0-9_]+)"?\s+of relation/i)
  if (m?.[1]) return m[1]
  const m2 = txt.match(/Could not find the ['"]([a-zA-Z0-9_]+)['"] column/i)
  return m2?.[1] || null
}

/**
 * Atualiza `faturas` removendo do payload colunas que ainda não existem no banco (migrations pendentes).
 * Não interrompe a geração do boleto no Asaas: a cobrança já foi criada.
 */
async function atualizarFaturaComFallbackColunas(
  faturaId: string,
  payload: Record<string, unknown>,
  log: (msg: string, data?: unknown) => void,
  contexto: string
): Promise<{ ok: boolean; colunasOmitidas: string[] }> {
  const colunasOmitidas: string[] = []
  let p = { ...payload }
  for (let i = 0; i < 14; i++) {
    const { error } = await supabaseAdmin.from("faturas").update(p).eq("id", faturaId)
    if (!error) return { ok: true, colunasOmitidas }
    const col = extrairColunaInexistenteFaturas(error.message)
    if (col && Object.prototype.hasOwnProperty.call(p, col)) {
      colunasOmitidas.push(col)
      log(`AVISO: coluna faturas.${col} ausente; regravando sem ela (${contexto})`, {
        message: error.message,
      })
      delete p[col]
      continue
    }
    log(`AVISO: não foi possível atualizar fatura (${contexto})`, { code: error.code, message: error.message })
    return { ok: false, colunasOmitidas }
  }
  return { ok: false, colunasOmitidas }
}

/**
 * Geração de boleto (Asaas + fatura). Usada pela rota POST e por gerar-boletos-lote sem chamadas HTTP internas (evita 504).
 */
export async function gerarBoletoAdministradora(body: Record<string, unknown>): Promise<NextResponse> {
  const log = (msg: string, data?: unknown) => {
    if (data !== undefined) console.log(`[gerar-boleto] ${msg}`, data)
    else console.log(`[gerar-boleto] ${msg}`)
  }
  try {
    log("Body recebido (sem dados sensíveis)", {
      administradora_id: body.administradora_id,
      financeira_id: body.financeira_id,
      cliente_administradora_id: body.cliente_administradora_id ? `${String(body.cliente_administradora_id).slice(0, 20)}...` : null,
      valor: body.valor,
      vencimento: body.vencimento,
      tem_descricao: !!body.descricao,
    })

    const {
      administradora_id,
      financeira_id,
      cliente_administradora_id,
      valor,
      vencimento,
      descricao,
      cliente_nome: bodyClienteNome,
      cliente_email: bodyClienteEmail,
      cliente_telefone: bodyClienteTelefone,
      dia_vencimento: bodyDiaVencimento,
      taxa_administracao: bodyTaxaAdministracao,
      permitir_duplicata_mes: bodyPermitirDuplicataMes,
      motivo_segunda_via: bodyMotivoSegundaVia,
      aplicar_pro_rata: bodyAplicarProRata,
      dias_ativos: bodyDiasAtivos,
      valor_cheio: bodyValorCheio,
      liberar_isolamento: bodyLiberarIsolamento,
    } = body

    const permitirDuplicataMes = bodyPermitirDuplicataMes === true || bodyPermitirDuplicataMes === "true"
    const motivoSegundaVia = String(bodyMotivoSegundaVia || "").trim()

    if (
      !administradora_id ||
      !financeira_id ||
      !cliente_administradora_id ||
      valor == null ||
      !vencimento
    ) {
      return NextResponse.json(
        { error: "administradora_id, financeira_id, cliente_administradora_id, valor e vencimento são obrigatórios" },
        { status: 400 }
      )
    }

    const tenantId = administradora_id
      ? await resolveTenantIdForAdministradora(String(administradora_id))
      : await getCurrentTenantId()
    const aplicarProRata = bodyAplicarProRata === true || bodyAplicarProRata === "true"
    const valorCheioNum = Number(bodyValorCheio ?? valor)
    const proRata = aplicarProRata ? calcularProRataFatura(valorCheioNum, bodyDiasAtivos) : null
    const valorNum = proRata ? proRata.valorCobrado : Number(valor)
    if (isNaN(valorNum) || valorNum <= 0) {
      return NextResponse.json({ error: "Valor inválido" }, { status: 400 })
    }
    const vencimentoIso = String(vencimento).slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimentoIso)) {
      return NextResponse.json({ error: "Vencimento inválido. Use o formato YYYY-MM-DD." }, { status: 400 })
    }

    // Taxa de administração: usar valor do body (modal) se informado; senão usar config da administradora
    let taxaAdministracao = 0
    if (bodyTaxaAdministracao != null && bodyTaxaAdministracao !== "" && !Number.isNaN(Number(bodyTaxaAdministracao))) {
      taxaAdministracao = Number(bodyTaxaAdministracao)
    } else {
      const { data: configFinanceira } = await supabaseAdmin
        .from("administradoras_config_financeira")
        .select("taxa_administracao, configuracoes_adicionais")
        .eq("administradora_id", administradora_id)
        .maybeSingle()
      if (configFinanceira) {
        const cfg = configFinanceira as Record<string, unknown>
        taxaAdministracao = Number(cfg.taxa_administracao ?? 0) || 0
        if (taxaAdministracao === 0 && cfg.configuracoes_adicionais && typeof cfg.configuracoes_adicionais === "object") {
          const add = (cfg.configuracoes_adicionais as Record<string, unknown>).taxa_administracao
          taxaAdministracao = Number(add ?? 0) || 0
        }
      }
    }
    // Fonte de verdade do boleto: `valor` (ou pró-rata pontual). Cadastro/mensalidade não é alterado.
    let valorTotalBoleto = valorNum + taxaAdministracao
    let valorCadastroFamiliar: number | null = null
    log("Valor boleto", { valor_base: valorNum, taxa_administracao: taxaAdministracao, valor_total: valorTotalBoleto })

    // Carregar financeira (deve ser da mesma administradora)
    log("Carregando financeira", { financeira_id, administradora_id })
    const financeira = await FinanceirasService.buscarPorId(financeira_id, administradora_id)
    if (!financeira) {
      log("Financeira não encontrada")
      return NextResponse.json({ error: "Financeira não encontrada" }, { status: 404 })
    }
    log("Financeira carregada", {
      id: financeira.id,
      nome: financeira.nome,
      instituicao: financeira.instituicao_financeira,
      ambiente: financeira.ambiente,
      api_key_preenchida: !!financeira.api_key,
      api_key_tamanho: financeira.api_key?.length ?? 0,
    })
    if (financeira.instituicao_financeira?.toLowerCase() !== "asaas") {
      return NextResponse.json(
        { error: "Apenas integração com Asaas está disponível no momento" },
        { status: 400 }
      )
    }
    if (!financeira.api_key) {
      log("API Key da financeira está vazia")
      return NextResponse.json(
        { error: "A financeira selecionada não possui API Key configurada" },
        { status: 400 }
      )
    }

    let clienteAdm: { id: string; administradora_id: string; proposta_id: string | null } | null = null
    let nome = ""
    let cpf = ""
    let email = ""
    let telefone = ""
    let idParaFatura = cliente_administradora_id
    let produtoNome: string | null = null
    let dependentesNomes: string[] = []

    if (String(cliente_administradora_id).startsWith("vida:")) {
      const vidaId = String(cliente_administradora_id).replace(/^vida:/, "")
      const { data: vida, error: errVida } = await supabaseAdmin
        .from("vidas_importadas")
        .select(
          "id, nome, cpf, valor_mensal, emails, telefones, dados_adicionais, cliente_administradora_id, grupo_id, produto_id"
        )
        .eq("id", vidaId)
        .eq("administradora_id", administradora_id)
        .eq("tenant_id", tenantId)
        .maybeSingle()

      if (errVida || !vida) {
        return NextResponse.json({ error: "Beneficiário (vida importada) não encontrado" }, { status: 404 })
      }

      const vidaAny = vida as Record<string, unknown>
      nome = (vidaAny.nome as string) || "Beneficiário"
      cpf = vidaAny.cpf ? String(vidaAny.cpf).replace(/\D/g, "") : ""
      if (!cpf || cpf.length !== 11) {
        const adic = vidaAny.dados_adicionais
        if (adic && typeof adic === "object") {
          const rec = adic as Record<string, unknown>
          const cpfAdic = rec["CPF"] ?? rec.Cpf ?? rec.cpf
          if (cpfAdic != null) cpf = String(cpfAdic).replace(/\D/g, "")
        }
      }
      const grupoIdVida = vidaAny.grupo_id as string | undefined
      const produtoIdVida = vidaAny.produto_id as string | undefined
      const dataVigenciaVida = (() => {
        const adic = vidaAny.dados_adicionais
        if (!adic || typeof adic !== "object") return null
        const rec = adic as Record<string, unknown>
        const vigRaw = rec["data_vigencia"] ?? rec["Data Vigência"] ?? rec["dataVigencia"]
        const vig = String(vigRaw || "").slice(0, 10)
        return /^\d{4}-\d{2}-\d{2}$/.test(vig) ? vig : null
      })()
      const diaVencimentoVida = (() => {
        const diaBody = String(bodyDiaVencimento || "").replace(/\D/g, "").padStart(2, "0").slice(-2)
        if (diaBody === "01" || diaBody === "10") return Number(diaBody)
        const adic = vidaAny.dados_adicionais
        if (!adic || typeof adic !== "object") return null
        const rec = adic as Record<string, unknown>
        const diaRaw = rec["dia_vencimento"] ?? rec["Dia Vencimento"] ?? rec["diaVencimento"]
        const dia = String(diaRaw || "").replace(/\D/g, "").padStart(2, "0").slice(-2)
        return dia === "01" || dia === "10" ? Number(dia) : null
      })()
      if (produtoIdVida) {
        const { data: prod } = await supabaseAdmin
          .from("produtos_contrato_administradora")
          .select("nome")
          .eq("id", produtoIdVida)
          .maybeSingle()
        if (prod && (prod as any).nome) produtoNome = (prod as any).nome
      }
      // Nomes/valores familiares para descrição e cadastro; o valor do boleto permanece o do body.
      const valorTitularVida = Number(vidaAny.valor_mensal) || 0
      if (cpf && valorTitularVida > 0) {
        const familiar = await resolverValorFamiliarBoleto({
          administradoraId: String(administradora_id),
          tenantId,
          valorTitular: valorTitularVida,
          cpfTitularDigitos: cpf,
          grupoIdPreferencial: grupoIdVida,
          log,
        })
        dependentesNomes = familiar.dependentesNomes
        if (familiar.valorBase > 0) valorCadastroFamiliar = familiar.valorBase
      } else if (cpf) {
        const deps = await buscarDependentesValorFamiliar({
          administradoraId: String(administradora_id),
          tenantId,
          cpfTitularDigitos: cpf,
          grupoIdPreferencial: grupoIdVida,
        })
        dependentesNomes = deps.map((d) => d.nome).filter(Boolean)
      }
      const emls = vidaAny.emails
      if (Array.isArray(emls) && emls[0]) email = String(emls[0])
      else {
        const adic = vidaAny.dados_adicionais
        if (adic && typeof adic === "object") {
          const rec = adic as Record<string, unknown>
          const e = rec["E-mail"] ?? rec.E_mail ?? rec.Email ?? rec.email
          if (e != null) email = String(e)
        }
      }
      telefone = extrairTelefoneBeneficiario(vidaAny.telefones, vidaAny.dados_adicionais)

      const caIdExistente = vidaAny.cliente_administradora_id
      if (caIdExistente) {
        const { data: ca } = await supabaseAdmin
          .from("clientes_administradoras")
          .select("id, administradora_id, proposta_id")
          .eq("id", caIdExistente)
          .eq("tenant_id", tenantId)
          .maybeSingle()
        if (ca) {
          clienteAdm = ca as { id: string; administradora_id: string; proposta_id: string | null }
          idParaFatura = ca.id
          const valorMensalCadastro =
            valorCadastroFamiliar != null && valorCadastroFamiliar > 0
              ? Number(valorCadastroFamiliar.toFixed(2))
              : Number(vidaAny.valor_mensal) || null
          const syncPayload: Record<string, unknown> = {}
          // Não grava o valor do boleto (pode ser desconto pontual) como mensalidade do contrato.
          if (valorMensalCadastro != null && valorMensalCadastro > 0) {
            syncPayload.valor_mensal = valorMensalCadastro
          }
          if (diaVencimentoVida) syncPayload.dia_vencimento = diaVencimentoVida
          if (dataVigenciaVida) syncPayload.data_vigencia = dataVigenciaVida
          if (vidaAny.corretor_id) syncPayload.corretor_id = vidaAny.corretor_id
          if (Object.keys(syncPayload).length > 0) {
            await supabaseAdmin
              .from("clientes_administradoras")
              .update(syncPayload)
              .eq("id", ca.id)
              .eq("tenant_id", tenantId)
          }
        }
      }

      if (!clienteAdm) {
        const dataVig = new Date()
        const dataVen = new Date(vencimentoIso)
        const valorMensalCadastro =
          valorCadastroFamiliar != null && valorCadastroFamiliar > 0
            ? Number(valorCadastroFamiliar.toFixed(2))
            : Number(vidaAny.valor_mensal) || valorNum
        const payloadCa: Record<string, unknown> = {
          administradora_id,
          tenant_id: tenantId,
          numero_contrato: `IMP-${vidaId.slice(0, 8)}`,
          data_vencimento: dataVen.toISOString().slice(0, 10),
          dia_vencimento: diaVencimentoVida ?? Number(vencimentoIso.slice(8, 10)),
          data_vigencia: dataVigenciaVida ?? dataVig.toISOString().slice(0, 10),
          valor_mensal: valorMensalCadastro,
          status: "ativo",
          corretor_id: vidaAny.corretor_id || null,
        }
        const { data: novoCa, error: errInsert } = await supabaseAdmin
          .from("clientes_administradoras")
          .insert(payloadCa)
          .select("id, administradora_id, proposta_id")
          .single()

        if (errInsert || !novoCa) {
          console.error("Erro ao criar cliente_administradora para vida:", errInsert)
          return NextResponse.json(
            { error: "Não foi possível vincular o beneficiário para fatura. Execute o script adicionar-coluna-cliente-administradora-vidas-importadas.sql e torne proposta_id opcional em clientes_administradoras se necessário." },
            { status: 500 }
          )
        }
        clienteAdm = novoCa as { id: string; administradora_id: string; proposta_id: string | null }
        idParaFatura = novoCa.id
        await supabaseAdmin
          .from("vidas_importadas")
          .update({ cliente_administradora_id: novoCa.id })
          .eq("id", vidaId)
          .eq("tenant_id", tenantId)
      }
    } else {
      const { data: ca, error: errCliente } = await supabaseAdmin
        .from("clientes_administradoras")
        .select("id, administradora_id, proposta_id")
        .eq("id", cliente_administradora_id)
        .eq("administradora_id", administradora_id)
        .eq("tenant_id", tenantId)
        .single()

      if (errCliente) {
        const msg = String(errCliente.message || "")
        const naoEncontrado =
          errCliente.code === "PGRST116" || /no rows|0 rows/i.test(msg)
        if (naoEncontrado) {
          return NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 })
        }
        log("Erro ao buscar clientes_administradoras (não é 'não encontrado')", {
          code: errCliente.code,
          message: errCliente.message,
        })
        return NextResponse.json(
          { error: msg || "Erro ao buscar cliente para fatura" },
          { status: 500 }
        )
      }
      if (!ca) {
        return NextResponse.json({ error: "Cliente não encontrado" }, { status: 404 })
      }
      clienteAdm = ca as { id: string; administradora_id: string; proposta_id: string | null }
      idParaFatura = cliente_administradora_id

      if (clienteAdm.proposta_id) {
        const { data: proposta } = await supabaseAdmin
          .from("propostas")
          .select("nome, cpf, email, telefone")
          .eq("id", clienteAdm.proposta_id)
          .eq("tenant_id", tenantId)
          .single()
        if (proposta) {
          nome = (proposta as any).nome || ""
          cpf = ((proposta as any).cpf || "").replace(/\D/g, "")
          email = (proposta as any).email || ""
          telefone = (proposta as any).telefone || ""
        }
      }
      if (!nome) {
        const { data: caNum } = await supabaseAdmin
          .from("clientes_administradoras")
          .select("numero_contrato")
          .eq("id", cliente_administradora_id)
          .single()
        nome = (caNum as any)?.numero_contrato ? `Cliente ${(caNum as any).numero_contrato}` : "Cliente"
      }
      // Cliente pode ser de vida importada (sem proposta_id): buscar CPF/nome/email/telefone + valor familiar
      {
        const { data: vidaVinculada } = await supabaseAdmin
          .from("vidas_importadas")
          .select(
            "id, nome, cpf, emails, telefones, dados_adicionais, valor_mensal, grupo_id, tipo, produto_id"
          )
          .eq("cliente_administradora_id", cliente_administradora_id)
          .eq("administradora_id", administradora_id)
          .eq("tenant_id", tenantId)
          .neq("ativo", false)
          .order("tipo", { ascending: false }) // 'titular' depois de 'dependente' em ASC... preferir titular
          .limit(5)

        const vidasCa = (vidaVinculada || []) as Array<Record<string, unknown>>
        const vidaTitular =
          vidasCa.find((v) => String(v.tipo || "").toLowerCase() === "titular") || vidasCa[0] || null

        if (vidaTitular) {
          const v = vidaTitular
          if (!nome || nome.startsWith("Cliente ")) nome = (v.nome as string) || nome
          let cpfVida = v.cpf ? String(v.cpf).replace(/\D/g, "") : ""
          if (!cpfVida || cpfVida.length !== 11) {
            const adic = v.dados_adicionais
            if (adic && typeof adic === "object") {
              const rec = adic as Record<string, unknown>
              const cpfAdic = rec["CPF"] ?? rec.Cpf ?? rec.cpf
              if (cpfAdic != null) cpfVida = String(cpfAdic).replace(/\D/g, "")
            }
          }
          if (cpfVida && cpfVida.length === 11) cpf = cpfVida
          if (!email && (v.emails as string[])?.[0]) email = String((v.emails as string[])[0])
          else if (!email && v.dados_adicionais && typeof v.dados_adicionais === "object") {
            const rec = v.dados_adicionais as Record<string, unknown>
            const e = rec["E-mail"] ?? rec.E_mail ?? rec.Email ?? rec.email
            if (e != null) email = String(e)
          }
          if (!telefone) {
            const t = extrairTelefoneBeneficiario(v.telefones, v.dados_adicionais)
            if (t) telefone = t
          }
          if (!produtoNome && v.produto_id) {
            const { data: prod } = await supabaseAdmin
              .from("produtos_contrato_administradora")
              .select("nome")
              .eq("id", v.produto_id)
              .maybeSingle()
            if (prod && (prod as { nome?: string }).nome) produtoNome = (prod as { nome: string }).nome
          }

          // Mantém valor do body no boleto; familiar só para descrição e sync de mensalidade cadastrada.
          const valorTitularVida = Number(v.valor_mensal) || 0
          if (cpf && cpf.length === 11 && valorTitularVida > 0) {
            const familiar = await resolverValorFamiliarBoleto({
              administradoraId: String(administradora_id),
              tenantId,
              valorTitular: valorTitularVida,
              cpfTitularDigitos: cpf,
              grupoIdPreferencial: (v.grupo_id as string) || null,
              log,
            })
            dependentesNomes = familiar.dependentesNomes
            if (familiar.valorBase > 0) {
              valorCadastroFamiliar = familiar.valorBase
              await supabaseAdmin
                .from("clientes_administradoras")
                .update({ valor_mensal: Number(familiar.valorBase.toFixed(2)) })
                .eq("id", cliente_administradora_id)
                .eq("tenant_id", tenantId)
            }
          } else if (cpf && cpf.length === 11) {
            // Sem valor na vida: só preenche nomes dos dependentes na descrição (mantém valor do body)
            const deps = await buscarDependentesValorFamiliar({
              administradoraId: String(administradora_id),
              tenantId,
              cpfTitularDigitos: cpf,
              grupoIdPreferencial: (v.grupo_id as string) || null,
            })
            dependentesNomes = deps.map((d) => d.nome).filter(Boolean)
          }
        }
      }
    }

    // Usar nome/email/telefone enviados pelo modal (titular) quando fornecidos — assim cliente_nome na fatura fica igual ao exibido
    if (bodyClienteNome != null && String(bodyClienteNome).trim() !== "") nome = String(bodyClienteNome).trim()
    if (bodyClienteEmail != null && bodyClienteEmail !== "") email = String(bodyClienteEmail)
    if (bodyClienteTelefone != null && bodyClienteTelefone !== "") telefone = String(bodyClienteTelefone)

    // Configurar Asaas com a API key da financeira
    log("Configurando Asaas", { ambiente: financeira.ambiente || "producao" })
    // Regra mensal: um cliente só pode ter uma fatura por mês.
    const [ano, mes] = vencimentoIso.split("-").map(Number)
    const inicioMes = `${ano}-${String(mes).padStart(2, "0")}-01`
    const fimMes = `${ano}-${String(mes).padStart(2, "0")}-${String(new Date(ano, mes, 0).getDate()).padStart(2, "0")}`
    const { data: faturaMesExistente } = await supabaseAdmin
      .from("faturas")
      .select("id, numero_fatura, status, vencimento")
      .eq("cliente_administradora_id", idParaFatura)
      .eq("administradora_id", administradora_id)
      .eq("tenant_id", tenantId)
      .gte("vencimento", inicioMes)
      .lte("vencimento", fimMes)
      .order("vencimento", { ascending: false })
      .limit(1)
      .maybeSingle()

    if (faturaMesExistente && !permitirDuplicataMes) {
      return NextResponse.json(
        {
          error:
            `Este cliente já possui boleto/fatura para ${String(mes).padStart(2, "0")}/${ano}. ` +
            `Confirme a geração de segunda via ou exclua o boleto atual.`,
          fatura_existente_id: faturaMesExistente.id,
          fatura_existente_numero: faturaMesExistente.numero_fatura,
          fatura_existente_status: faturaMesExistente.status,
          fatura_existente_vencimento: faturaMesExistente.vencimento,
          codigo: "fatura_mes_existente",
        },
        { status: 409 }
      )
    }

    if (faturaMesExistente && permitirDuplicataMes) {
      log("Segunda via no mesmo mês autorizada", {
        fatura_existente_id: faturaMesExistente.id,
        motivo: motivoSegundaVia || null,
      })
    }

    AsaasServiceInstance.setApiKey(financeira.api_key, financeira.ambiente || "producao")

    const cpfApenasDigitos = (cpf || "").replace(/\D/g, "")

    const { data: caCompleto } = await supabaseAdmin
      .from("clientes_administradoras")
      .select("asaas_customer_id")
      .eq("id", idParaFatura)
      .single()

    const customerIdSalvo = (caCompleto as { asaas_customer_id?: string | null } | null)?.asaas_customer_id
    log("Cliente para fatura", {
      idParaFatura,
      nome,
      tem_cpf: !!cpf,
      cpf_digitos: cpfApenasDigitos ? `${cpfApenasDigitos.slice(0, 3)}***${cpfApenasDigitos.slice(-2)}` : null,
      tem_email: !!email,
      tem_telefone: !!String(telefone || "").trim(),
      asaas_customer_id_existente: customerIdSalvo ?? null,
      financeira: financeira.nome,
    })

    let customerId: string
    try {
      customerId = await resolverCustomerIdAsaas({
        idParaFatura,
        tenantId,
        nome,
        cpf,
        email,
        telefone,
        customerIdInicial: customerIdSalvo,
        log,
      })
    } catch (resolveErr) {
      const resolveMsg = resolveErr instanceof Error ? resolveErr.message : String(resolveErr)
      if (/cpf|asaas exige|inválido|não foi possível obter/i.test(resolveMsg)) {
        return NextResponse.json({ error: resolveMsg }, { status: 400 })
      }
      throw resolveErr
    }

    // Texto enviado ao Asaas na cobrança (aparece na fatura/boleto do gateway): apenas dados comerciais.
    // financeira_id, gateway_nome e rótulos "Asaas - …" ficam só na tabela `faturas` (metadados internos).
    let descricaoBoleto = descricao?.trim()
    if (!descricaoBoleto) {
      const partes: string[] = []
      if (produtoNome) partes.push(`Produto: ${produtoNome}`)
      partes.push(`Titular: ${nome || "Cliente"}`)
      if (dependentesNomes.length > 0) partes.push(`Dependentes: ${dependentesNomes.join(", ")}`)
      if (taxaAdministracao > 0) partes.push(`Taxa de administração: R$ ${taxaAdministracao.toFixed(2)}`)
      descricaoBoleto = partes.length > 0 ? partes.join(". ") : `Mensalidade - ${nome || "Cliente"}`
    }

    if (proRata) {
      const txt = textoDescricaoProRata(proRata)
      if (txt) descricaoBoleto = descricaoBoleto ? `${descricaoBoleto}. ${txt}` : txt
    }

    if (permitirDuplicataMes && faturaMesExistente) {
      const prefixoSegundaVia = motivoSegundaVia
        ? `[Segunda via] ${motivoSegundaVia}`
        : "[Segunda via]"
      descricaoBoleto = descricaoBoleto
        ? `${prefixoSegundaVia} — ${descricaoBoleto}`
        : prefixoSegundaVia
    }

    const charge: AsaasCharge = {
      customer: customerId,
      billingType: "BOLETO",
      value: valorTotalBoleto,
      dueDate: vencimentoIso,
      description: descricaoBoleto,
      /** Referência interna (ex.: cliente); não envia nome da financeira nem gateway_nome. */
      externalReference: idParaFatura,
    }
    log("Criando cobrança no Asaas (createCharge)", { customer: customerId, value: valorTotalBoleto, dueDate: charge.dueDate })
    let chargeResponse: Awaited<ReturnType<typeof AsaasServiceInstance.createCharge>>
    try {
      chargeResponse = await AsaasServiceInstance.createCharge(charge)
    } catch (chargeErr) {
      const chargeMsg = chargeErr instanceof Error ? chargeErr.message : String(chargeErr)
      if (!isErroClienteRemovidoAsaas(chargeMsg)) throw chargeErr
      log("Cobrança rejeitada: cliente removido no Asaas; re-resolvendo customer e tentando novamente", {
        customerId,
      })
      await limparAsaasCustomerIdSalvo(idParaFatura, tenantId)
      customerId = await resolverCustomerIdAsaas({
        idParaFatura,
        tenantId,
        nome,
        cpf,
        email,
        telefone,
        customerIdInicial: null,
        log,
      })
      charge.customer = customerId
      chargeResponse = await AsaasServiceInstance.createCharge(charge)
    }
    log("Cobrança Asaas criada", { chargeId: chargeResponse.id, bankSlipUrl: !!chargeResponse.bankSlipUrl })

    const fatura = await FaturasService.criar(
      {
        cliente_administradora_id: idParaFatura,
        administradora_id,
        cliente_id: (cpf && cpf.replace(/\D/g, "")) || idParaFatura,
        cliente_nome: nome || "Cliente",
        cliente_email: email || "",
        cliente_telefone: telefone || "",
        proposta_id: clienteAdm?.proposta_id ?? undefined,
        valor_original: valorTotalBoleto,
        data_vencimento: vencimentoIso,
        observacoes: descricaoBoleto || "",
      },
      supabaseAdmin
    )

    const chargeResp = chargeResponse as Record<string, unknown>;
    const chargeIdRaw = chargeResponse.id ? String(chargeResponse.id).trim() : "";
    const chargeIdSlug = chargeIdRaw.replace(/^pay_/, "");
    const baseUrlBoleto = "https://www.asaas.com/b/pdf/";
    const baseUrlInvoice = "https://www.asaas.com/i/";
    const urlBoleto = (chargeResponse.bankSlipUrl && String(chargeResponse.bankSlipUrl).trim()) || (chargeIdSlug ? baseUrlBoleto + chargeIdSlug : "");
    const urlInvoice = (chargeResponse.invoiceUrl && String(chargeResponse.invoiceUrl).trim()) || (chargeIdSlug ? baseUrlInvoice + chargeIdSlug : "") || urlBoleto;
    const urlPayment = (chargeResponse.paymentLink && String(chargeResponse.paymentLink).trim()) || urlInvoice || urlBoleto;

    const gatewayNomeGravacao = gatewayAsaasComoNoBanco(String(financeira.nome || "Financeira"))
    const updatePayload: Record<string, unknown> = {
      financeira_id: String(financeira_id),
      gateway_id: chargeResponse.id,
      gateway_nome: gatewayNomeGravacao,
      asaas_charge_id: chargeResponse.id,
      numero_fatura: chargeResponse.invoiceNumber || fatura.numero_fatura,
    }
    if (chargeResp.identificationField != null) updatePayload.boleto_linha_digitavel = String(chargeResp.identificationField)
    if (chargeResp.nossoNumero != null) {
      updatePayload.boleto_codigo_barras = String(chargeResp.nossoNumero)
      updatePayload.boleto_codigo = String(chargeResp.nossoNumero)
    }
    if (urlBoleto) updatePayload.asaas_boleto_url = urlBoleto
    if (urlInvoice) updatePayload.asaas_invoice_url = urlInvoice
    if (urlPayment) updatePayload.asaas_payment_link = urlPayment
    if (urlBoleto) updatePayload.boleto_url = urlBoleto

    const upd = await atualizarFaturaComFallbackColunas(fatura.id, updatePayload, log, "pós-boleto")
    const avisoSchema =
      upd.colunasOmitidas.includes("gateway_nome") || upd.colunasOmitidas.includes("financeira_id")
        ? "Execute no Supabase scripts/adicionar-colunas-boleto-faturas.sql e scripts/adicionar-coluna-financeira-id-faturas.sql; sem essas colunas o filtro por financeira no dashboard não enxerga a fatura."
        : undefined

    const deveLiberarIsolamento = bodyLiberarIsolamento === true || bodyLiberarIsolamento === "true"
    if (deveLiberarIsolamento && cliente_administradora_id) {
      try {
        const grupoIdVida = String((await supabaseAdmin
          .from("vidas_importadas")
          .select("grupo_id")
          .eq("cliente_administradora_id", idParaFatura)
          .limit(1)
          .maybeSingle()).data?.grupo_id || "")
        if (grupoIdVida) {
          const vidasGrupo = await carregarVidasGrupoParaIsolamento(grupoIdVida, String(administradora_id))
          const ids = vidaIdsPorClienteAdministradora(vidasGrupo, [String(idParaFatura)])
          if (ids.length) await gravarIsolamentoNasVidas({ vidaIds: ids, isolamento: null })
        }
      } catch (libErr) {
        log("AVISO: não foi possível liberar isolamento após gerar boleto", libErr)
      }
    }

    dispararPrimeiroBoletoGeradoSafe({
      faturaId: fatura.id,
      clienteAdministradoraId: idParaFatura,
      administradoraId: administradora_id,
      clienteNome: nome || "Cliente",
      telefone: telefone || "",
      valor: valorTotalBoleto,
      vencimento: vencimentoIso,
      linkBoleto: urlBoleto || undefined,
      numeroFatura: String(updatePayload.numero_fatura ?? fatura.numero_fatura ?? ""),
    })

    return NextResponse.json({
      success: true,
      fatura_id: fatura.id,
      cliente_administradora_id: idParaFatura,
      numero_fatura: updatePayload.numero_fatura ?? fatura.numero_fatura,
      valor: valorTotalBoleto,
      vencimento: vencimentoIso,
      boleto_url: urlBoleto || undefined,
      invoice_url: urlInvoice || undefined,
      payment_link: urlPayment || undefined,
      ...(avisoSchema ? { aviso_schema: avisoSchema, colunas_nao_gravadas: upd.colunasOmitidas } : {}),
    });
  } catch (e: unknown) {
    console.error("[gerar-boleto] Erro ao gerar boleto:", e)
    const msg = e instanceof Error ? e.message : "Erro ao gerar boleto"
    if (e instanceof Error) {
      console.error("[gerar-boleto] message:", e.message)
      console.error("[gerar-boleto] stack:", e.stack)
    }
    const isCpfAsaas = /cpf|cnpj|inválido|invalid_object|customer/i.test(msg)
    const detalheAsaas =
      msg.startsWith("Erro na requisição Asaas:") ? msg.replace(/^Erro na requisição Asaas:\s*/, "") : msg
    return NextResponse.json(
      {
        error: isCpfAsaas
          ? "O Asaas rejeitou a operação relacionada ao cliente (CPF/CNPJ ou cadastro no gateway). Confirme o CPF no cadastro (11 dígitos válidos). Se o beneficiário já teve boleto em outra financeira, o sistema agora busca o cliente na conta Asaas atual; tente gerar novamente. Detalhe: " +
            detalheAsaas
          : msg,
      },
      { status: isCpfAsaas ? 400 : 500 }
    )
  }
}
