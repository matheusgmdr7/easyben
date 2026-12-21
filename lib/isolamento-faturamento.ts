import { supabaseAdmin } from "@/lib/supabase-admin"
import { dataEntradaParaIsoDate, sugerirDiasAtivos } from "@/lib/desconto-pro-rata-fatura"

export const CHAVE_ISOLAMENTO_DADOS = "isolamento_faturamento"

export type OrigemIsolamento = "manual" | "layout" | "data_entrada" | "sem_valor" | "sem_cpf"

export type IsolamentoFaturamento = {
  ativo: boolean
  motivo: string | null
  origem: OrigemIsolamento | string
  em: string
}

const CHUNK = 80

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

export function limparCpf(valor: string | null | undefined): string {
  return String(valor || "").replace(/\D/g, "").slice(-11)
}

export function lerIsolamento(dadosAdicionais: unknown): IsolamentoFaturamento | null {
  if (!dadosAdicionais || typeof dadosAdicionais !== "object") return null
  const rec = dadosAdicionais as Record<string, unknown>
  const raw = rec[CHAVE_ISOLAMENTO_DADOS]
  if (!raw || typeof raw !== "object") return null
  const o = raw as Record<string, unknown>
  if (o.ativo !== true) return null
  return {
    ativo: true,
    motivo: o.motivo != null ? String(o.motivo) : null,
    origem: String(o.origem || "manual"),
    em: String(o.em || ""),
  }
}

export function mesclarIsolamento(
  dadosAdicionais: unknown,
  isolamento: IsolamentoFaturamento | null
): Record<string, unknown> {
  const base =
    dadosAdicionais && typeof dadosAdicionais === "object" && !Array.isArray(dadosAdicionais)
      ? { ...(dadosAdicionais as Record<string, unknown>) }
      : {}
  if (!isolamento || !isolamento.ativo) {
    delete base[CHAVE_ISOLAMENTO_DADOS]
  } else {
    base[CHAVE_ISOLAMENTO_DADOS] = {
      ativo: true,
      motivo: isolamento.motivo,
      origem: isolamento.origem,
      em: isolamento.em,
    }
  }
  return base
}

export function extrairDataEntradaVida(vida: Record<string, unknown>): string | null {
  const da = vida.dados_adicionais
  if (da && typeof da === "object") {
    const rec = da as Record<string, unknown>
    for (const k of [
      "data_entrada",
      "Data entrada",
      "data_inclusao",
      "Data inclusão",
      "data_cadastro",
      "Data cadastro",
      "dt_entrada",
    ]) {
      const iso = dataEntradaParaIsoDate(rec[k])
      if (iso) return iso
    }
  }
  return dataEntradaParaIsoDate(vida.created_at)
}

type VidaIso = Record<string, unknown> & { id?: string }

export async function carregarVidasGrupoParaIsolamento(
  grupoId: string,
  administradoraId: string
): Promise<VidaIso[]> {
  const rows: VidaIso[] = []
  let from = 0
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from("vidas_importadas")
      .select(
        "id, nome, cpf, cpf_titular, tipo, ativo, valor_mensal, cliente_administradora_id, dados_adicionais, created_at, grupo_id"
      )
      .eq("grupo_id", grupoId)
      .eq("administradora_id", administradoraId)
      .range(from, from + 999)
    if (error) {
      const fb = await supabaseAdmin
        .from("vidas_importadas")
        .select("id, nome, cpf, cpf_titular, tipo, ativo, valor_mensal, cliente_administradora_id, dados_adicionais, grupo_id")
        .eq("grupo_id", grupoId)
        .eq("administradora_id", administradoraId)
        .range(from, from + 999)
      const chunk = (fb.data || []) as VidaIso[]
      rows.push(...chunk)
      if (chunk.length < 1000) break
      from += 1000
      continue
    }
    const chunk = (data || []) as VidaIso[]
    rows.push(...chunk)
    if (chunk.length < 1000) break
    from += 1000
  }
  return rows
}

function tipoVida(v: VidaIso): string {
  return String(v.tipo || "titular").toLowerCase() === "dependente" ? "dependente" : "titular"
}

/** Família de faturamento: titular + dependentes do mesmo CPF. */
export function idsFamiliaPorVida(vidas: VidaIso[], semente: VidaIso): Set<string> {
  const ids = new Set<string>()
  const sid = String(semente.id || "").trim()
  if (sid) ids.add(sid)

  const ca = String(semente.cliente_administradora_id || "").trim()
  if (ca) {
    for (const v of vidas) {
      if (String(v.cliente_administradora_id || "").trim() === ca && v.id) ids.add(String(v.id))
    }
  }

  let cpfTitular = ""
  if (tipoVida(semente) === "dependente") {
    cpfTitular = limparCpf(String(semente.cpf_titular || ""))
  } else {
    cpfTitular = limparCpf(String(semente.cpf || ""))
  }
  if (cpfTitular.length === 11) {
    for (const v of vidas) {
      if (tipoVida(v) !== "dependente" && limparCpf(String(v.cpf || "")) === cpfTitular && v.id) {
        ids.add(String(v.id))
      }
      if (tipoVida(v) === "dependente" && limparCpf(String(v.cpf_titular || "")) === cpfTitular && v.id) {
        ids.add(String(v.id))
      }
    }
  }
  return ids
}

export function titularDaFamilia(vidas: VidaIso[], qualquer: VidaIso): VidaIso {
  if (tipoVida(qualquer) !== "dependente") return qualquer
  const cpfTit = limparCpf(String(qualquer.cpf_titular || ""))
  if (cpfTit.length === 11) {
    const t = vidas.find((v) => tipoVida(v) !== "dependente" && limparCpf(String(v.cpf || "")) === cpfTit)
    if (t) return t
  }
  const ca = String(qualquer.cliente_administradora_id || "").trim()
  if (ca) {
    const t = vidas.find((v) => tipoVida(v) !== "dependente" && String(v.cliente_administradora_id || "").trim() === ca)
    if (t) return t
  }
  return qualquer
}

export async function gravarIsolamentoNasVidas(params: {
  vidaIds: string[]
  isolamento: IsolamentoFaturamento | null
}): Promise<number> {
  const ids = Array.from(new Set(params.vidaIds.map((id) => String(id || "").trim()).filter(Boolean)))
  let atualizados = 0
  const paralelo = 12
  for (const chunk of chunkArray(ids, CHUNK)) {
    const { data } = await supabaseAdmin
      .from("vidas_importadas")
      .select("id, dados_adicionais")
      .in("id", chunk)
    const rows = (data || []) as Array<{ id?: string; dados_adicionais?: unknown }>
    for (const lote of chunkArray(rows, paralelo)) {
      const resultados = await Promise.all(
        lote.map(async (row) => {
          const id = String(row.id || "")
          if (!id) return 0
          const novo = mesclarIsolamento(row.dados_adicionais, params.isolamento)
          const { error } = await supabaseAdmin.from("vidas_importadas").update({ dados_adicionais: novo }).eq("id", id)
          return error ? 0 : 1
        })
      )
      atualizados += resultados.reduce((a, b) => a + b, 0)
    }
  }
  return atualizados
}

export type LinhaLayoutIsolamento = { nome: string; cpf: string }

export function casarLayoutComVidas(
  vidas: VidaIso[],
  linhas: LinhaLayoutIsolamento[]
): { vidaIds: string[]; naoEncontrados: LinhaLayoutIsolamento[]; encontrados: number } {
  const porCpf = new Map<string, VidaIso[]>()
  for (const v of vidas) {
    const c = limparCpf(String(v.cpf || ""))
    if (c.length !== 11) continue
    const arr = porCpf.get(c) || []
    arr.push(v)
    porCpf.set(c, arr)
  }
  const vidaIds = new Set<string>()
  const naoEncontrados: LinhaLayoutIsolamento[] = []
  let encontrados = 0
  for (const linha of linhas) {
    const cpf = limparCpf(linha.cpf)
    if (cpf.length !== 11) {
      naoEncontrados.push(linha)
      continue
    }
    const hits = porCpf.get(cpf) || []
    if (hits.length === 0) {
      naoEncontrados.push(linha)
      continue
    }
    encontrados += 1
    for (const h of hits) {
      for (const id of idsFamiliaPorVida(vidas, titularDaFamilia(vidas, h))) vidaIds.add(id)
    }
  }
  return { vidaIds: Array.from(vidaIds), naoEncontrados, encontrados }
}

export type TitularPreviewIsolamento = {
  vida_id: string
  cliente_administradora_id: string | null
  nome: string
  cpf: string
  data_entrada: string | null
  ja_isolado: boolean
}

/** Titulares únicos cobertos pelos ids de vida que o isolamento afetaria. */
export function titularesPreviewPorVidaIds(vidas: VidaIso[], vidaIds: Iterable<string>): TitularPreviewIsolamento[] {
  const idSet = new Set(Array.from(vidaIds).map((id) => String(id || "").trim()).filter(Boolean))
  const porChave = new Map<string, TitularPreviewIsolamento>()
  for (const v of vidas) {
    const vid = String(v.id || "").trim()
    if (!vid || !idSet.has(vid)) continue
    const t = titularDaFamilia(vidas, v)
    const chave = String(t.cliente_administradora_id || t.id || "").trim()
    if (!chave || porChave.has(chave)) continue
    porChave.set(chave, {
      vida_id: String(t.id || ""),
      cliente_administradora_id: t.cliente_administradora_id ? String(t.cliente_administradora_id) : null,
      nome: String(t.nome || "—"),
      cpf: limparCpf(String(t.cpf || "")),
      data_entrada: extrairDataEntradaVida(t),
      ja_isolado: Boolean(lerIsolamento(t.dados_adicionais)?.ativo),
    })
  }
  return Array.from(porChave.values()).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))
}

export function vidasPorDataEntrada(
  vidas: VidaIso[],
  de?: string | null,
  ate?: string | null
): string[] {
  const deIso = dataEntradaParaIsoDate(de)
  const ateIso = dataEntradaParaIsoDate(ate)
  const ids = new Set<string>()
  for (const v of vidas) {
    if (v.ativo === false) continue
    const ent = extrairDataEntradaVida(v)
    if (!ent) continue
    if (deIso && ent < deIso) continue
    if (ateIso && ent > ateIso) continue
    for (const id of idsFamiliaPorVida(vidas, titularDaFamilia(vidas, v))) ids.add(id)
  }
  return Array.from(ids)
}

export function vidasSemValorOuCpf(vidas: VidaIso[], tipo: "sem_valor" | "sem_cpf"): string[] {
  const ids = new Set<string>()
  for (const v of vidas) {
    if (v.ativo === false) continue
    if (tipoVida(v) === "dependente") continue
    const cpf = limparCpf(String(v.cpf || ""))
    const valor = Number(v.valor_mensal ?? 0)
    const bate = tipo === "sem_cpf" ? cpf.length !== 11 : !Number.isFinite(valor) || valor <= 0
    if (!bate) continue
    for (const id of idsFamiliaPorVida(vidas, v)) ids.add(id)
  }
  return Array.from(ids)
}

export function vidaIdsPorClienteAdministradora(vidas: VidaIso[], clienteIds: string[]): string[] {
  const set = new Set(clienteIds.map((id) => String(id || "").trim()).filter(Boolean))
  const ids = new Set<string>()
  for (const v of vidas) {
    const ca = String(v.cliente_administradora_id || "").trim()
    if (ca && set.has(ca)) {
      for (const id of idsFamiliaPorVida(vidas, titularDaFamilia(vidas, v))) ids.add(id)
    }
    const vid = String(v.id || "")
    if (vid && set.has(vid)) {
      for (const id of idsFamiliaPorVida(vidas, titularDaFamilia(vidas, v))) ids.add(id)
    }
    if (vid && set.has(`vida:${vid}`)) {
      for (const id of idsFamiliaPorVida(vidas, titularDaFamilia(vidas, v))) ids.add(id)
    }
  }
  return Array.from(ids)
}

export function familiaIsolada(vidasFamilia: VidaIso[]): IsolamentoFaturamento | null {
  for (const v of vidasFamilia) {
    const iso = lerIsolamento(v.dados_adicionais)
    if (iso?.ativo) return iso
  }
  return null
}

export function titularIsoladoNoGrupo(
  vidas: VidaIso[],
  titular: VidaIso
): IsolamentoFaturamento | null {
  const ids = idsFamiliaPorVida(vidas, titular)
  const fam = vidas.filter((v) => v.id && ids.has(String(v.id)))
  return familiaIsolada(fam)
}

export function clienteIdsIsolados(vidas: VidaIso[]): Set<string> {
  const out = new Set<string>()
  for (const v of vidas) {
    if (!lerIsolamento(v.dados_adicionais)?.ativo) continue
    const t = titularDaFamilia(vidas, v)
    const ca = String(t.cliente_administradora_id || "").trim()
    if (ca) out.add(ca)
    if (t.id) out.add(String(t.id))
    out.add(`vida:${String(t.id || "")}`)
  }
  return out
}

export function montarResumoEntrada(vidas: VidaIso[], clienteAdministradoraId: string): {
  data_entrada: string | null
  dias_ativos_sugeridos: number
} {
  const ca = String(clienteAdministradoraId || "").trim()
  const daFamilia = vidas.filter((v) => {
    const idCa = String(v.cliente_administradora_id || "").trim()
    const vid = String(v.id || "")
    return (ca && idCa === ca) || (ca && vid === ca) || (ca && `vida:${vid}` === ca)
  })
  let melhor: string | null = null
  for (const v of daFamilia) {
    const d = extrairDataEntradaVida(v)
    if (!d) continue
    if (!melhor || d < melhor) melhor = d
  }
  if (!melhor) {
    const t = vidas.find((v) => tipoVida(v) !== "dependente" && String(v.id || "") === ca.replace(/^vida:/, ""))
    melhor = t ? extrairDataEntradaVida(t) : null
  }
  return {
    data_entrada: melhor,
    dias_ativos_sugeridos: sugerirDiasAtivos(melhor),
  }
}
