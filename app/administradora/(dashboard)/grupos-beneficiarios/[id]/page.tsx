"use client"

import { useState, useEffect, useMemo } from "react"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { getAdministradoraLogada } from "@/services/auth-administradoras-service"
import { GruposBeneficiariosService, type GrupoBeneficiarios } from "@/services/grupos-beneficiarios-service"
import { FaturamentoService, type DadosFatura } from "@/services/faturamento-service"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  ArrowLeft,
  FileText,
  FileSearch,
  Search,
  ChevronLeft,
  ChevronRight,
  UserX,
  Loader2,
  UserMinus,
  CreditCard,
  X,
  UserPlus,
  Users,
  CheckCircle,
  ArrowRightLeft,
  FileSpreadsheet,
  FileDown,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { faturaEstaPaga } from "@/lib/fatura-status"

type ModoListaGrupo = "ativos" | "cancelados"

type FiltroChipRapidoProps = {
  ativo: boolean
  onClick: () => void
  label: string
  contagem: number
  icone: LucideIcon
  dica?: string
}

function FiltroChipRapido({ ativo, onClick, label, contagem, icone: Icone, dica }: FiltroChipRapidoProps) {
  const desabilitado = contagem === 0 && !ativo
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={desabilitado}
      title={dica || (desabilitado ? "Nenhum beneficiário nesta situação" : undefined)}
      className={cn(
        "inline-flex items-center gap-1.5 h-8 pl-2.5 pr-2 rounded-full border text-xs font-medium transition-all",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1",
        desabilitado && "opacity-45 cursor-not-allowed",
        !desabilitado && !ativo && "border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50",
        ativo &&
          "border-[#0F172A] bg-[#0F172A]/10 text-[#0F172A] shadow-sm ring-1 ring-[#0F172A]/20 focus-visible:ring-[#0F172A]"
      )}
    >
      <Icone className={cn("h-3.5 w-3.5 shrink-0", ativo ? "text-[#0F172A]" : "text-gray-400")} />
      <span>{label}</span>
      <span
        className={cn(
          "min-w-[1.25rem] text-center tabular-nums rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none",
          ativo ? "bg-[#0F172A]/15 text-[#0F172A]" : "bg-gray-100 text-gray-600"
        )}
      >
        {contagem}
      </span>
    </button>
  )
}

function mapVidaParaItemCliente(v: Record<string, unknown>) {
  const ativo = v.ativo !== false
  return {
    id: v.id,
    cliente_id: v.id,
    cliente_tipo: "vida_importada" as const,
    cliente: {
      nome: v.nome,
      cpf: v.cpf,
      nome_mae: v.nome_mae,
      tipo: v.tipo,
      data_nascimento: v.data_nascimento,
      idade: v.idade,
      parentesco: v.parentesco,
      cpf_titular: v.cpf_titular,
      produto_id: v.produto_id,
      ativo,
    },
    situacao: ativo ? "Ativo" : "Inativo",
    _vida: { ...v, valor_mensal: v.valor_mensal },
  }
}

function formatarDataHora(v?: string | null) {
  if (!v) return "—"
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleString("pt-BR")
}

function formatarDataCurta(v?: string | null) {
  if (!v) return "—"
  const d = new Date(`${String(v).slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleDateString("pt-BR")
}

function rotuloStatusCancelamento(status?: string | null) {
  const s = String(status || "").toLowerCase()
  if (s === "solicitado") return "Solicitado"
  if (s === "processado_operadora") return "Processado na operadora"
  if (s === "reativado") return "Reativado"
  return "Cancelado / inativo"
}

/** Matrícula = Carteirinha saúde (contrato / importação de matrículas). */
function extrairMatriculaDeDados(dados: Record<string, unknown> | null | undefined): string {
  if (!dados) return ""
  const direto = String(dados.numero_carteirinha || "").trim()
  if (direto) return direto
  const adic =
    dados.dados_adicionais && typeof dados.dados_adicionais === "object"
      ? (dados.dados_adicionais as Record<string, unknown>)
      : {}
  return String(
    adic.numero_carteirinha ??
      adic["Número da carteirinha"] ??
      adic["Numero da carteirinha"] ??
      adic.carteirinha ??
      ""
  ).trim()
}

function obterMatriculaItem(item: any): string {
  const fontes = [item?.cliente, item?._vida, (item?._cancelamento as { vida?: Record<string, unknown> })?.vida]
  for (const dados of fontes) {
    const m = extrairMatriculaDeDados(dados as Record<string, unknown>)
    if (m) return m
  }
  return "—"
}

function itemTemMatricula(item: any): boolean {
  const m = obterMatriculaItem(item)
  return m !== "—" && m.trim() !== ""
}

const TAMANHO_PREFIXO_MATRICULA = 5

/** Agrupa matrículas pelos 5 primeiros caracteres, sem diferenciar maiúsculas. */
function prefixoGrupoMatricula(matricula: string): string | null {
  const valor = String(matricula || "").trim()
  if (!valor || valor === "—" || valor.length < TAMANHO_PREFIXO_MATRICULA) return null
  return valor.slice(0, TAMANHO_PREFIXO_MATRICULA).toUpperCase()
}

function obterClienteAdministradoraIdItem(item: any): string | null {
  if (!item) return null
  if (item.cliente_tipo === "vida_importada") {
    const ca = String((item._vida as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim()
    return ca || null
  }
  if (item.cliente_tipo === "cliente_administradora") {
    return String(item.cliente_id || item.cliente?.id || "").trim() || null
  }
  return String(item.cliente_id || item.cliente?.id || "").trim() || null
}

function itemEhClienteNovo(item: any): boolean {
  return Number(item?._qtdBoletos ?? 0) === 1
}

function itemEhClienteAntigo(item: any): boolean {
  return Number(item?._qtdBoletos ?? 0) > 2
}

function itemUltimaFaturaPaga(item: any): boolean {
  return item?._ultimaFaturaPaga === true
}

type FaturaResumoRow = {
  cliente_administradora_id?: string
  status?: string
  pagamento_data?: string | null
  vencimento?: string | null
  created_at?: string | null
}

function compararFaturaMaisRecente(a: FaturaResumoRow, b: FaturaResumoRow): number {
  const va = String(a.vencimento || "").slice(0, 10)
  const vb = String(b.vencimento || "").slice(0, 10)
  if (va !== vb) return vb.localeCompare(va)
  return String(b.created_at || "").localeCompare(String(a.created_at || ""))
}

const TAMANHO_LOTE_CONSULTA = 100
const LOTES_EM_PARALELO = 4

async function consultarEmLotes<T>(
  ids: string[],
  buscar: (lote: string[]) => Promise<T[]>
): Promise<T[]> {
  const lotes: string[][] = []
  for (let i = 0; i < ids.length; i += TAMANHO_LOTE_CONSULTA) {
    lotes.push(ids.slice(i, i + TAMANHO_LOTE_CONSULTA))
  }
  const saida: T[] = []
  for (let i = 0; i < lotes.length; i += LOTES_EM_PARALELO) {
    const parte = lotes.slice(i, i + LOTES_EM_PARALELO)
    const resultados = await Promise.all(parte.map((lote) => buscar(lote)))
    for (const lista of resultados) saida.push(...lista)
  }
  return saida
}

async function enriquecerMatriculaContrato(itens: any[], supabaseClient: { from: (t: string) => any }): Promise<any[]> {
  const caIds = [
    ...new Set(
      itens
        .map((i) => String((i._vida as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim())
        .filter(Boolean)
    ),
  ]
  if (caIds.length === 0) return itens

  const matriculaPorCa = new Map<string, string>()
  const linhas = await consultarEmLotes(caIds, async (chunk) => {
    const { data } = await supabaseClient
      .from("clientes_administradoras")
      .select("id, numero_carteirinha")
      .in("id", chunk)
    return (data || []) as { id: string; numero_carteirinha?: string }[]
  })
  for (const row of linhas) {
    const m = String(row.numero_carteirinha || "").trim()
    if (m) matriculaPorCa.set(String(row.id), m)
  }

  return itens.map((item) => {
    const caId = String((item._vida as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim()
    const doContrato = caId ? matriculaPorCa.get(caId) : undefined
    if (!doContrato) return item
    return {
      ...item,
      cliente: {
        ...item.cliente,
        numero_carteirinha: String(item.cliente?.numero_carteirinha || "").trim() || doContrato,
      },
    }
  })
}

/** Conta boletos e status da última fatura (por vencimento) por contrato. */
async function enriquecerDadosFaturasCliente(
  itens: any[],
  supabaseClient: { from: (t: string) => any },
  administradoraId: string
): Promise<any[]> {
  const caIds = [
    ...new Set(itens.map((i) => obterClienteAdministradoraIdItem(i)).filter((id): id is string => Boolean(id))),
  ]
  if (caIds.length === 0) {
    return itens.map((item) => ({ ...item, _qtdBoletos: 0, _ultimaFaturaPaga: false }))
  }

  const faturasPorCa = new Map<string, FaturaResumoRow[]>()
  const linhasFatura = await consultarEmLotes(caIds, async (chunk) => {
    const { data } = await supabaseClient
      .from("faturas")
      .select("cliente_administradora_id, status, pagamento_data, vencimento, created_at")
      .in("cliente_administradora_id", chunk)
      .eq("administradora_id", administradoraId)
    return (data || []) as FaturaResumoRow[]
  })
  for (const row of linhasFatura) {
    const ca = String(row.cliente_administradora_id || "").trim()
    if (!ca) continue
    const lista = faturasPorCa.get(ca) || []
    lista.push(row)
    faturasPorCa.set(ca, lista)
  }

  return itens.map((item) => {
    const caId = obterClienteAdministradoraIdItem(item)
    const faturas = caId ? faturasPorCa.get(caId) || [] : []
    const ultima =
      faturas.length > 0 ? [...faturas].sort(compararFaturaMaisRecente)[0] : null
    return {
      ...item,
      _qtdBoletos: faturas.length,
      _ultimaFaturaPaga: ultima ? faturaEstaPaga(ultima.status, ultima.pagamento_data) : false,
    }
  })
}

/** Alinha corretor exibido/filtrado: vida importada + contrato (`clientes_administradoras`). */
async function enriquecerCorretorContrato(itens: any[], supabaseClient: { from: (t: string) => any }): Promise<any[]> {
  const caIds = [
    ...new Set(
      itens
        .map((i) => String((i._vida as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim())
        .filter(Boolean)
    ),
  ]
  if (caIds.length === 0) return itens

  const corretorPorCa = new Map<string, string>()
  const linhasCorretor = await consultarEmLotes(caIds, async (chunk) => {
    const { data } = await supabaseClient
      .from("clientes_administradoras")
      .select("id, corretor_id")
      .in("id", chunk)
    return (data || []) as { id: string; corretor_id?: string }[]
  })
  for (const row of linhasCorretor) {
    const cor = String(row.corretor_id || "").trim()
    if (cor) corretorPorCa.set(String(row.id), cor)
  }

  return itens.map((item) => {
    const caId = String((item._vida as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim()
    const corContrato = caId ? corretorPorCa.get(caId) : undefined
    const corVida = (item._vida as { corretor_id?: string | null })?.corretor_id
    const corretorId = corVida || corContrato || null
    if (!corretorId) return item
    return {
      ...item,
      _vida: { ...item._vida, corretor_id: corretorId },
      cliente: { ...item.cliente, corretor_id: corretorId },
    }
  })
}

function aplicarEnriquecimentos(
  base: any[],
  matricula: any[],
  corretor: any[],
  faturas: any[] | null
) {
  return base.map((item, indice) => {
    const comMatricula = matricula[indice]
    const comCorretor = corretor[indice]
    const comFatura = faturas?.[indice]
    const proximo: any = {
      ...item,
      cliente: {
        ...item.cliente,
        ...(comMatricula?.cliente?.numero_carteirinha
          ? { numero_carteirinha: comMatricula.cliente.numero_carteirinha }
          : {}),
        ...(comCorretor?.cliente?.corretor_id ? { corretor_id: comCorretor.cliente.corretor_id } : {}),
      },
      _vida: {
        ...item._vida,
        ...(comCorretor?._vida?.corretor_id ? { corretor_id: comCorretor._vida.corretor_id } : {}),
      },
    }
    if (comFatura && ("_qtdBoletos" in comFatura || "_ultimaFaturaPaga" in comFatura)) {
      proximo._qtdBoletos = comFatura._qtdBoletos
      proximo._ultimaFaturaPaga = comFatura._ultimaFaturaPaga
    }
    return proximo
  })
}

async function enriquecerListasEmParalelo(
  ativos: any[],
  cancelados: any[],
  supabaseClient: { from: (t: string) => any },
  administradoraId: string
) {
  const consultasFatura = Boolean(administradoraId)
  const [parMatricula, parCorretor, parFatura] = await Promise.all([
    (async () => [
      await enriquecerMatriculaContrato(ativos, supabaseClient),
      await enriquecerMatriculaContrato(cancelados, supabaseClient),
    ])(),
    (async () => [
      await enriquecerCorretorContrato(ativos, supabaseClient),
      await enriquecerCorretorContrato(cancelados, supabaseClient),
    ])(),
    consultasFatura
      ? (async () => [
          await enriquecerDadosFaturasCliente(ativos, supabaseClient, administradoraId),
          await enriquecerDadosFaturasCliente(cancelados, supabaseClient, administradoraId),
        ])()
      : Promise.resolve([null, null] as [null, null]),
  ])
  const [ativosMatricula, canceladosMatricula] = parMatricula
  const [ativosCorretor, canceladosCorretor] = parCorretor
  const [ativosFatura, canceladosFatura] = parFatura

  return {
    ativos: aplicarEnriquecimentos(ativos, ativosMatricula, ativosCorretor, ativosFatura),
    cancelados: aplicarEnriquecimentos(cancelados, canceladosMatricula, canceladosCorretor, canceladosFatura),
  }
}

export default function DetalhesGrupoPage() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const grupoId = params.id as string

  const [grupo, setGrupo] = useState<GrupoBeneficiarios | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingClientes, setLoadingClientes] = useState(false)
  const [cargaInicialConcluida, setCargaInicialConcluida] = useState(false)
  const [clientes, setClientes] = useState<any[]>([])
  const [clientesCancelados, setClientesCancelados] = useState<any[]>([])
  const [modoLista, setModoLista] = useState<ModoListaGrupo>("ativos")
  const [showModalGerarFatura, setShowModalGerarFatura] = useState(false)
  const [clienteSelecionado, setClienteSelecionado] = useState<any>(null)
  const [dadosFatura, setDadosFatura] = useState({
    valor: "",
    vencimento: "",
    descricao: "",
  })
  const [gerandoFatura, setGerandoFatura] = useState(false)
  const [filtro, setFiltro] = useState("")
  const [filtroTipo, setFiltroTipo] = useState<"titular" | "todos">("titular")
  const [filtroCorretora, setFiltroCorretora] = useState<string>("todas")
  const [filtroSemCorretor, setFiltroSemCorretor] = useState(false)
  const [filtroSemMatricula, setFiltroSemMatricula] = useState(false)
  const [filtroClientesNovos, setFiltroClientesNovos] = useState(false)
  const [filtroClientesAntigos, setFiltroClientesAntigos] = useState(false)
  const [filtroPagos, setFiltroPagos] = useState(false)
  const [filtroPrefixoMatricula, setFiltroPrefixoMatricula] = useState("todas")
  const [paginaAtual, setPaginaAtual] = useState(1)
  const [itensPorPagina, setItensPorPagina] = useState(25)
  const [confirmSolicitarCancelamentoOpen, setConfirmSolicitarCancelamentoOpen] = useState(false)
  const [itemParaSolicitarCancelamento, setItemParaSolicitarCancelamento] = useState<any>(null)
  const [motivoSolicitacaoCancelamento, setMotivoSolicitacaoCancelamento] = useState("")
  const [solicitandoCancelamento, setSolicitandoCancelamento] = useState(false)
  const [corretores, setCorretores] = useState<{ id: string; nome: string }[]>([])
  const [modalCorretorOpen, setModalCorretorOpen] = useState(false)
  const [itemCorretor, setItemCorretor] = useState<any>(null)
  const [corretorSelecionadoId, setCorretorSelecionadoId] = useState<string>("__nenhum__")
  const [salvandoCorretor, setSalvandoCorretor] = useState(false)
  const [selecionadosLote, setSelecionadosLote] = useState<Set<string>>(new Set())
  const [exportandoRelatorio, setExportandoRelatorio] = useState<"" | "excel" | "pdf">("")
  const [modalCorretorLoteOpen, setModalCorretorLoteOpen] = useState(false)
  const [corretorLoteId, setCorretorLoteId] = useState<string>("")
  const [salvandoCorretorLote, setSalvandoCorretorLote] = useState(false)
  const [modoSelecaoCorretorLote, setModoSelecaoCorretorLote] = useState(false)
  const [todosGrupos, setTodosGrupos] = useState<GrupoBeneficiarios[]>([])
  const [modalMudarGrupoOpen, setModalMudarGrupoOpen] = useState(false)
  const [grupoDestinoId, setGrupoDestinoId] = useState<string>("")
  const [salvandoMudancaGrupo, setSalvandoMudancaGrupo] = useState(false)

  function getTipoItem(item: any): "titular" | "dependente" {
    if (item.cliente_tipo === "vida_importada") {
      const t = (item.cliente?.tipo || item._vida?.tipo || "titular").toString().toLowerCase()
      return t === "dependente" ? "dependente" : "titular"
    }
    return "titular"
  }

  function isBeneficiarioAtivo(item: any): boolean {
    if (item?.situacao === "Ativo") return true
    if (item?.situacao === "Inativo") return false
    if (item.cliente_tipo === "vida_importada") {
      return item.cliente?.ativo !== false && item._vida?.ativo !== false
    }
    return true
  }

  async function buscarCancelamentosDoGrupo(administradoraId: string) {
    try {
      const res = await fetch(
        `/api/administradora/beneficiarios/cancelamentos?administradora_id=${encodeURIComponent(administradoraId)}&grupo_id=${encodeURIComponent(grupoId)}`
      )
      const lista = await res.json().catch(() => [])
      if (!Array.isArray(lista)) return []
      return lista.filter(
        (c) => String((c as { status_fluxo?: string }).status_fluxo || "").toLowerCase() !== "reativado"
      )
    } catch {
      return []
    }
  }

  async function enriquecerComCancelamentos(
    itens: any[],
    cancelamentosGrupo: Array<Record<string, unknown>>
  ): Promise<any[]> {
    if (itens.length === 0) return itens
    const porVida = new Map<string, Record<string, unknown>>()
    for (const c of cancelamentosGrupo) {
      const vid = String(
        (c as { vida_id?: string; vida?: { id?: string } }).vida_id ||
          (c as { vida?: { id?: string } }).vida?.id ||
          ""
      )
      if (!vid) continue
      const prev = porVida.get(vid) as { data_solicitacao?: string } | undefined
      const atual = c as { data_solicitacao?: string }
      if (!prev || new Date(atual.data_solicitacao || 0) > new Date(prev.data_solicitacao || 0)) {
        porVida.set(vid, c)
      }
    }
    return itens.map((item) => {
      const can = porVida.get(String(item.id))
      return can ? { ...item, _cancelamento: can } : item
    })
  }

  /** Sincroniza cancelamentos → vidas inativas sem bloquear a listagem inicial. */
  function sincronizarInativosDoGrupoEmBackground(administradoraId: string) {
    void fetch("/api/administradora/beneficiarios/cancelamentos/sincronizar-vidas-inativas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ administradora_id: administradoraId, grupo_id: grupoId }),
    }).catch(() => {})
  }

  function partirVidasEmAtivosECancelados(vidas: Record<string, unknown>[]) {
    const ativos: ReturnType<typeof mapVidaParaItemCliente>[] = []
    const cancelados: ReturnType<typeof mapVidaParaItemCliente>[] = []
    for (const v of vidas) {
      const item = mapVidaParaItemCliente(v)
      if (isBeneficiarioAtivo(item)) ativos.push(item)
      else cancelados.push(item)
    }
    return { ativos, cancelados }
  }

  useEffect(() => {
    if (grupoId) {
      carregarGrupo()
      carregarClientes()
    }
  }, [grupoId])

  // Abrir modal na aba Financeiro quando vier da página "Gerar fatura" (query: aba=financeiro&cliente=xxx)
  useEffect(() => {
    const aba = searchParams.get("aba")
    const clienteId = searchParams.get("cliente")
    if (aba !== "financeiro" || !clienteId || clientes.length === 0) return
    const item = clientes.find((c: any) => {
      if (clienteId.startsWith("vida:")) {
        const vidaId = clienteId.replace(/^vida:/, "")
        return c.cliente_tipo === "vida_importada" && c.id === vidaId
      }
      if (c.cliente_tipo === "vida_importada" && c._vida?.cliente_administradora_id === clienteId) return true
      if (c.cliente_tipo === "cliente_administradora" && c.cliente_id === clienteId) return true
      if (c.cliente_tipo === "proposta") {
        const caId = c.cliente?.id
        return caId === clienteId
      }
      return false
    })
    if (item) {
      const destino = item.cliente_tipo === "vida_importada" ? `vida-${item.id}` : `vinculo-${item.id}`
      router.push(`/administradora/grupos-beneficiarios/${grupoId}/beneficiario/${destino}?aba=financeiro`)
    }
  }, [searchParams, clientes, grupoId])

  useEffect(() => {
    const adm = getAdministradoraLogada()
    if (!adm?.id) return
    fetch(`/api/administradora/corretores?administradora_id=${encodeURIComponent(adm.id)}`)
      .then((r) => r.json())
      .then((d) => setCorretores(Array.isArray(d) ? d.map((c: { id: string; nome: string }) => ({ id: c.id, nome: c.nome })) : []))
      .catch(() => setCorretores([]))
  }, [grupoId])

  useEffect(() => {
    const adm = getAdministradoraLogada()
    if (!adm?.id) return
    GruposBeneficiariosService.buscarTodos(adm.id)
      .then((lista) => setTodosGrupos(lista || []))
      .catch(() => setTodosGrupos([]))
  }, [grupoId])

  async function carregarGrupo() {
    try {
      setLoading(true)
      const data = await GruposBeneficiariosService.buscarPorId(grupoId)
      setGrupo(data)
    } catch (error: any) {
      console.error("Erro ao carregar grupo:", error)
      toast.error("Erro ao carregar grupo")
    } finally {
      setLoading(false)
    }
  }

  async function carregarClientes() {
    try {
      setLoadingClientes(true)
      const adm = getAdministradoraLogada()
      const admId = adm?.id || ""
      const qAdmin = admId ? `&administradora_id=${encodeURIComponent(admId)}` : ""
      const urlVidasBase = `/api/administradora/vidas-importadas?grupo_id=${encodeURIComponent(grupoId)}${qAdmin}&lista=1`
      const [{ supabase }, resVidas] = await Promise.all([
        import("@/lib/supabase"),
        fetch(urlVidasBase),
      ])
      const vidasTodas = (await resVidas.json().catch(() => [])) || []
      const vidasLista = Array.isArray(vidasTodas) ? (vidasTodas as Record<string, unknown>[]) : []
      const grupoPossuiVidasImportadas = vidasLista.length > 0
      const { ativos: vidasAtivasItens, cancelados: vidasInativasItens } = partirVidasEmAtivosECancelados(vidasLista)
      const vidaPorClienteAdmId = new Map<string, any>()
      for (const v of vidasLista.filter((x) => (x as { ativo?: boolean }).ativo !== false)) {
        const caId = String(v?.cliente_administradora_id || "").trim()
        if (!caId) continue
        const atual = vidaPorClienteAdmId.get(caId)
        // Prioriza titular para preenchimento de nome/cpf quando houver múltiplas vidas no mesmo cliente_administradora
        if (!atual || String(atual?.tipo || "").toLowerCase() === "dependente") {
          vidaPorClienteAdmId.set(caId, v)
        }
      }

      // Quando o grupo tem vidas importadas (ativas ou não), elas são a fonte oficial.
      // Mesmo com zero ativas após cancelamento, não usa clientes_grupos (evita contagem/lista defasada).
      if (grupoPossuiVidasImportadas) {
        if (admId) sincronizarInativosDoGrupoEmBackground(admId)

        const cancelamentosPromise = admId ? buscarCancelamentosDoGrupo(admId) : Promise.resolve([])
        const enriquecimentoPromise = enriquecerListasEmParalelo(
          vidasAtivasItens,
          vidasInativasItens,
          supabase,
          admId
        )
        const [cancelamentosGrupo, enriquecidosBrutos] = await Promise.all([
          cancelamentosPromise,
          enriquecimentoPromise,
        ])
        const idsComCancelamentoAberto = new Set(
          cancelamentosGrupo.map((c) =>
            String(
              (c as { vida_id?: string; vida?: { id?: string } }).vida_id ||
                (c as { vida?: { id?: string } }).vida?.id ||
                ""
            )
          ).filter(Boolean)
        )

        let ativos = enriquecidosBrutos.ativos.filter((c) => !idsComCancelamentoAberto.has(String(c.id)))
        let cancelados = enriquecidosBrutos.cancelados
        if (admId) {
          cancelados = await enriquecerComCancelamentos(cancelados, cancelamentosGrupo)
        }
        setClientes(ativos)
        setClientesCancelados(cancelados)
        return
      }

      const { data, error } = await supabase
        .from("clientes_grupos")
        .select("*")
        .eq("grupo_id", grupoId)

      if (error) throw error

      // Buscar dados completos dos clientes
      const clientesCompletos = await Promise.all(
        (data || []).map(async (vinculo) => {
          if (vinculo.cliente_tipo === "proposta") {
            const { data: proposta } = await supabase
              .from("propostas")
              .select("*")
              .eq("id", vinculo.cliente_id)
              .single()

            const ativo = ["aprovada", "assinada", "finalizada"].includes(String(proposta?.status || "").toLowerCase())
            return {
              ...vinculo,
              cliente: proposta,
              tipo: "Proposta",
              situacao: ativo ? "Ativo" : "Inativo",
            }
          } else {
            const { data: clienteAdm } = await supabase
              .from("clientes_administradoras")
              .select("*")
              .eq("id", vinculo.cliente_id)
              .single()

            const { data: vwCliente } = await supabase
              .from("vw_clientes_administradoras_completo")
              .select("cliente_nome, cliente_cpf, cliente_email")
              .eq("id", vinculo.cliente_id)
              .maybeSingle()

            let propostaVinculada: any = null
            if (clienteAdm?.proposta_id) {
              const { data: proposta } = await supabase
                .from("propostas")
                .select("*")
                .eq("id", clienteAdm.proposta_id)
                .maybeSingle()
              propostaVinculada = proposta || null
            }

            // Em muitos cenários nome/cpf estão na proposta, não em clientes_administradoras.
            // Mesclamos para garantir colunas completas na tabela do grupo.
            const clienteMesclado = {
              ...(propostaVinculada || {}),
              ...(clienteAdm || {}),
              ...(vwCliente || {}),
              nome: propostaVinculada?.nome || clienteAdm?.nome || clienteAdm?.razao_social || clienteAdm?.nome_fantasia || null,
              cpf: propostaVinculada?.cpf || clienteAdm?.cpf || null,
              email: propostaVinculada?.email || clienteAdm?.email || null,
            }

            if (!clienteMesclado.nome && vwCliente?.cliente_nome) {
              clienteMesclado.nome = vwCliente.cliente_nome
            }
            if (!clienteMesclado.cpf && vwCliente?.cliente_cpf) {
              clienteMesclado.cpf = String(vwCliente.cliente_cpf)
            }
            if (!clienteMesclado.email && vwCliente?.cliente_email) {
              clienteMesclado.email = String(vwCliente.cliente_email)
            }
            const vidaFallback = vidaPorClienteAdmId.get(String(vinculo.cliente_id || ""))
            if (!clienteMesclado.nome && vidaFallback?.nome) {
              clienteMesclado.nome = String(vidaFallback.nome)
            }
            if (!clienteMesclado.cpf && vidaFallback?.cpf) {
              clienteMesclado.cpf = String(vidaFallback.cpf)
            }
            if (!clienteMesclado.email) {
              const emailVida = Array.isArray(vidaFallback?.emails) ? vidaFallback?.emails?.[0] : null
              if (emailVida) clienteMesclado.email = String(emailVida)
            }

            const ativo = String(clienteAdm?.status || "").toLowerCase() === "ativo"
            return {
              ...vinculo,
              cliente: clienteMesclado,
              tipo: "Cliente",
              situacao: ativo ? "Ativo" : "Inativo",
            }
          }
        })
      )

      const comCliente = clientesCompletos.filter((c) => c.cliente)
      const cancelamentosGrupo = admId ? await buscarCancelamentosDoGrupo(admId) : []
      const idsComCancelamentoAberto = new Set(
        cancelamentosGrupo.map((c) => String((c as { vida_id?: string }).vida_id || "")).filter(Boolean)
      )
      let ativos = comCliente.filter(
        (c) => isBeneficiarioAtivo(c) && !idsComCancelamentoAberto.has(String(c.id))
      )
      let cancelados = comCliente.filter((c) => !isBeneficiarioAtivo(c))
      const enriquecidos = await enriquecerListasEmParalelo(ativos, cancelados, supabase, admId)
      ativos = enriquecidos.ativos
      cancelados = enriquecidos.cancelados
      if (admId) {
        cancelados = await enriquecerComCancelamentos(cancelados, cancelamentosGrupo)
      }
      setClientes(ativos)
      setClientesCancelados(cancelados)
    } catch (error: any) {
      console.error("Erro ao carregar clientes:", error)
      toast.error("Erro ao carregar clientes")
    } finally {
      setLoadingClientes(false)
      setCargaInicialConcluida(true)
    }
  }

  function formatarCpf(cpf: string | null | undefined): string {
    if (!cpf) return "-"
    const d = String(cpf).replace(/\D/g, "")
    if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4")
    return cpf
  }

  function normalizarCorretorId(valor: unknown): string | null {
    const raw = String(valor ?? "").trim()
    if (!raw) return null
    const lower = raw.toLowerCase()
    if (lower === "null" || lower === "undefined" || lower === "__nenhum__") return null
    return raw
  }

  function obterCorretorIdItem(item: any): string | null {
    if (!item) return null
    const idBruto =
      item.cliente_tipo === "vida_importada"
        ? ((item._vida as { corretor_id?: string | null })?.corretor_id ??
          (item.cliente as { corretor_id?: string | null })?.corretor_id ??
          null)
        : ((item.cliente as { corretor_id?: string | null })?.corretor_id ?? null)
    return normalizarCorretorId(idBruto)
  }

  function itemTemCorretor(item: any): boolean {
    const corretorId = obterCorretorIdItem(item)
    if (!corretorId) return false
    return corretores.some((c) => c.id === corretorId)
  }

  function chaveSelecaoItem(item: any): string {
    return item.cliente_tipo === "vida_importada"
      ? `vida:${String(item.id)}`
      : `cliente:${String(item.cliente_id)}`
  }

  function obterNomeCorretor(corretorId: string | null | undefined): string {
    const id = normalizarCorretorId(corretorId)
    if (!id) return "—"
    const nome = corretores.find((c) => c.id === id)?.nome
    return nome || "Corretor não encontrado"
  }

  function abrirModalCorretor(item: any) {
    setItemCorretor(item)
    const corretorIdAtual = obterCorretorIdItem(item)
    setCorretorSelecionadoId(corretorIdAtual || "__nenhum__")
    setModalCorretorOpen(true)
  }

  async function atualizarCorretorDoItem(item: any, corretorIdFinal: string | null) {
    const adm = getAdministradoraLogada()
    if (!adm?.id || !item) throw new Error("Beneficiário inválido")

    let res: Response
    if (item.cliente_tipo === "vida_importada") {
      res = await fetch(`/api/administradora/vidas-importadas/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: adm.id,
          corretor_id: corretorIdFinal,
        }),
      })
    } else {
      res = await fetch(`/api/administradora/clientes/${item.cliente_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: adm.id,
          corretor_id: corretorIdFinal,
        }),
      })
    }
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json?.error || "Erro ao atualizar corretor")
  }

  async function salvarCorretorDoBeneficiario() {
    if (!itemCorretor) return

    const corretorIdFinal = normalizarCorretorId(corretorSelecionadoId)
    const corretorIdAnterior = obterCorretorIdItem(itemCorretor)

    if ((corretorIdAnterior || null) === (corretorIdFinal || null)) {
      setModalCorretorOpen(false)
      setItemCorretor(null)
      return
    }

    try {
      setSalvandoCorretor(true)
      await atualizarCorretorDoItem(itemCorretor, corretorIdFinal)
      await carregarClientes()
      toast.success(corretorIdFinal ? "Corretor atualizado com sucesso." : "Vínculo de corretor removido.")
      setModalCorretorOpen(false)
      setItemCorretor(null)
    } catch (e: any) {
      toast.error(e?.message || "Erro ao atualizar corretor")
    } finally {
      setSalvandoCorretor(false)
    }
  }

  function toggleSelecaoLote(item: any) {
    const key = chaveSelecaoItem(item)
    setSelecionadosLote((prev) => {
      const prox = new Set(prev)
      if (prox.has(key)) prox.delete(key)
      else prox.add(key)
      return prox
    })
  }

  function limparSelecaoLote() {
    setSelecionadosLote(new Set())
  }

  function selecionarTodosFiltradosLote() {
    setSelecionadosLote(new Set(clientesFiltrados.map((item) => chaveSelecaoItem(item))))
  }

  function selecionarPaginaAtualLote() {
    setSelecionadosLote((prev) => {
      const prox = new Set(prev)
      for (const item of clientesPaginados) {
        prox.add(chaveSelecaoItem(item))
      }
      return prox
    })
  }

  function alternarSelecaoPaginaAtualLote() {
    const chavesPagina = clientesPaginados.map((item) => chaveSelecaoItem(item))
    const todosNaPagina = chavesPagina.length > 0 && chavesPagina.every((k) => selecionadosLote.has(k))
    if (todosNaPagina) {
      setSelecionadosLote((prev) => {
        const prox = new Set(prev)
        chavesPagina.forEach((k) => prox.delete(k))
        return prox
      })
    } else {
      selecionarPaginaAtualLote()
    }
  }

  function alternarModoSelecaoCorretorLote() {
    setModoSelecaoCorretorLote((prev) => {
      const proximo = !prev
      if (!proximo) {
        setSelecionadosLote(new Set())
      }
      return proximo
    })
  }

  function entrarModoSelecaoLote() {
    setModoSelecaoCorretorLote(true)
  }

  function obterItensSelecionadosLote() {
    return clientes.filter((item) => selecionadosLote.has(chaveSelecaoItem(item)))
  }

  function slugArquivoGrupo(texto: string) {
    return texto
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 48)
  }

  function descricaoFiltrosRelatorio() {
    const partes: string[] = [modoLista === "cancelados" ? "Cancelados" : "Ativos"]
    if (filtroTipo === "titular") partes.push("somente titulares")
    if (filtroCorretora !== "todas") {
      const nome = corretores.find((c) => c.id === filtroCorretora)?.nome
      partes.push(nome ? `corretora ${nome}` : "corretora filtrada")
    }
    if (filtroPrefixoMatricula !== "todas") partes.push(`matrícula ${filtroPrefixoMatricula}`)
    if (filtroSemCorretor) partes.push("sem corretor")
    if (filtroSemMatricula) partes.push("sem matrícula")
    if (filtroClientesNovos) partes.push("clientes novos")
    if (filtroClientesAntigos) partes.push("clientes antigos")
    if (filtroPagos) partes.push("última fatura paga")
    if (filtro.trim()) partes.push(`busca "${filtro.trim()}"`)
    return partes.join(" · ")
  }

  function obterItensParaRelatorio() {
    const selecionados = obterItensSelecionadosLote()
    if (selecionados.length > 0) return selecionados
    return clientesFiltrados
  }

  function montarLinhasRelatorioGrupo(itens: any[]) {
    return itens.map((item) => {
      const vida = (item?._vida || {}) as Record<string, unknown>
      const can = item?._cancelamento as
        | {
            status_fluxo?: string
            data_solicitacao?: string
            data_cancelamento_operadora?: string | null
            motivo_solicitacao?: string | null
          }
        | undefined
      const linha: Record<string, string | number> = {
        Nome: String(item?.cliente?.nome || "-"),
        Matrícula: obterMatriculaItem(item),
        CPF: formatarCpf(item?.cliente?.cpf || item?.cliente?.cnpj) || "-",
        Tipo: getTipoItem(item) === "titular" ? "Titular" : "Dependente",
        Parentesco: String(vida.parentesco || item?.cliente?.parentesco || "-"),
        Situação: String(item?.situacao || (modoLista === "cancelados" ? "Inativo" : "Ativo")),
        Corretor: obterNomeCorretor(obterCorretorIdItem(item)),
      }
      if (modoLista === "cancelados") {
        linha["Status cancelamento"] = rotuloStatusCancelamento(can?.status_fluxo)
        linha["Solicitado em"] = formatarDataHora(can?.data_solicitacao)
        linha["Operadora em"] = formatarDataCurta(can?.data_cancelamento_operadora)
        linha["Motivo"] = String(can?.motivo_solicitacao || "").trim() || "-"
      }
      return linha
    })
  }

  async function exportarRelatorioExcel() {
    const itens = obterItensParaRelatorio()
    if (itens.length === 0) {
      toast.info("Não há beneficiários para exportar. Aplique um filtro ou selecione clientes.")
      return
    }
    try {
      setExportandoRelatorio("excel")
      const XLSX = await import("xlsx")
      const linhas = montarLinhasRelatorioGrupo(itens)
      const origem = obterItensSelecionadosLote().length > 0 ? "selecionados" : "filtrados"
      const ws = XLSX.utils.json_to_sheet(linhas)
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, "Beneficiarios")
      const nomeGrupo = slugArquivoGrupo(grupo?.nome || "grupo")
      XLSX.writeFile(
        wb,
        `relatorio-${nomeGrupo}-${origem}-${new Date().toISOString().slice(0, 10)}.xlsx`
      )
      toast.success(`Excel gerado com ${linhas.length} beneficiário(s).`)
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Erro ao exportar Excel")
    } finally {
      setExportandoRelatorio("")
    }
  }

  async function exportarRelatorioPdf() {
    const itens = obterItensParaRelatorio()
    if (itens.length === 0) {
      toast.info("Não há beneficiários para exportar. Aplique um filtro ou selecione clientes.")
      return
    }
    try {
      setExportandoRelatorio("pdf")
      const jsPDF = (await import("jspdf")).default
      const linhas = montarLinhasRelatorioGrupo(itens)
      const origem = obterItensSelecionadosLote().length > 0 ? "selecionados" : "filtrados"
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" })
      const margin = 10
      let y = 14
      doc.setFontSize(13)
      doc.setFont(undefined, "bold")
      doc.text("Relatório de beneficiários", margin, y)
      y += 6
      doc.setFontSize(9)
      doc.setFont(undefined, "normal")
      doc.text(`Grupo: ${grupo?.nome || "-"}`, margin, y)
      y += 5
      doc.text(`Filtros: ${descricaoFiltrosRelatorio()}`, margin, y)
      y += 5
      doc.text(
        `Origem: ${origem} · Total: ${linhas.length} · Gerado em: ${new Date().toLocaleString("pt-BR")}`,
        margin,
        y
      )
      y += 8

      const headers = Object.keys(linhas[0] || {})
      const usableWidth = 277
      const colW = Math.max(18, Math.floor(usableWidth / Math.max(headers.length, 1)))
      doc.setFont(undefined, "bold")
      doc.setFontSize(8)
      let x = margin
      headers.forEach((h) => {
        doc.text(String(h), x, y)
        x += colW
      })
      y += 5
      doc.setFont(undefined, "normal")

      linhas.forEach((linha, index) => {
        if (y > 190) {
          doc.addPage("landscape", "a4")
          y = 14
          doc.setFont(undefined, "bold")
          x = margin
          headers.forEach((h) => {
            doc.text(String(h), x, y)
            x += colW
          })
          y += 5
          doc.setFont(undefined, "normal")
        }
        if (index % 2 === 1) {
          doc.setFillColor(248, 250, 252)
          doc.rect(margin, y - 4, usableWidth, 6, "F")
        }
        x = margin
        headers.forEach((h) => {
          const valor = String(linha[h] ?? "-")
          doc.text(doc.splitTextToSize(valor, colW - 2)[0] || valor.slice(0, 28), x, y)
          x += colW
        })
        y += 6
      })

      const nomeGrupo = slugArquivoGrupo(grupo?.nome || "grupo")
      doc.save(`relatorio-${nomeGrupo}-${origem}-${new Date().toISOString().slice(0, 10)}.pdf`)
      toast.success(`PDF gerado com ${linhas.length} beneficiário(s).`)
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Erro ao exportar PDF")
    } finally {
      setExportandoRelatorio("")
    }
  }

  function abrirModalMudarGrupo() {
    const itens = obterItensSelecionadosLote()
    if (itens.length === 0) {
      toast.error("Selecione ao menos um beneficiário")
      return
    }
    const primeiroDestino = todosGrupos.find((g) => g.id !== grupoId)?.id || ""
    setGrupoDestinoId(primeiroDestino)
    setModalMudarGrupoOpen(true)
  }

  async function confirmarMudancaGrupo() {
    const adm = getAdministradoraLogada()
    if (!adm?.id) {
      toast.error("Administradora não identificada")
      return
    }
    if (!grupoDestinoId || grupoDestinoId === grupoId) {
      toast.error("Selecione um grupo de destino diferente do atual")
      return
    }

    const itensSelecionados = obterItensSelecionadosLote()
    const vidaIds = itensSelecionados
      .filter((item) => item.cliente_tipo === "vida_importada")
      .map((item) => String(item.id))
    if (vidaIds.length === 0) {
      toast.error("Nenhum beneficiário importado válido na seleção")
      return
    }

    try {
      setSalvandoMudancaGrupo(true)
      const res = await fetch(`/api/administradora/grupos/${grupoId}/mover-vidas-lote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: adm.id,
          grupo_destino_id: grupoDestinoId,
          vida_ids: vidaIds,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || "Erro ao mudar de grupo")

      const movidas = Number(json?.movidas ?? vidaIds.length)
      const deps = Number(json?.dependentes_incluidos ?? 0)
      const nomeDestino = todosGrupos.find((g) => g.id === grupoDestinoId)?.nome || "novo grupo"

      await carregarClientes()
      setSelecionadosLote(new Set())
      setModoSelecaoCorretorLote(false)
      setModalMudarGrupoOpen(false)
      setGrupoDestinoId("")

      if (deps > 0) {
        toast.success(`${movidas} beneficiário(s) movidos para "${nomeDestino}" (inclui ${deps} dependente(s)).`)
      } else {
        toast.success(`${movidas} beneficiário(s) movidos para "${nomeDestino}".`)
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao mudar de grupo")
    } finally {
      setSalvandoMudancaGrupo(false)
    }
  }

  async function vincularCorretorEmLote() {
    const corretorIdFinal = normalizarCorretorId(corretorLoteId)
    if (!corretorIdFinal) {
      toast.error("Selecione um corretor")
      return
    }
    const itensSelecionados = clientes.filter((item) => selecionadosLote.has(chaveSelecaoItem(item)))
    if (itensSelecionados.length === 0) {
      toast.error("Selecione ao menos um beneficiário")
      return
    }

    const itensParaAtualizar = itensSelecionados.filter(
      (item) => (obterCorretorIdItem(item) || null) !== corretorIdFinal
    )
    if (itensParaAtualizar.length === 0) {
      toast.info("Os beneficiários selecionados já estão vinculados a este corretor.")
      return
    }

    try {
      setSalvandoCorretorLote(true)
      const resultados = await Promise.allSettled(
        itensParaAtualizar.map((item) => atualizarCorretorDoItem(item, corretorIdFinal))
      )
      const sucesso = resultados.filter((r) => r.status === "fulfilled").length
      const erro = resultados.length - sucesso
      await carregarClientes()
      setSelecionadosLote(new Set())
      setModoSelecaoCorretorLote(false)
      setModalCorretorLoteOpen(false)
      setCorretorLoteId("")
      if (erro === 0) {
        toast.success(`${sucesso} beneficiário(s) vinculado(s) ao corretor.`)
      } else {
        toast.warning(`${sucesso} vinculado(s) e ${erro} com erro.`)
      }
    } catch (e: any) {
      toast.error(e?.message || "Erro ao vincular corretor em lote")
    } finally {
      setSalvandoCorretorLote(false)
    }
  }

  async function handleGerarFatura(cliente: any) {
    setClienteSelecionado(cliente)
    setDadosFatura({
      valor: "",
      vencimento: "",
      descricao: `Fatura - ${cliente.cliente.nome || cliente.cliente.nome}`,
    })
    setShowModalGerarFatura(true)
  }

  async function handleConfirmarGerarFatura() {
    if (!dadosFatura.valor || !dadosFatura.vencimento || !clienteSelecionado) {
      toast.error("Preencha todos os campos obrigatórios")
      return
    }

    try {
      setGerandoFatura(true)

      const dados: DadosFatura = {
        cliente_id: clienteSelecionado.cliente_id,
        cliente_tipo: clienteSelecionado.cliente_tipo,
        valor: parseFloat(dadosFatura.valor),
        vencimento: dadosFatura.vencimento,
        descricao: dadosFatura.descricao,
        grupo_id: grupoId,
      }

      const resultado = await FaturamentoService.gerarFatura(dados)

      if (resultado.sucesso) {
        toast.success("Fatura gerada com sucesso!")
        setShowModalGerarFatura(false)
        setDadosFatura({ valor: "", vencimento: "", descricao: "" })
        setClienteSelecionado(null)
      } else {
        toast.error(resultado.erro || "Erro ao gerar fatura")
      }
    } catch (error: any) {
      console.error("Erro ao gerar fatura:", error)
      toast.error("Erro ao gerar fatura: " + error.message)
    } finally {
      setGerandoFatura(false)
    }
  }

  function abrirConfirmSolicitarCancelamento(item: any) {
    setItemParaSolicitarCancelamento(item)
    setMotivoSolicitacaoCancelamento("")
    setConfirmSolicitarCancelamentoOpen(true)
  }

  async function handleSolicitarCancelamento(item: any) {
    const adm = getAdministradoraLogada()
    if (!adm?.id) {
      toast.error("Administradora não identificada.")
      return
    }
    if (item?.cliente_tipo !== "vida_importada") {
      toast.error("Solicitação de cancelamento está disponível apenas para vidas importadas.")
      return
    }
    try {
      setSolicitandoCancelamento(true)
      const res = await fetch("/api/administradora/beneficiarios/cancelamentos/solicitar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: adm.id,
          grupo_id: grupoId,
          beneficiario_id: item.id,
          motivo_solicitacao: motivoSolicitacaoCancelamento || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || "Erro ao solicitar cancelamento")

      await carregarClientes()

      toast.success("Cancelamento solicitado com sucesso.")
      setConfirmSolicitarCancelamentoOpen(false)
      setItemParaSolicitarCancelamento(null)
      setMotivoSolicitacaoCancelamento("")
    } catch (e: any) {
      toast.error(e?.message || "Erro ao solicitar cancelamento")
    } finally {
      setSolicitandoCancelamento(false)
    }
  }

  const clientesAtivos = useMemo(() => clientes.filter(isBeneficiarioAtivo), [clientes])

  const resumoCards = useMemo(
    () => ({
      total: clientesAtivos.length,
      titulares: clientesAtivos.filter((c) => getTipoItem(c) === "titular").length,
      dependentes: clientesAtivos.filter((c) => getTipoItem(c) === "dependente").length,
      cancelados: clientesCancelados.length,
      semCorretor: clientesAtivos.filter((c) => !itemTemCorretor(c)).length,
      semMatricula: clientesAtivos.filter((c) => !itemTemMatricula(c)).length,
    }),
    [clientesAtivos, clientesCancelados, corretores]
  )

  const listaBaseModo = modoLista === "ativos" ? clientesAtivos : clientesCancelados

  const gruposPrefixoMatricula = useMemo(() => {
    const contagem = new Map<string, number>()
    for (const item of listaBaseModo) {
      const prefixo = prefixoGrupoMatricula(obterMatriculaItem(item))
      if (!prefixo) continue
      contagem.set(prefixo, (contagem.get(prefixo) || 0) + 1)
    }
    return Array.from(contagem.entries())
      .map(([prefixo, total]) => ({ prefixo, total }))
      .sort((a, b) => a.prefixo.localeCompare(b.prefixo, "pt-BR"))
  }, [listaBaseModo])

  /** Mesma base visível na tabela antes dos chips (respeita aba Ativos/Cancelados + tipo Titular/Todos). */
  const listaBaseContagemFiltros = useMemo(() => {
    if (filtroTipo === "titular") {
      return listaBaseModo.filter((c) => getTipoItem(c) === "titular")
    }
    return listaBaseModo
  }, [listaBaseModo, filtroTipo])

  const contagemFiltrosRapidos = useMemo(
    () => ({
      semCorretor: listaBaseContagemFiltros.filter((c) => !itemTemCorretor(c)).length,
      semMatricula: listaBaseContagemFiltros.filter((c) => !itemTemMatricula(c)).length,
      clientesNovos: listaBaseContagemFiltros.filter((c) => itemEhClienteNovo(c)).length,
      clientesAntigos: listaBaseContagemFiltros.filter((c) => itemEhClienteAntigo(c)).length,
      pagos: listaBaseContagemFiltros.filter((c) => itemUltimaFaturaPaga(c)).length,
    }),
    [listaBaseContagemFiltros, corretores]
  )

  const filtrosRapidosAtivos =
    filtroSemCorretor ||
    filtroSemMatricula ||
    filtroClientesNovos ||
    filtroClientesAntigos ||
    filtroPagos

  const clientesFiltrados = listaBaseModo.filter((item) => {
    if (filtroTipo === "titular" && getTipoItem(item) !== "titular") return false
    if (filtroSemCorretor && itemTemCorretor(item)) return false
    if (filtroCorretora !== "todas") {
      const corretorId = obterCorretorIdItem(item)
      if ((corretorId || "") !== filtroCorretora) return false
    }
    if (filtroSemMatricula && itemTemMatricula(item)) return false
    if (filtroPrefixoMatricula !== "todas") {
      if (prefixoGrupoMatricula(obterMatriculaItem(item)) !== filtroPrefixoMatricula) return false
    }
    if (filtroClientesNovos && !itemEhClienteNovo(item)) return false
    if (filtroClientesAntigos && !itemEhClienteAntigo(item)) return false
    if (filtroPagos && !itemUltimaFaturaPaga(item)) return false
    if (!filtro.trim()) return true
    const termoNome = filtro.toLowerCase().trim()
    const termoDigitos = termoNome.replace(/\D/g, "")
    const nome = (item.cliente?.nome || "").toLowerCase()
    const cpfCnpj = (formatarCpf(item.cliente?.cpf || item.cliente?.cnpj) || "").replace(/\D/g, "")
    const matchNome = termoNome.length > 0 && nome.includes(termoNome)
    const matchCpf = termoDigitos.length > 0 && cpfCnpj.includes(termoDigitos)
    return matchNome || matchCpf
  })

  const totalPaginas = Math.max(1, Math.ceil(clientesFiltrados.length / itensPorPagina))
  const paginaAtualAjustada = Math.min(paginaAtual, totalPaginas)
  const clientesPaginados = clientesFiltrados.slice(
    (paginaAtualAjustada - 1) * itensPorPagina,
    paginaAtualAjustada * itensPorPagina
  )
  const inicio = (paginaAtualAjustada - 1) * itensPorPagina + 1
  const fim = Math.min(paginaAtualAjustada * itensPorPagina, clientesFiltrados.length)
  const totalSelecionadosLote = clientes.filter((item) =>
    selecionadosLote.has(chaveSelecaoItem(item))
  ).length
  const chavesPaginaAtual = clientesPaginados.map((item) => chaveSelecaoItem(item))
  const paginaInteiraSelecionada =
    chavesPaginaAtual.length > 0 && chavesPaginaAtual.every((k) => selecionadosLote.has(k))
  const paginaParcialmenteSelecionada =
    chavesPaginaAtual.some((k) => selecionadosLote.has(k)) && !paginaInteiraSelecionada

  const chaveSelecaoPrefixo =
    filtroPrefixoMatricula === "todas"
      ? ""
      : clientesFiltrados.map((item) => chaveSelecaoItem(item)).join("\n")

  useEffect(() => {
    if (modoLista !== "ativos" || filtroPrefixoMatricula === "todas") return
    setModoSelecaoCorretorLote(true)
    setSelecionadosLote(new Set(chaveSelecaoPrefixo ? chaveSelecaoPrefixo.split("\n") : []))
  }, [filtroPrefixoMatricula, chaveSelecaoPrefixo, modoLista])

  useEffect(() => {
    setPaginaAtual(1)
  }, [filtro, filtroTipo, filtroCorretora, filtroSemCorretor, filtroSemMatricula, filtroClientesNovos, filtroClientesAntigos, filtroPagos, filtroPrefixoMatricula, modoLista])

  useEffect(() => {
    if (modoLista === "cancelados") {
      setModoSelecaoCorretorLote(false)
      setSelecionadosLote(new Set())
    }
  }, [modoLista])

  useEffect(() => {
    setSelecionadosLote((prev) => {
      if (prev.size === 0) return prev
      const validos = new Set(clientes.map((item) => chaveSelecaoItem(item)))
      const prox = new Set<string>()
      prev.forEach((id) => {
        if (validos.has(id)) prox.add(id)
      })
      return prox.size === prev.size ? prev : prox
    })
  }, [clientes])

  const titularesDoGrupo = useMemo(() => {
    return clientes
      .filter((c: any) => c.cliente_tipo === "vida_importada" && getTipoItem(c) === "titular")
      .map((c: any) => {
        const cpfDigitos = (c.cliente?.cpf || "").toString().replace(/\D/g, "")
        return { cpf: cpfDigitos, nome: (c.cliente?.nome || "-").trim(), id: c.id }
      })
      .filter((t: any) => t.cpf.length >= 11)
  }, [clientes])

  function renderPaginacaoTabela() {
    if (!(totalPaginas > 1 || clientesFiltrados.length > 0)) return null
    return (
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-gray-200 bg-gray-50/50">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-gray-600">
            Mostrando {inicio} a {fim} de {clientesFiltrados.length}
          </p>
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-600">Itens por página:</span>
            <Select
              value={String(itensPorPagina)}
              onValueChange={(v) => {
                setItensPorPagina(Number(v))
                setPaginaAtual(1)
              }}
            >
              <SelectTrigger className="h-8 w-[70px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="25">25</SelectItem>
                <SelectItem value="50">50</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPaginaAtual((p) => Math.max(1, p - 1))}
            disabled={paginaAtualAjustada <= 1}
            className="h-8"
          >
            <ChevronLeft className="h-4 w-4 mr-1" />
            Anterior
          </Button>
          <span className="text-sm text-gray-600 min-w-[80px] text-center">
            Página {paginaAtualAjustada} de {totalPaginas}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPaginaAtual((p) => Math.min(totalPaginas, p + 1))}
            disabled={paginaAtualAjustada >= totalPaginas}
            className="h-8"
          >
            Próximo
            <ChevronRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      </div>
    )
  }

  if (loading || !cargaInicialConcluida) {
    return (
      <div className="flex min-h-[50vh] sm:min-h-[60vh] w-full flex-col items-center justify-center gap-4 px-4 py-16">
        <div className="loading-corporate" />
        <div className="max-w-sm text-center">
          <p className="text-sm font-semibold text-slate-700">
            {grupo?.nome ? grupo.nome : "Carregando grupo"}
          </p>
          <p className="mt-1 text-sm text-slate-500">Buscando beneficiários e matrículas…</p>
        </div>
      </div>
    )
  }

  if (!grupo) {
    return (
      <div className="text-center py-8">
        <p className="text-gray-500">Grupo não encontrado</p>
        <Button onClick={() => router.push("/administradora/grupos-beneficiarios")} className="mt-4">
          Voltar
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-gray-50 to-white rounded-lg border border-gray-200 shadow-sm p-4 md:p-6">
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight font-sans break-words">
                {grupo.nome}
              </h1>
              {grupo.descricao && (
                <p className="text-gray-600 mt-1 font-medium break-words">{grupo.descricao}</p>
              )}
            </div>
            <Button
              onClick={() => router.push("/administradora/grupos-beneficiarios")}
              className="bg-[#0F172A] hover:bg-[#1E293B] text-white font-bold px-3 sm:px-4 py-2 h-10 shadow-lg rounded shrink-0"
            >
              <ArrowLeft className="h-4 w-4 sm:mr-2" />
              <span className="hidden sm:inline">Voltar</span>
            </Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <div className="flex flex-col gap-1 min-w-0">
              <Label className="text-xs text-gray-600">Matrícula</Label>
              <Select
                value={filtroPrefixoMatricula}
                onValueChange={(valor) => {
                  setFiltroPrefixoMatricula(valor)
                  if (valor !== "todas") {
                    setFiltroSemMatricula(false)
                    setFiltroTipo("todos")
                  }
                }}
              >
                <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                  <SelectValue placeholder="Todas as matrículas" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value="todas">Todas as matrículas</SelectItem>
                  {gruposPrefixoMatricula.map((grupoMatricula) => (
                    <SelectItem key={grupoMatricula.prefixo} value={grupoMatricula.prefixo}>
                      Grupo {grupoMatricula.prefixo} ({grupoMatricula.total})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <Label className="text-xs text-gray-600">Corretora</Label>
              <Select value={filtroCorretora} onValueChange={setFiltroCorretora}>
                <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                  <SelectValue placeholder="Todas as corretoras" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="todas">Todas as corretoras</SelectItem>
                  {corretores.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <Label className="text-xs text-gray-600">Busca</Label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                <Input
                  placeholder="Nome ou CPF"
                  value={filtro}
                  onChange={(e) => setFiltro(e.target.value)}
                  className="pl-10 h-10 w-full border-2 border-gray-300 focus:border-[#0F172A] rounded-lg"
                />
              </div>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <Label className="text-xs text-gray-600">Tipo</Label>
              <Select value={filtroTipo} onValueChange={(v) => setFiltroTipo(v as "titular" | "todos")}>
                <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                  <SelectValue placeholder="Tipo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="titular">Titular</SelectItem>
                  <SelectItem value="todos">Titular e Dependentes</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        {(contagemFiltrosRapidos.semCorretor > 0 ||
          contagemFiltrosRapidos.semMatricula > 0 ||
          contagemFiltrosRapidos.clientesNovos > 0 ||
          contagemFiltrosRapidos.clientesAntigos > 0 ||
          contagemFiltrosRapidos.pagos > 0 ||
          filtrosRapidosAtivos) && (
          <div className="mt-4 pt-4 border-t border-gray-100 flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 mr-0.5">
              Filtros rápidos
            </span>
            <span className="text-[10px] text-gray-400 mr-1 hidden sm:inline">
              · {modoLista === "ativos" ? "ativos" : "cancelados"}
              {filtroTipo === "titular" ? ", titulares" : ""}
            </span>
            <FiltroChipRapido
              ativo={filtroSemCorretor}
              onClick={() => setFiltroSemCorretor((prev) => !prev)}
              label="Sem corretor"
              contagem={contagemFiltrosRapidos.semCorretor}
              icone={UserX}
            />
            <FiltroChipRapido
              ativo={filtroSemMatricula}
              onClick={() => setFiltroSemMatricula((prev) => !prev)}
              label="Sem matrícula"
              contagem={contagemFiltrosRapidos.semMatricula}
              icone={CreditCard}
            />
            <FiltroChipRapido
              ativo={filtroClientesNovos}
              onClick={() => setFiltroClientesNovos((prev) => !prev)}
              label="Clientes novos"
              contagem={contagemFiltrosRapidos.clientesNovos}
              icone={UserPlus}
              dica="Beneficiários com exatamente 1 boleto gerado"
            />
            <FiltroChipRapido
              ativo={filtroClientesAntigos}
              onClick={() => setFiltroClientesAntigos((prev) => !prev)}
              label="Clientes antigos"
              contagem={contagemFiltrosRapidos.clientesAntigos}
              icone={Users}
              dica="Beneficiários com mais de 2 boletos gerados"
            />
            <FiltroChipRapido
              ativo={filtroPagos}
              onClick={() => setFiltroPagos((prev) => !prev)}
              label="Pagos"
              contagem={contagemFiltrosRapidos.pagos}
              icone={CheckCircle}
              dica="Última fatura (vencimento mais recente) com status pago"
            />
            {filtrosRapidosAtivos && (
              <button
                type="button"
                onClick={() => {
                  setFiltroSemCorretor(false)
                  setFiltroSemMatricula(false)
                  setFiltroClientesNovos(false)
                  setFiltroClientesAntigos(false)
                  setFiltroPagos(false)
                }}
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full text-xs text-gray-500 hover:text-gray-800 hover:bg-gray-100 transition-colors"
              >
                <X className="h-3 w-3" />
                Limpar
              </button>
            )}
          </div>
        )}
      </div>

      {/* Informações do Grupo */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
        <Card className="border border-slate-200 bg-white shadow-sm rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Beneficiários ativos
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="text-2xl font-bold text-slate-800 tracking-tight">{resumoCards.total}</div>
          </CardContent>
        </Card>

        <Card className="border border-slate-200 bg-white shadow-sm rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Titulares ativos
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="text-2xl font-bold text-slate-800 tracking-tight">{resumoCards.titulares}</div>
          </CardContent>
        </Card>

        <Card className="border border-slate-200 bg-white shadow-sm rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Dependentes ativos
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="text-2xl font-bold text-slate-800 tracking-tight">{resumoCards.dependentes}</div>
          </CardContent>
        </Card>

        <Card className="border border-slate-200 bg-white shadow-sm rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Cancelados
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="text-2xl font-bold text-slate-600 tracking-tight">{resumoCards.cancelados}</div>
          </CardContent>
        </Card>

        <Card className="border border-slate-200 bg-white shadow-sm rounded-lg">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Status do grupo
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <span
              className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-sm border ${
                grupo.ativo
                  ? "bg-slate-100 text-slate-800 border-slate-300"
                  : "bg-gray-100 text-gray-600 border-gray-300"
              }`}
            >
              {grupo.ativo ? "Ativo" : "Inativo"}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* Lista de Clientes - mesmo design da tabela de grupos */}
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-200 bg-gray-50/50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={modoLista === "ativos" ? "default" : "outline"}
              className={modoLista === "ativos" ? "bg-[#0F172A] hover:bg-[#1E293B] text-white" : ""}
              onClick={() => setModoLista("ativos")}
            >
              Ativos ({resumoCards.total})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={modoLista === "cancelados" ? "default" : "outline"}
              className={
                modoLista === "cancelados"
                  ? "bg-[#0F172A] hover:bg-[#1E293B] text-white"
                  : "text-slate-600"
              }
              onClick={() => setModoLista("cancelados")}
            >
              <UserMinus className="h-3.5 w-3.5 mr-1.5 opacity-80" strokeWidth={1.75} />
              Cancelados ({resumoCards.cancelados})
            </Button>
            {modoLista === "ativos" && modoSelecaoCorretorLote && (
              <p className="text-sm text-gray-600 ml-1">
                Selecionados: <span className="font-semibold text-gray-900">{totalSelecionadosLote}</span>
                <span className="text-gray-400 mx-1">·</span>
                <span className="text-gray-500">Marque os beneficiários e use a ação desejada</span>
              </p>
            )}
            {loadingClientes && (
              <span className="text-xs text-gray-500 animate-pulse">Carregando beneficiários...</span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportandoRelatorio !== "" || obterItensParaRelatorio().length === 0}
              onClick={() => void exportarRelatorioExcel()}
              title={
                totalSelecionadosLote > 0
                  ? `Exportar ${totalSelecionadosLote} selecionado(s)`
                  : `Exportar ${clientesFiltrados.length} filtrado(s)`
              }
            >
              {exportandoRelatorio === "excel" ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5 mr-1.5" />
              )}
              Excel
              {totalSelecionadosLote > 0
                ? ` (${totalSelecionadosLote})`
                : clientesFiltrados.length > 0
                  ? ` (${clientesFiltrados.length})`
                  : ""}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportandoRelatorio !== "" || obterItensParaRelatorio().length === 0}
              onClick={() => void exportarRelatorioPdf()}
              title={
                totalSelecionadosLote > 0
                  ? `Exportar ${totalSelecionadosLote} selecionado(s)`
                  : `Exportar ${clientesFiltrados.length} filtrado(s)`
              }
            >
              {exportandoRelatorio === "pdf" ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5 mr-1.5" />
              )}
              PDF
              {totalSelecionadosLote > 0
                ? ` (${totalSelecionadosLote})`
                : clientesFiltrados.length > 0
                  ? ` (${clientesFiltrados.length})`
                  : ""}
            </Button>
            {modoLista === "cancelados" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => router.push("/administradora/beneficiarios/cancelados")}
              >
                Tela de cancelamentos
              </Button>
            )}
            {modoLista === "ativos" && (
              <>
                {!modoSelecaoCorretorLote ? (
                  <>
                    <Button variant="outline" size="sm" onClick={entrarModoSelecaoLote}>
                      <Users className="h-3.5 w-3.5 mr-1.5" />
                      Vincular corretor em lote
                    </Button>
                    <Button variant="outline" size="sm" onClick={entrarModoSelecaoLote}>
                      <ArrowRightLeft className="h-3.5 w-3.5 mr-1.5" />
                      Mudar de grupo
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="default"
                      size="sm"
                      className="bg-[#0F172A] hover:bg-[#1E293B] text-white"
                      onClick={alternarModoSelecaoCorretorLote}
                    >
                      Cancelar seleção
                    </Button>
                    <Button variant="outline" size="sm" onClick={selecionarPaginaAtualLote}>
                      Selecionar página
                    </Button>
                    <Button variant="outline" size="sm" onClick={selecionarTodosFiltradosLote}>
                      Selecionar filtrados ({clientesFiltrados.length})
                    </Button>
                    <Button variant="outline" size="sm" onClick={limparSelecaoLote}>
                      Limpar seleção
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={totalSelecionadosLote === 0}
                      onClick={() => setModalCorretorLoteOpen(true)}
                    >
                      Vincular corretor ({totalSelecionadosLote})
                    </Button>
                    <Button
                      size="sm"
                      className="bg-[#0F172A] hover:bg-[#1E293B] text-white"
                      disabled={totalSelecionadosLote === 0}
                      onClick={abrirModalMudarGrupo}
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5 mr-1.5" />
                      Mudar de grupo ({totalSelecionadosLote})
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
        {loadingClientes ? (
          <div className="px-4 py-8 text-sm text-gray-500 animate-pulse">Carregando informações dos beneficiários...</div>
        ) : clientesFiltrados.length === 0 ? (
          <div className="text-center py-8 text-gray-500">
            {modoLista === "cancelados"
              ? filtro.trim() ||
                  filtroTipo !== "titular" ||
                  filtroCorretora !== "todas" ||
                  filtroPrefixoMatricula !== "todas" ||
                  filtrosRapidosAtivos
                ? "Nenhum cancelado encontrado com os filtros aplicados"
                : "Nenhum beneficiário cancelado neste grupo"
              : filtro.trim() ||
                  filtroTipo !== "titular" ||
                  filtroCorretora !== "todas" ||
                  filtroPrefixoMatricula !== "todas" ||
                  filtrosRapidosAtivos
                ? "Nenhum cliente encontrado com os filtros aplicados"
                : "Nenhum cliente ativo vinculado a este grupo"}
          </div>
        ) : modoLista === "cancelados" ? (
          <>
            <Table>
              <TableHeader>
                <TableRow className="bg-gray-50">
                  <TableHead className="font-bold">Nome</TableHead>
                  <TableHead className="font-bold hidden md:table-cell">Matrícula</TableHead>
                  <TableHead className="font-bold">CPF/CNPJ</TableHead>
                  <TableHead className="font-bold">Tipo</TableHead>
                  <TableHead className="font-bold">Status cancelamento</TableHead>
                  <TableHead className="font-bold">Solicitado em</TableHead>
                  <TableHead className="font-bold">Operadora em</TableHead>
                  <TableHead className="font-bold min-w-[140px]">Motivo</TableHead>
                  <TableHead className="font-bold text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {clientesPaginados.map((item) => {
                  const can = item._cancelamento as
                    | {
                        status_fluxo?: string
                        data_solicitacao?: string
                        data_cancelamento_operadora?: string | null
                        motivo_solicitacao?: string | null
                      }
                    | undefined
                  return (
                    <TableRow key={`cancelado-${item.id}`} className="hover:bg-slate-50/80">
                      <TableCell className="font-medium">
                        <div>{item.cliente?.nome || "—"}</div>
                        <p className="text-xs text-gray-500 mt-0.5 md:hidden font-normal tabular-nums">
                          Matrícula: {obterMatriculaItem(item)}
                        </p>
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-sm text-gray-700 tabular-nums whitespace-nowrap">
                        {obterMatriculaItem(item)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatarCpf(item.cliente?.cpf || item.cliente?.cnpj) || "—"}</TableCell>
                      <TableCell>
                        <span className="inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-sm border bg-gray-100 text-gray-700 border-gray-200">
                          {getTipoItem(item) === "titular" ? "Titular" : "Dependente"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-sm border bg-slate-50 text-slate-600 border-slate-200">
                          {rotuloStatusCancelamento(can?.status_fluxo)}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm text-gray-700">{formatarDataHora(can?.data_solicitacao)}</TableCell>
                      <TableCell className="text-sm text-gray-700">
                        {formatarDataCurta(can?.data_cancelamento_operadora)}
                      </TableCell>
                      <TableCell className="text-sm text-gray-700 max-w-[220px] whitespace-normal break-words">
                        {can?.motivo_solicitacao?.trim() || "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {item.cliente_tipo === "vida_importada" ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              router.push(
                                `/administradora/grupos-beneficiarios/${grupoId}/beneficiario/vida-${item.id}`
                              )
                            }
                            className="h-8 border-slate-200 text-slate-600 hover:bg-slate-50"
                            title="Visualizar ficha"
                          >
                            <FileSearch className="h-4 w-4 mr-1" />
                            Ver
                          </Button>
                        ) : (
                          <span className="text-xs text-gray-400">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            {renderPaginacaoTabela()}
          </>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow className="bg-gray-50">
                  {modoSelecaoCorretorLote && (
                    <TableHead className="font-bold w-[50px]">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[#0F172A] cursor-pointer"
                        checked={paginaInteiraSelecionada}
                        ref={(el) => {
                          if (el) el.indeterminate = paginaParcialmenteSelecionada
                        }}
                        onChange={alternarSelecaoPaginaAtualLote}
                        title="Selecionar todos desta página"
                      />
                    </TableHead>
                  )}
                  <TableHead className="font-bold">Nome</TableHead>
                  <TableHead className="font-bold hidden md:table-cell">Matrícula</TableHead>
                  <TableHead className="font-bold">CPF/CNPJ</TableHead>
                  <TableHead className="font-bold">Tipo</TableHead>
                  <TableHead className="font-bold">Situação</TableHead>
                  <TableHead className="font-bold">Corretor(a)</TableHead>
                  <TableHead className="font-bold text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {clientesPaginados.map((item) => {
                  const ehDependenteSemTitular =
                    item.cliente_tipo === "vida_importada" &&
                    getTipoItem(item) === "dependente" &&
                    (() => {
                      const cpfTit = String((item._vida?.cpf_titular ?? item.cliente?.cpf_titular ?? "")).replace(/\D/g, "")
                      return !cpfTit || cpfTit.length < 11 || !titularesDoGrupo.some((t: any) => t.cpf === cpfTit)
                    })()
                  return (
                  <TableRow key={item.id} className="hover:bg-gray-50">
                    {modoSelecaoCorretorLote && (
                      <TableCell>
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[#0F172A] cursor-pointer"
                          checked={selecionadosLote.has(chaveSelecaoItem(item))}
                          onChange={() => toggleSelecaoLote(item)}
                          title="Selecionar para vincular corretor"
                        />
                      </TableCell>
                    )}
                    <TableCell className="font-medium">
                      <div>
                        {item.cliente?.nome || "-"}
                        {ehDependenteSemTitular && (
                          <p className="text-xs text-amber-600 mt-0.5 font-normal">Vincular titular</p>
                        )}
                        <p className="text-xs text-gray-500 mt-0.5 md:hidden font-normal tabular-nums">
                          Matrícula: {obterMatriculaItem(item)}
                        </p>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-gray-700 tabular-nums whitespace-nowrap">
                      {obterMatriculaItem(item)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatarCpf(item.cliente?.cpf || item.cliente?.cnpj) || "-"}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-sm border ${
                          getTipoItem(item) === "titular"
                            ? "bg-slate-100 text-slate-800 border-slate-300"
                            : "bg-gray-100 text-gray-600 border-gray-300"
                        }`}
                      >
                        {getTipoItem(item) === "titular" ? "Titular" : "Dependente"}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-xs font-semibold rounded-sm border ${
                          item.situacao === "Ativo"
                            ? "bg-slate-100 text-slate-800 border-slate-300"
                            : "bg-gray-100 text-gray-600 border-gray-300"
                        }`}
                      >
                        {item.situacao || "Ativo"}
                      </span>
                    </TableCell>
                    <TableCell className="text-gray-700">
                      {obterNomeCorretor(obterCorretorIdItem(item))}
                    </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {item.cliente_tipo !== "vida_importada" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleGerarFatura(item)}
                          className="h-8 w-8 p-0 border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-800 hover:border-slate-300 rounded-md"
                          title="Gerar Fatura"
                        >
                          <FileText className="h-4 w-4" />
                        </Button>
                      )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            const destino = item.cliente_tipo === "vida_importada" ? `vida-${item.id}` : `vinculo-${item.id}`
                            router.push(`/administradora/grupos-beneficiarios/${grupoId}/beneficiario/${destino}`)
                          }}
                          className="h-8 w-8 p-0 border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-800 hover:border-slate-300 rounded-md"
                          title="Visualizar"
                        >
                          <FileSearch className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => abrirModalCorretor(item)}
                          className="h-8 w-8 p-0 border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-800 hover:border-slate-300 rounded-md"
                          title={obterCorretorIdItem(item) ? "Trocar corretor" : "Vincular corretor"}
                        >
                          <UserPlus className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => abrirConfirmSolicitarCancelamento(item)}
                          className="h-8 w-8 p-0 border-slate-200 text-amber-600 hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700 rounded-md"
                          title="Solicitar cancelamento"
                          disabled={item.cliente_tipo !== "vida_importada"}
                        >
                          <UserX className="h-4 w-4" />
                        </Button>
                    </div>
                  </TableCell>
                </TableRow>
                  )
                })}
            </TableBody>
          </Table>
          {renderPaginacaoTabela()}
          </>
        )}
      </div>

      <Dialog
        open={confirmSolicitarCancelamentoOpen}
        onOpenChange={(open) => {
          setConfirmSolicitarCancelamentoOpen(open)
          if (!open) {
            setItemParaSolicitarCancelamento(null)
            setMotivoSolicitacaoCancelamento("")
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Solicitar cancelamento</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-gray-600">
              Beneficiário:{" "}
              <span className="font-medium text-gray-900">
                {itemParaSolicitarCancelamento?.cliente?.nome || "—"}
              </span>
            </p>
            <p className="text-xs text-amber-700">
              Se for titular, os dependentes vinculados também serão desativados imediatamente.
            </p>
            <div>
              <Label className="text-sm">Motivo da solicitação (opcional)</Label>
              <Input
                value={motivoSolicitacaoCancelamento}
                onChange={(e) => setMotivoSolicitacaoCancelamento(e.target.value)}
                placeholder="Ex: solicitado pelo cliente em 01/03"
                className="mt-1.5"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmSolicitarCancelamentoOpen(false)} disabled={solicitandoCancelamento}>
              Cancelar
            </Button>
            <Button
              onClick={() =>
                itemParaSolicitarCancelamento && handleSolicitarCancelamento(itemParaSolicitarCancelamento)
              }
              disabled={solicitandoCancelamento}
              className="bg-amber-600 hover:bg-amber-700 text-white"
            >
              {solicitandoCancelamento ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Solicitando...
                </>
              ) : (
                "Confirmar solicitação"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={modalCorretorOpen} onOpenChange={setModalCorretorOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {obterCorretorIdItem(itemCorretor) ? "Trocar corretor do beneficiario" : "Vincular corretor ao beneficiario"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-gray-600">
              Beneficiario: <span className="font-medium text-gray-900">{itemCorretor?.cliente?.nome || "—"}</span>
            </p>
            <div>
              <Label className="text-sm">Corretor(a)</Label>
              <Select value={corretorSelecionadoId} onValueChange={setCorretorSelecionadoId}>
                <SelectTrigger className="mt-1.5">
                  <SelectValue placeholder="Selecione o corretor" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__nenhum__">Sem corretor</SelectItem>
                  {corretores.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalCorretorOpen(false)} disabled={salvandoCorretor}>
              Cancelar
            </Button>
            <Button onClick={salvarCorretorDoBeneficiario} disabled={salvandoCorretor}>
              {salvandoCorretor ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                "Salvar"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={modalCorretorLoteOpen} onOpenChange={setModalCorretorLoteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Vincular corretor em lote</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-gray-600">
              Beneficiários selecionados:{" "}
              <span className="font-medium text-gray-900">{totalSelecionadosLote}</span>
            </p>
            <p className="text-xs text-gray-500">
              O corretor escolhido será aplicado a todos os selecionados (substituindo vínculo anterior, se houver).
            </p>
            <div>
              <Label className="text-sm">Corretor(a)</Label>
              <Select value={corretorLoteId} onValueChange={setCorretorLoteId}>
                <SelectTrigger className="mt-1.5">
                  <SelectValue placeholder="Selecione o corretor" />
                </SelectTrigger>
                <SelectContent>
                  {corretores.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalCorretorLoteOpen(false)} disabled={salvandoCorretorLote}>
              Cancelar
            </Button>
            <Button onClick={vincularCorretorEmLote} disabled={salvandoCorretorLote || !corretorLoteId}>
              {salvandoCorretorLote ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                "Vincular"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={modalMudarGrupoOpen} onOpenChange={setModalMudarGrupoOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mudar beneficiários de grupo</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-gray-600">
              <span className="font-semibold text-gray-900">{totalSelecionadosLote}</span> beneficiário(s)
              selecionado(s) sairão de{" "}
              <span className="font-medium text-gray-800">{grupo?.nome || "grupo atual"}</span>.
              Dependentes dos titulares selecionados também serão movidos.
            </p>
            <div>
              <Label className="text-xs text-gray-600">Grupo de destino</Label>
              <Select value={grupoDestinoId} onValueChange={setGrupoDestinoId}>
                <SelectTrigger className="mt-1 h-10 w-full">
                  <SelectValue placeholder="Selecione o grupo" />
                </SelectTrigger>
                <SelectContent>
                  {todosGrupos
                    .filter((g) => g.id !== grupoId)
                    .map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.nome}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              Esta ação altera o grupo dos beneficiários selecionados. Confirme apenas se o destino estiver correto.
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setModalMudarGrupoOpen(false)}
              disabled={salvandoMudancaGrupo}
            >
              Cancelar
            </Button>
            <Button
              className="bg-[#0F172A] hover:bg-[#1E293B] text-white"
              onClick={confirmarMudancaGrupo}
              disabled={salvandoMudancaGrupo || !grupoDestinoId || grupoDestinoId === grupoId}
            >
              {salvandoMudancaGrupo ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Movendo...
                </>
              ) : (
                "Confirmar mudança"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Gerar Fatura */}
      {showModalGerarFatura && clienteSelecionado && (
        <div className="fixed inset-0 flex items-center justify-center z-[100] p-4 bg-black/50">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6">
            <h3 className="text-xl font-bold text-gray-900 mb-4">
              Gerar Fatura - {clienteSelecionado.cliente?.nome}
            </h3>

            <div className="space-y-4">
              <div>
                <Label className="text-sm font-bold text-gray-700 mb-2 block">
                  Valor <span className="text-red-500">*</span>
                </Label>
                <Input
                  type="number"
                  step="0.01"
                  value={dadosFatura.valor}
                  onChange={(e) => setDadosFatura({ ...dadosFatura, valor: e.target.value })}
                  placeholder="0.00"
                  className="h-12 border-2 border-gray-300 focus:border-[#0F172A] rounded-lg"
                />
              </div>

              <div>
                <Label className="text-sm font-bold text-gray-700 mb-2 block">
                  Data de Vencimento <span className="text-red-500">*</span>
                </Label>
                <Input
                  type="date"
                  value={dadosFatura.vencimento}
                  onChange={(e) => setDadosFatura({ ...dadosFatura, vencimento: e.target.value })}
                  className="h-12 border-2 border-gray-300 focus:border-[#0F172A] rounded-lg"
                />
              </div>

              <div>
                <Label className="text-sm font-bold text-gray-700 mb-2 block">
                  Descrição
                </Label>
                <Input
                  value={dadosFatura.descricao}
                  onChange={(e) => setDadosFatura({ ...dadosFatura, descricao: e.target.value })}
                  placeholder="Descrição da fatura"
                  className="h-12 border-2 border-gray-300 focus:border-[#0F172A] rounded-lg"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 mt-6">
              <Button
                variant="outline"
                onClick={() => {
                  setShowModalGerarFatura(false)
                  setClienteSelecionado(null)
                }}
                className="h-12"
              >
                Cancelar
              </Button>
              <Button
                onClick={handleConfirmarGerarFatura}
                disabled={gerandoFatura || !dadosFatura.valor || !dadosFatura.vencimento}
                className="bg-[#0F172A] hover:bg-[#1E293B] text-white h-12"
              >
                {gerandoFatura ? "Gerando..." : "Gerar Fatura"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

