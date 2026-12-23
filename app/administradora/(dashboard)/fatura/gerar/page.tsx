"use client"

import { useState, useEffect, useMemo, useRef, useCallback, useTransition, Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { getAdministradoraLogada } from "@/services/auth-administradoras-service"
import { GruposBeneficiariosService, type GrupoBeneficiarios } from "@/services/grupos-beneficiarios-service"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Progress } from "@/components/ui/progress"
import {
  AlertTriangle,
  Banknote,
  Loader2,
  ExternalLink,
  ChevronRight,
  FileCheck,
  CheckCircle2,
  FileText,
  CheckSquare,
  Square,
  Search,
  Minus,
  Plus,
  Info,
  CalendarRange,
  AlertCircle,
  CircleDashed,
  Upload,
  UserX,
  UserCheck,
  ChevronDown,
} from "lucide-react"
import { formatarMoeda, formatarData, formatarDataHora } from "@/utils/formatters"
import {
  calcularProRataFatura,
  sugerirDiasAtivos,
  DIAS_BASE_MES_PRO_RATA,
} from "@/lib/desconto-pro-rata-fatura"
import {
  acrescentarGeradosCheckpoint,
  lerCheckpointLote,
  mesclarBoletosComCheckpoint,
  type BoletoCheckpoint,
} from "@/lib/fatura-lote-checkpoint"
import { cn } from "@/lib/utils"

interface ClienteFatura {
  id: string
  cliente_administradora_id: string
  cliente_nome: string
  cliente_email?: string
  cliente_cpf?: string
  valor_mensal: number
  produto_nome?: string
  dependentes_nomes?: string[]
  dia_vencimento?: string
  isolado_faturamento?: boolean
  isolamento_motivo?: string | null
  isolamento_origem?: string | null
  data_entrada?: string | null
  dias_ativos_sugeridos?: number
}

interface BoletoGrupo {
  id: string
  cliente_administradora_id: string
  cliente_nome: string
  numero_fatura?: string
  valor_total: number
  status: string
  data_vencimento: string
  data_pagamento?: string
  /** Quando a fatura/boleto foi registrado no sistema (created_at). */
  data_geracao?: string | null
  boleto_url?: string
  invoice_url?: string
}

interface Financeira {
  id: string
  nome: string
  instituicao_financeira: string
  status_integracao: string
}

function obterAnoMes(data?: string | null) {
  if (!data) return ""
  const base = String(data).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) return ""
  return base.slice(0, 7)
}

/** Dia do mês (DD) a partir de data yyyy-MM-dd, para filtro de vencimento dos boletos. */
function obterDiaMesVencimento(data?: string | null): string {
  const base = String(data).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) return ""
  return base.slice(8, 10)
}

/** Rótulo curto para select de mês (YYYY-MM). */
function formatarMesAnoResumo(ym: string): string {
  const [y, m] = ym.split("-").map((x) => Number(x))
  if (!y || !m || m < 1 || m > 12) return ym
  return new Date(y, m - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })
}

/** Máximo de boletos por chamada à API (requisições menores evitam 502/timeout do gateway). */
const TAMANHO_CHUNK_LOTE_BOLETOS = 5

function chunkArray<T>(arr: T[], size: number): T[][] {
  if (size <= 0) return [arr]
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size))
  }
  return out
}

function PainelCarregando({ titulo, detalhe }: { titulo: string; detalhe?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-10 px-4 text-center">
      <Loader2 className="h-8 w-8 animate-spin text-slate-700" />
      <p className="text-sm font-semibold text-slate-800">{titulo}</p>
      {detalhe ? <p className="text-xs text-slate-500 max-w-md leading-relaxed">{detalhe}</p> : null}
      <div className="w-full max-w-md space-y-2 pt-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-10 rounded-md bg-slate-100 animate-pulse" />
        ))}
      </div>
    </div>
  )
}

function FaturaGerarPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const queryAbrirClienteFeito = useRef<string | null>(null)
  const [administradoraId, setAdministradoraId] = useState<string | null>(null)
  const [grupos, setGrupos] = useState<GrupoBeneficiarios[]>([])
  const [grupoSelecionado, setGrupoSelecionado] = useState<GrupoBeneficiarios | null>(null)
  const [clientes, setClientes] = useState<ClienteFatura[]>([])
  const [financeiras, setFinanceiras] = useState<Financeira[]>([])
  const [loadingGrupos, setLoadingGrupos] = useState(true)
  const [loadingClientes, setLoadingClientes] = useState(false)
  const [erroCarregarClientes, setErroCarregarClientes] = useState<string | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [clienteSelecionado, setClienteSelecionado] = useState<ClienteFatura | null>(null)
  const [financeiraId, setFinanceiraId] = useState("")
  const [valor, setValor] = useState("")
  const [vencimento, setVencimento] = useState("")
  const [descricao, setDescricao] = useState("")
  const [taxaAdministracao, setTaxaAdministracao] = useState("")
  const [gerando, setGerando] = useState(false)
  const [segundaViaDialogOpen, setSegundaViaDialogOpen] = useState(false)
  const [segundaViaInfo, setSegundaViaInfo] = useState<{
    error?: string
    fatura_existente_id?: string
    fatura_existente_numero?: string
    fatura_existente_status?: string
    fatura_existente_vencimento?: string
  } | null>(null)
  const [motivoSegundaVia, setMotivoSegundaVia] = useState("")
  const [confirmarSegundaVia, setConfirmarSegundaVia] = useState(false)
  const [ultimoBoletoUrl, setUltimoBoletoUrl] = useState<string | null>(null)
  const [ultimoInvoiceUrl, setUltimoInvoiceUrl] = useState<string | null>(null)
  const [faturaGerada, setFaturaGerada] = useState(false)
  const [boletosGrupo, setBoletosGrupo] = useState<BoletoGrupo[]>([])
  const [loadingBoletos, setLoadingBoletos] = useState(false)
  const [selecionadosLote, setSelecionadosLote] = useState<Set<string>>(new Set())
  const [modalLoteOpen, setModalLoteOpen] = useState(false)
  const [gerandoLote, setGerandoLote] = useState(false)
  const [resultadoLote, setResultadoLote] = useState<
    Array<{
      success: boolean
      cliente_administradora_id?: string
      cliente_nome?: string
      boleto_url?: string
      error?: string
      http_status?: number
    }>
  | null>(null)
  const [financeiraLote, setFinanceiraLote] = useState("")
  const [vencimentoLote, setVencimentoLote] = useState("")
  const [taxaLote, setTaxaLote] = useState("")
  const [buscaBoletos, setBuscaBoletos] = useState("")
  /** `todos` = sem filtro de mês; `YYYY-MM` = vencimento naquele mês (campo data_vencimento). */
  const [mesVencimentoBoletos, setMesVencimentoBoletos] = useState<string>("todos")
  /** Dia do mês na data de vencimento do boleto: `todos` | `01` | `10` (alinhado ao cadastro de clientes). */
  const [diaVencimentoBoletos, setDiaVencimentoBoletos] = useState<string>("todos")
  const [paginaBoletos, setPaginaBoletos] = useState(1)
  const [itensPorPaginaBoletos] = useState(10)
  const [buscaClientes, setBuscaClientes] = useState("")
  const [filtroDiaVencimento, setFiltroDiaVencimento] = useState("todos")
  const [draftDiaVencimento, setDraftDiaVencimento] = useState<Record<string, string>>({})
  const [salvandoDiaCliente, setSalvandoDiaCliente] = useState<Record<string, boolean>>({})
  const [paginaClientes, setPaginaClientes] = useState(1)
  const [itensPorPaginaClientes] = useState(10)
  const [boletosMinimizado, setBoletosMinimizado] = useState(false)
  const [clientesMinimizado, setClientesMinimizado] = useState(false)
  /** Progresso durante geração em lote (chunks sequenciais). */
  const [listaClientesAba, setListaClientesAba] = useState<"elegiveis" | "isolados">("elegiveis")
  const [isPendingAba, startTransitionAba] = useTransition()
  const [abaDestinoPendente, setAbaDestinoPendente] = useState<"elegiveis" | "isolados" | null>(null)
  const [statusCarregamentoGrupo, setStatusCarregamentoGrupo] = useState<"idle" | "boletos" | "clientes">("idle")
  const [modalIsolarOpen, setModalIsolarOpen] = useState(false)
  const [modoIsolar, setModoIsolar] = useState<"selecionados" | "layout" | "data" | "extras">("selecionados")
  const [motivoIsolar, setMotivoIsolar] = useState("")
  const [dataEntradaDe, setDataEntradaDe] = useState("")
  const [dataEntradaAte, setDataEntradaAte] = useState("")
  const [isolando, setIsolando] = useState(false)
  const [passoIsolarData, setPassoIsolarData] = useState<"filtro" | "preview">("filtro")
  const [carregandoPreviewIsolar, setCarregandoPreviewIsolar] = useState(false)
  const [previewIsolar, setPreviewIsolar] = useState<
    Array<{
      vida_id: string
      cliente_administradora_id: string | null
      nome: string
      cpf: string
      data_entrada: string | null
      ja_isolado: boolean
    }>
  >([])
  const [arquivoLayoutNome, setArquivoLayoutNome] = useState("")
  const [linhasLayout, setLinhasLayout] = useState<Array<{ nome: string; cpf: string }>>([])
  const [criterioSemValor, setCriterioSemValor] = useState(false)
  const [criterioSemCpf, setCriterioSemCpf] = useState(false)
  const [aplicarProRata, setAplicarProRata] = useState(false)
  const [diasAtivosStr, setDiasAtivosStr] = useState(String(DIAS_BASE_MES_PRO_RATA))
  const [aplicarProRataLote, setAplicarProRataLote] = useState(false)
  const [progressoLote, setProgressoLote] = useState<{
    total: number
    processados: number
    geradosOk: number
    comErro: number
    etapa: number
    totalEtapas: number
  } | null>(null)

  useEffect(() => {
    if (!isPendingAba) setAbaDestinoPendente(null)
  }, [isPendingAba])

  useEffect(() => {
    const adm = getAdministradoraLogada()
    if (!adm?.id) {
      router.push("/administradora/login")
      return
    }
    setAdministradoraId(adm.id)
    carregarGrupos(adm.id)
    carregarFinanceiras(adm.id)
  }, [router])

  async function carregarGrupos(admId: string) {
    try {
      setLoadingGrupos(true)
      const data = await GruposBeneficiariosService.buscarTodos(admId)
      setGrupos(data || [])
    } catch {
      toast.error("Erro ao carregar grupos de beneficiários")
      setGrupos([])
    } finally {
      setLoadingGrupos(false)
    }
  }

  async function carregarClientesDoGrupo(grupoId: string, options?: { silent?: boolean }): Promise<ClienteFatura[] | null> {
    if (!administradoraId) return null
    try {
      setLoadingClientes(true)
      setErroCarregarClientes(null)
      const res = await fetch(
        `/api/administradora/grupos/${grupoId}/clientes-fatura?administradora_id=${encodeURIComponent(administradoraId)}`
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((data as { error?: string })?.error || "Erro ao carregar clientes do grupo")
      const lista = Array.isArray(data) ? (data as ClienteFatura[]) : []
      setClientes(lista)
      return lista
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Erro ao carregar clientes do grupo"
      setErroCarregarClientes(msg)
      if (!options?.silent) {
        toast.error(msg)
      }
      return null
    } finally {
      setLoadingClientes(false)
    }
  }

  async function carregarBoletosDoGrupo(grupoId: string, options?: { silent?: boolean; mes?: string }) {
    if (!administradoraId) return
    const mes =
      options?.mes && options.mes !== "todos"
        ? options.mes
        : mesVencimentoBoletos && mesVencimentoBoletos !== "todos"
          ? mesVencimentoBoletos
          : ""
    try {
      setLoadingBoletos(true)
      const url = new URL("/api/administradora/fatura/boletos-grupo", window.location.origin)
      url.searchParams.set("grupo_id", grupoId)
      url.searchParams.set("administradora_id", administradoraId)
      if (mes) url.searchParams.set("mes_vencimento", mes)
      const res = await fetch(url.toString())
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        const lista = Array.isArray(data) ? (data as BoletoGrupo[]) : []
        const ck = mes ? lerCheckpointLote(administradoraId, grupoId, mes) : null
        setBoletosGrupo(mesclarBoletosComCheckpoint(lista, ck) as BoletoGrupo[])
      } else {
        const msg = typeof (data as { error?: string }).error === "string" ? (data as { error: string }).error : ""
        if (!options?.silent && msg) {
          toast.error(msg)
        }
        if (mes && administradoraId) {
          const ck = lerCheckpointLote(administradoraId, grupoId, mes)
          if (ck?.gerados?.length) {
            setBoletosGrupo((prev) => mesclarBoletosComCheckpoint(prev, ck) as BoletoGrupo[])
          }
        }
      }
    } catch (e) {
      if (!options?.silent) {
        toast.error(e instanceof Error ? e.message : "Erro ao carregar boletos do grupo")
      }
    } finally {
      setLoadingBoletos(false)
    }
  }

  async function carregarFinanceiras(admId: string) {
    try {
      const res = await fetch(
        `/api/administradora/financeiras?administradora_id=${encodeURIComponent(admId)}`
      )
      if (!res.ok) throw new Error("Erro ao carregar financeiras")
      const data = await res.json()
      setFinanceiras(Array.isArray(data) ? data : [])
    } catch {
      setFinanceiras([])
    }
  }

  async function selecionarGrupo(grupo: GrupoBeneficiarios) {
    setGrupoSelecionado(grupo)
    setBoletosMinimizado(false)
    setClientesMinimizado(false)
    setBuscaBoletos("")
    setBuscaClientes("")
    setFiltroDiaVencimento("todos")
    setDiaVencimentoBoletos("todos")
    const hoje = new Date()
    const mesAtual = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`
    setMesVencimentoBoletos(mesAtual)
    setPaginaBoletos(1)
    setPaginaClientes(1)
    setListaClientesAba("elegiveis")
    try {
      setStatusCarregamentoGrupo("boletos")
      await carregarBoletosDoGrupo(grupo.id, { silent: true, mes: mesAtual })
      setStatusCarregamentoGrupo("clientes")
      await carregarClientesDoGrupo(grupo.id, { silent: true })
    } finally {
      setStatusCarregamentoGrupo("idle")
    }
  }

  function abrirModal(cliente: ClienteFatura) {
    setClienteSelecionado(cliente)
    const valorBase = Number(cliente.valor_mensal ?? 0)
    setValor(String(valorBase))
    const dia = String(cliente.dia_vencimento || draftDiaVencimento[cliente.id] || "").replace(/\D/g, "").padStart(2, "0").slice(-2)
    if (dia === "01" || dia === "10") {
      const hoje = new Date()
      const anoAtual = hoje.getFullYear()
      const mesAtual = hoje.getMonth()
      const diaNum = Number(dia)
      const mesRef = hoje.getDate() <= diaNum ? mesAtual : mesAtual + 1
      const data = new Date(anoAtual, mesRef, diaNum)
      setVencimento(data.toISOString().slice(0, 10))
    } else {
      setVencimento("")
    }
    setTaxaAdministracao("")
    setFaturaGerada(false)
    setUltimoBoletoUrl(null)
    setUltimoInvoiceUrl(null)
    // Descrição pré-carregada: Plano (produto) + Titular + quantidade de dependentes
    const partes: string[] = []
    if (cliente.produto_nome) partes.push(`Produto: ${cliente.produto_nome}`)
    partes.push(`Titular: ${cliente.cliente_nome || "—"}`)
    const qtdDeps = cliente.dependentes_nomes?.length ?? 0
    if (qtdDeps > 0) {
      partes.push(`${qtdDeps} dependente(s): ${(cliente.dependentes_nomes ?? []).join(", ")}`)
    }
    setDescricao(partes.join(". "))
    setAplicarProRata(false)
    setDiasAtivosStr(String(cliente.dias_ativos_sugeridos || DIAS_BASE_MES_PRO_RATA))
    setMotivoSegundaVia("")
    setConfirmarSegundaVia(false)
    setSegundaViaInfo(null)
    setModalOpen(true)
  }

  const queryGrupo = searchParams.get("grupo")
  const queryCliente = searchParams.get("cliente")

  useEffect(() => {
    if (!queryGrupo || !queryCliente) {
      queryAbrirClienteFeito.current = null
      return
    }
    if (!administradoraId || loadingGrupos) return
    if (grupos.length === 0) return

    const g = grupos.find((gr) => gr.id === queryGrupo)
    if (!g) {
      toast.error("Grupo da URL não encontrado.")
      router.replace("/administradora/fatura/gerar", { scroll: false })
      return
    }

    const sig = `${queryGrupo}:${queryCliente}`
    if (queryAbrirClienteFeito.current === sig) return
    queryAbrirClienteFeito.current = sig

    let cancelado = false
    void (async () => {
      try {
        await selecionarGrupo(g)
        if (cancelado) return
        const res = await fetch(
          `/api/administradora/grupos/${encodeURIComponent(queryGrupo)}/clientes-fatura?administradora_id=${encodeURIComponent(administradoraId)}`
        )
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast.error((data as { error?: string }).error || "Erro ao carregar cliente para gerar fatura.")
          queryAbrirClienteFeito.current = null
          return
        }
        const list = Array.isArray(data) ? (data as ClienteFatura[]) : []
        const cli = list.find((c) => c.cliente_administradora_id === queryCliente)
        if (cancelado) return
        if (cli) {
          abrirModal(cli)
        } else {
          toast.error("Titular não encontrado na lista de faturamento deste grupo.")
          queryAbrirClienteFeito.current = null
        }
      } catch {
        if (!cancelado) {
          toast.error("Erro ao preparar geração de fatura.")
          queryAbrirClienteFeito.current = null
        }
      } finally {
        if (!cancelado) {
          router.replace("/administradora/fatura/gerar", { scroll: false })
        }
      }
    })()

    return () => {
      cancelado = true
      queryAbrirClienteFeito.current = null
    }
    // selecionarGrupo/abrirModal são estáveis na intenção do fluxo; evita reexecução em loop
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps explícitos da query e carregamento de grupos
  }, [queryGrupo, queryCliente, administradoraId, grupos, loadingGrupos, router])

  async function vincularDiaVencimentoCliente(cliente: ClienteFatura) {
    if (!administradoraId) return
    const dia = String(draftDiaVencimento[cliente.id] || "").replace(/\D/g, "").padStart(2, "0").slice(-2)
    if (dia !== "01" && dia !== "10") {
      toast.error("Selecione um dia de vencimento válido (01 ou 10).")
      return
    }
    try {
      setSalvandoDiaCliente((prev) => ({ ...prev, [cliente.id]: true }))
      const res = await fetch("/api/administradora/fatura/vincular-vencimento", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: administradoraId,
          cliente_administradora_id: cliente.cliente_administradora_id,
          dia_vencimento: dia,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || "Erro ao vincular dia de vencimento")

      setClientes((prev) => prev.map((c) => (c.id === cliente.id ? { ...c, dia_vencimento: dia } : c)))
      toast.success(`Dia de vencimento ${dia} vinculado com sucesso.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao vincular dia de vencimento")
    } finally {
      setSalvandoDiaCliente((prev) => ({ ...prev, [cliente.id]: false }))
    }
  }

  async function executarGerarBoleto(opcoes?: {
    permitirDuplicataMes?: boolean
    motivoSegundaVia?: string
  }) {
    if (!administradoraId || !clienteSelecionado || !financeiraId) {
      toast.error("Selecione a empresa financeira e preencha valor e vencimento")
      return
    }
    const valorNum = parseFloat(String(valor).replace(",", "."))
    if (isNaN(valorNum) || valorNum <= 0) {
      toast.error("Informe um valor válido para o valor base (titular + dependentes)")
      return
    }
    if (!vencimento.trim()) {
      toast.error("Informe a data de vencimento")
      return
    }
    const taxaNum = parseFloat(String(taxaAdministracao).replace(",", ".")) || 0
    if (taxaNum < 0) {
      toast.error("Taxa de administração não pode ser negativa")
      return
    }
    try {
      setGerando(true)
      const res = await fetch("/api/administradora/fatura/gerar-boleto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: administradoraId,
          financeira_id: financeiraId,
          cliente_administradora_id: clienteSelecionado.cliente_administradora_id,
          valor: aplicarProRata
            ? calcularProRataFatura(valorNum, diasAtivosStr).valorCobrado
            : valorNum,
          vencimento: vencimento.trim().slice(0, 10),
          aplicar_pro_rata: aplicarProRata,
          dias_ativos: aplicarProRata ? Number(diasAtivosStr) : undefined,
          valor_cheio: aplicarProRata ? valorNum : undefined,
          liberar_isolamento: true,
          dia_vencimento: clienteSelecionado.dia_vencimento || draftDiaVencimento[clienteSelecionado.id] || undefined,
          descricao: descricao || undefined,
          cliente_nome: clienteSelecionado.cliente_nome || undefined,
          cliente_email: clienteSelecionado.cliente_email || undefined,
          taxa_administracao: taxaNum > 0 ? taxaNum : undefined,
          ...(opcoes?.permitirDuplicataMes
            ? {
                permitir_duplicata_mes: true,
                motivo_segunda_via: opcoes.motivoSegundaVia?.trim() || undefined,
              }
            : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 409 && data?.codigo === "fatura_mes_existente" && !opcoes?.permitirDuplicataMes) {
        setSegundaViaInfo({
          error: data.error,
          fatura_existente_id: data.fatura_existente_id,
          fatura_existente_numero: data.fatura_existente_numero,
          fatura_existente_status: data.fatura_existente_status,
          fatura_existente_vencimento: data.fatura_existente_vencimento,
        })
        setMotivoSegundaVia("")
        setConfirmarSegundaVia(false)
        setSegundaViaDialogOpen(true)
        return
      }
      if (!res.ok) {
        throw new Error(data?.error || "Erro ao gerar boleto")
      }
      toast.success(
        opcoes?.permitirDuplicataMes ? "Segunda via gerada com sucesso" : "Boleto gerado com sucesso"
      )
      const linkBoleto = data.boleto_url || data.invoice_url || data.payment_link
      const clienteAdministradoraIdAtualizado =
        data.cliente_administradora_id || clienteSelecionado.cliente_administradora_id
      setUltimoBoletoUrl(linkBoleto || null)
      setUltimoInvoiceUrl(data.invoice_url || data.boleto_url || null)
      setFaturaGerada(true)
      if (data.cliente_administradora_id && data.cliente_administradora_id !== clienteSelecionado.cliente_administradora_id) {
        setClientes((prev) =>
          prev.map((c) =>
            c.id === clienteSelecionado.id
              ? { ...c, cliente_administradora_id: data.cliente_administradora_id }
              : c
          )
        )
      }
      // Incluir o boleto recém-gerado na lista sem consultar o banco (link já veio na resposta)
      if (grupoSelecionado && linkBoleto) {
        const novoBoleto = {
          id: data.fatura_id,
          cliente_administradora_id: clienteAdministradoraIdAtualizado,
          cliente_nome: clienteSelecionado.cliente_nome || "Cliente",
          numero_fatura: data.numero_fatura,
          valor_total: data.valor ?? valorNum,
          status: "PENDENTE",
          data_vencimento: data.vencimento || vencimento.trim().slice(0, 10),
          data_pagamento: null,
          data_geracao: new Date().toISOString(),
          boleto_url: linkBoleto,
          invoice_url: data.invoice_url || linkBoleto,
        }
        setBoletosGrupo((prev) => [novoBoleto, ...prev])
      } else if (grupoSelecionado && administradoraId) {
        await carregarBoletosDoGrupo(grupoSelecionado.id, { silent: true })
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao gerar boleto")
    } finally {
      setGerando(false)
    }
  }

  async function gerarBoleto() {
    await executarGerarBoleto()
  }

  async function confirmarGerarSegundaVia() {
    if (!confirmarSegundaVia) {
      toast.error("Marque a confirmação para gerar a segunda via no mesmo mês.")
      return
    }
    setSegundaViaDialogOpen(false)
    await executarGerarBoleto({
      permitirDuplicataMes: true,
      motivoSegundaVia,
    })
  }

  function irParaAbaFinanceiro() {
    if (!grupoSelecionado || !clienteSelecionado) return
    const clienteId = clienteSelecionado.cliente_administradora_id
    const url = `/administradora/grupos-beneficiarios/${grupoSelecionado.id}?aba=financeiro&cliente=${encodeURIComponent(clienteId)}`
    router.push(url)
    setModalOpen(false)
    setClienteSelecionado(null)
  }

  function irParaAbaFinanceiroCliente(c: ClienteFatura) {
    if (!grupoSelecionado) return
    const url = `/administradora/grupos-beneficiarios/${grupoSelecionado.id}?aba=financeiro&cliente=${encodeURIComponent(c.cliente_administradora_id)}`
    router.push(url)
  }

  function normalizarTexto(valor?: string | null) {
    return (valor || "").toLowerCase().trim()
  }

  /**
   * Mês (YYYY-MM) de competência do próximo faturamento, alinhado ao modal individual e à regra do
   * gerar-boleto (duplicata = já existe fatura com vencimento naquele mês; segunda via exige confirmação).
   * Antes usávamos o "mês atual" em UTC, o que não batia com vencimento em outro mês (ex.: boleto em
   * abril enquanto "hoje" ainda é março → a UI liberava e a API retornava 409).
   */
  function obterAnoMesCompetenciaParaCliente(c: ClienteFatura) {
    const dia = String(c.dia_vencimento || draftDiaVencimento[c.id] || "")
      .replace(/\D/g, "")
      .padStart(2, "0")
      .slice(-2)
    const hoje = new Date()
    if (dia === "01" || dia === "10") {
      const anoAtual = hoje.getFullYear()
      const mesAtual = hoje.getMonth()
      const diaNum = Number(dia)
      const mesRef = hoje.getDate() <= diaNum ? mesAtual : mesAtual + 1
      const data = new Date(anoAtual, mesRef, diaNum)
      const y = data.getFullYear()
      const m = String(data.getMonth() + 1).padStart(2, "0")
      return `${y}-${m}`
    }
    const y = hoje.getFullYear()
    const m = String(hoje.getMonth() + 1).padStart(2, "0")
    return `${y}-${m}`
  }

  /** Com modal de lote aberto e data preenchida, o mês do vencimento do lote é o mesmo critério do gerar-boletos-lote / gerar-boleto. */
  function mesReferenciaFaturamento(c: ClienteFatura) {
    if (modalLoteOpen && vencimentoLote.trim().length >= 10) {
      const m = obterAnoMes(vencimentoLote.trim())
      if (m) return m
    }
    return obterAnoMesCompetenciaParaCliente(c)
  }

  const mesesFaturadosPorCliente = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const b of boletosGrupo) {
      const id = String(b.cliente_administradora_id || "")
      const mes = obterAnoMes(b.data_vencimento)
      if (!id || !mes) continue
      let s = map.get(id)
      if (!s) {
        s = new Set<string>()
        map.set(id, s)
      }
      s.add(mes)
    }
    return map
  }, [boletosGrupo])

  const clienteJaFaturadoNoMesCompetencia = useCallback(
    (c: ClienteFatura) => {
      const meses = mesesFaturadosPorCliente.get(c.cliente_administradora_id)
      if (!meses || meses.size === 0) return false

      if (modalLoteOpen && vencimentoLote.trim().length >= 10) {
        const mesRef = mesReferenciaFaturamento(c)
        return Boolean(mesRef && meses.has(mesRef))
      }

      const hoje = new Date()
      const dia = String(c.dia_vencimento || draftDiaVencimento[c.id] || "")
        .replace(/\D/g, "")
        .padStart(2, "0")
        .slice(-2)

      const calcularMesRefParaDia = (diaNum: number) => {
        const mesAtual = hoje.getMonth()
        const mesRef = hoje.getDate() <= diaNum ? mesAtual : mesAtual + 1
        const data = new Date(hoje.getFullYear(), mesRef, diaNum)
        const y = data.getFullYear()
        const m = String(data.getMonth() + 1).padStart(2, "0")
        return `${y}-${m}`
      }

      const mesRefs =
        dia === "10" ? [calcularMesRefParaDia(10), calcularMesRefParaDia(11)] : [mesReferenciaFaturamento(c)]
      return mesRefs.some((m) => m && meses.has(m))
    },
    [mesesFaturadosPorCliente, modalLoteOpen, vencimentoLote, draftDiaVencimento]
  )

  const termoBuscaBoletos = normalizarTexto(buscaBoletos)

  const boletosFiltradosPorMesDiaVencimento = useMemo(() => {
    let list = boletosGrupo
    if (mesVencimentoBoletos !== "todos") {
      list = list.filter((b) => obterAnoMes(b.data_vencimento) === mesVencimentoBoletos)
    }
    if (diaVencimentoBoletos !== "todos") {
      list = list.filter((b) => {
        const diaVenc = obterDiaMesVencimento(b.data_vencimento)
        // Workaround: quando o usuário filtra "Dia 10", alguns boletos podem ter sido
        // persistidos com vencimento no dia 11. Para não esconder boletos já gerados,
        // tratamos Dia 10 como (10 ou 11).
        if (diaVencimentoBoletos === "10") return diaVenc === "10" || diaVenc === "11"
        return diaVenc === diaVencimentoBoletos
      })
    }
    return list
  }, [boletosGrupo, mesVencimentoBoletos, diaVencimentoBoletos])

  const resumoBoletosMes = useMemo(() => {
    const list = boletosFiltradosPorMesDiaVencimento
    const total = list.length
    const pagos = list.filter((b) => String(b.status || "").toLowerCase() === "paga").length
    const atrasados = list.filter((b) => String(b.status || "").toLowerCase() === "atrasada").length
    const pendentes = list.filter((b) => String(b.status || "").toLowerCase() === "pendente").length
    const parcialmentePagas = list.filter(
      (b) => String(b.status || "").toLowerCase() === "parcialmente_paga"
    ).length
    const canceladas = list.filter((b) => {
      const s = String(b.status || "").toLowerCase()
      return s === "cancelada" || s === "cancelado"
    }).length
    const naoPagos = total - pagos
    const outros = Math.max(0, naoPagos - pendentes - atrasados - canceladas - parcialmentePagas)
    return { total, pagos, naoPagos, atrasados, pendentes, canceladas, parcialmentePagas, outros }
  }, [boletosFiltradosPorMesDiaVencimento])

  const mesesOpcoesBoletos = useMemo(() => {
    const set = new Set<string>()
    const hoje = new Date()
    const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
    for (let i = 36; i >= 1; i--) {
      set.add(ym(new Date(hoje.getFullYear(), hoje.getMonth() + i, 1)))
    }
    for (let i = 0; i < 36; i++) {
      set.add(ym(new Date(hoje.getFullYear(), hoje.getMonth() - i, 1)))
    }
    for (const b of boletosGrupo) {
      const m = obterAnoMes(b.data_vencimento)
      if (m) set.add(m)
    }
    return [...set].sort((a, b) => b.localeCompare(a))
  }, [boletosGrupo])

  const labelMesVencimentoSelecionado =
    mesVencimentoBoletos === "todos"
      ? "Todos os meses (vencimento)"
      : formatarMesAnoResumo(mesVencimentoBoletos)

  const labelFiltrosBoletosResumo =
    diaVencimentoBoletos === "todos"
      ? labelMesVencimentoSelecionado
      : `${labelMesVencimentoSelecionado} · venc. dia ${diaVencimentoBoletos}`

  const boletosGrupoFiltrados = boletosFiltradosPorMesDiaVencimento.filter((b) => {
    if (!termoBuscaBoletos) return true
    const alvo = [
      b.cliente_nome,
      b.numero_fatura,
      b.status,
      b.data_vencimento,
      b.data_geracao,
    ]
      .map((v) => normalizarTexto(v))
      .join(" ")
    return alvo.includes(termoBuscaBoletos)
  })
  const totalPaginasBoletos = Math.max(1, Math.ceil(boletosGrupoFiltrados.length / itensPorPaginaBoletos))
  const boletosGrupoPaginados = boletosGrupoFiltrados.slice(
    (paginaBoletos - 1) * itensPorPaginaBoletos,
    paginaBoletos * itensPorPaginaBoletos
  )

  const termoBuscaClientes = normalizarTexto(buscaClientes)

  /** Dia 01 ou 10 considerando cadastro salvo ou rascunho no seletor (mesmo critério do filtro). */
  function diaVencimentoEfetivo(c: ClienteFatura): string {
    const dia = String(c.dia_vencimento || draftDiaVencimento[c.id] || "")
      .replace(/\D/g, "")
      .padStart(2, "0")
      .slice(-2)
    return dia === "01" || dia === "10" ? dia : ""
  }

  const clientesFiltrados = useMemo(() => {
    return [...clientes]
      .filter((c) => {
        if (filtroDiaVencimento !== "todos" && diaVencimentoEfetivo(c) !== filtroDiaVencimento) {
          return false
        }
        if (!termoBuscaClientes) return true
        const alvo = [
          c.cliente_nome,
          c.cliente_email,
          c.cliente_cpf,
          c.produto_nome,
          ...(c.dependentes_nomes || []),
        ]
          .map((v) => normalizarTexto(v))
          .join(" ")
        return alvo.includes(termoBuscaClientes)
      })
      .sort((a, b) => {
        const fa = clienteJaFaturadoNoMesCompetencia(a)
        const fb = clienteJaFaturadoNoMesCompetencia(b)
        if (fa !== fb) return fa ? 1 : -1
        const da = diaVencimentoEfetivo(a) !== "" ? 0 : 1
        const db = diaVencimentoEfetivo(b) !== "" ? 0 : 1
        if (da !== db) return da - db
        return (a.cliente_nome || "").localeCompare(b.cliente_nome || "", "pt-BR", { sensitivity: "base" })
      })
  }, [clientes, filtroDiaVencimento, termoBuscaClientes, clienteJaFaturadoNoMesCompetencia, draftDiaVencimento])

  const clientesIsoladosFiltrados = useMemo(
    () =>
      clientesFiltrados.filter(
        (c) => Boolean(c.isolado_faturamento) && !clienteJaFaturadoNoMesCompetencia(c)
      ),
    [clientesFiltrados, clienteJaFaturadoNoMesCompetencia]
  )

  const clientesFiltradosElegiveisGerar = useMemo(
    () => clientesFiltrados.filter((c) => !clienteJaFaturadoNoMesCompetencia(c) && !c.isolado_faturamento),
    [clientesFiltrados, clienteJaFaturadoNoMesCompetencia]
  )

  const clientesDaAba =
    listaClientesAba === "isolados" ? clientesIsoladosFiltrados : clientesFiltradosElegiveisGerar

  const totalPaginasClientes = Math.max(
    1,
    Math.ceil(clientesDaAba.length / itensPorPaginaClientes)
  )
  const paginaClientesClamp = Math.min(paginaClientes, totalPaginasClientes)
  const clientesPaginados = clientesDaAba.slice(
    (paginaClientesClamp - 1) * itensPorPaginaClientes,
    paginaClientesClamp * itensPorPaginaClientes
  )

  const clientesDisponiveisLoteFiltrados = clientesDaAba
  const selecionadosParaLote = clientesDisponiveisLoteFiltrados.filter(
    (c) => selecionadosLote.has(c.id) || selecionadosLote.has(c.cliente_administradora_id)
  )

  function toggleSelecaoLote(c: ClienteFatura) {
    setSelecionadosLote((prev) => {
      const next = new Set(prev)
      const key = c.id
      if (next.has(key) || next.has(c.cliente_administradora_id)) {
        next.delete(key)
        next.delete(c.cliente_administradora_id)
      } else {
        next.add(key)
      }
      return next
    })
  }
  function selecionarTodosLote() {
    const next = new Set<string>()
    for (const c of clientesDisponiveisLoteFiltrados) {
      if (c.id) next.add(c.id)
      if (c.cliente_administradora_id) next.add(c.cliente_administradora_id)
    }
    setSelecionadosLote(next)
  }

  function trocarAbaClientes(aba: "elegiveis" | "isolados") {
    setAbaDestinoPendente(aba)
    startTransitionAba(() => {
      setListaClientesAba(aba)
      setPaginaClientes(1)
      setSelecionadosLote(new Set())
    })
  }
  function desmarcarTodosLote() {
    setSelecionadosLote(new Set())
  }
  function abrirModalLote() {
    setResultadoLote(null)
    setFinanceiraLote("")
    setVencimentoLote("")
    setTaxaLote("")
    setAplicarProRataLote(false)
    setModalLoteOpen(true)
  }

  function montarClientesPayloadLote(clientesLote: ClienteFatura[]) {
    return clientesLote.map((c) => {
      const cheio = Number(c.valor_mensal ?? 0)
      const dias = c.dias_ativos_sugeridos || sugerirDiasAtivos(c.data_entrada, vencimentoLote)
      const pr = aplicarProRataLote ? calcularProRataFatura(cheio, dias) : null
      return {
        cliente_administradora_id: c.cliente_administradora_id,
        valor: pr ? pr.valorCobrado : cheio,
        valor_cheio: cheio,
        aplicar_pro_rata: Boolean(pr && pr.desconto > 0),
        dias_ativos: pr?.diasAtivos,
        cliente_nome: c.cliente_nome,
        cliente_email: c.cliente_email,
        descricao: [
          c.produto_nome && `Produto: ${c.produto_nome}`,
          `Titular: ${c.cliente_nome || "—"}`,
          c.dependentes_nomes?.length ? `${c.dependentes_nomes.length} dependente(s): ${c.dependentes_nomes.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(". "),
      }
    })
  }

  function idsAlvoDoPayloadIsolamento(payload: Record<string, unknown>): string[] {
    const fromPayload = Array.isArray(payload.cliente_ids)
      ? (payload.cliente_ids as unknown[]).map((x) => String(x || "").trim()).filter(Boolean)
      : []
    if (fromPayload.length) return fromPayload
    return previewIsolar.map((p) => String(p.cliente_administradora_id || "").trim()).filter(Boolean)
  }

  function marcarIsolamentoLocal(ids: string[], isolado: boolean) {
    if (!ids.length) return
    const set = new Set(ids)
    setClientes((prev) =>
      prev.map((c) => {
        if (!set.has(c.cliente_administradora_id) && !set.has(c.id)) return c
        return {
          ...c,
          isolado_faturamento: isolado,
          isolamento_motivo: isolado ? motivoIsolar || c.isolamento_motivo || "Isolado para revisão" : null,
        }
      })
    )
  }

  function isolamentoConfirmadoNaLista(lista: ClienteFatura[], ids: string[], isolado: boolean): boolean {
    if (!ids.length) return false
    const set = new Set(ids)
    return lista.some(
      (c) => (set.has(c.cliente_administradora_id) || set.has(c.id)) && Boolean(c.isolado_faturamento) === isolado
    )
  }

  function concluirIsolamentoOk(acao: string, afetados: number, naoEncontrados: number) {
    if (acao === "liberar") {
      toast.success(`${afetados} vida(s) liberada(s) para a geração de faturas.`)
    } else {
      toast.success(`${afetados} vida(s) isolada(s) da geração.`)
      if (naoEncontrados > 0) toast.info(`${naoEncontrados} linha(s) da planilha não encontradas no grupo.`)
    }
    setModalIsolarOpen(false)
    setLinhasLayout([])
    setArquivoLayoutNome("")
    setPassoIsolarData("filtro")
    setPreviewIsolar([])
  }

  async function enviarIsolamento(payload: Record<string, unknown>) {
    if (!administradoraId || !grupoSelecionado) return
    const acao = String(payload.acao || "isolar").toLowerCase() === "liberar" ? "liberar" : "isolar"
    const idsAlvo = idsAlvoDoPayloadIsolamento(payload)
    const isoladoEsperado = acao !== "liberar"
    setIsolando(true)
    try {
      const res = await fetch("/api/administradora/fatura/isolamento", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: administradoraId,
          grupo_id: grupoSelecionado.id,
          ...payload,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((data as { error?: string }).error || "Erro ao atualizar isolamento")
      const afetados = Number((data as { vidas_afetadas?: number }).vidas_afetadas || 0)
      const nao = Array.isArray((data as { nao_encontrados?: unknown[] }).nao_encontrados)
        ? (data as { nao_encontrados: unknown[] }).nao_encontrados.length
        : 0
      marcarIsolamentoLocal(idsAlvo, isoladoEsperado)
      concluirIsolamentoOk(acao, afetados, nao)
      void carregarClientesDoGrupo(grupoSelecionado.id, { silent: true })
    } catch (e: unknown) {
      const lista = await carregarClientesDoGrupo(grupoSelecionado.id, { silent: true })
      if (lista && isolamentoConfirmadoNaLista(lista, idsAlvo, isoladoEsperado)) {
        marcarIsolamentoLocal(idsAlvo, isoladoEsperado)
        concluirIsolamentoOk(acao, idsAlvo.length, 0)
        return
      }
      toast.error(e instanceof Error ? e.message : "Erro no isolamento")
    } finally {
      setIsolando(false)
    }
  }

  function abrirModalIsolar(modo: typeof modoIsolar) {
    setModoIsolar(modo)
    setMotivoIsolar("")
    setPassoIsolarData("filtro")
    setPreviewIsolar([])
    setCarregandoPreviewIsolar(false)
    setModalIsolarOpen(true)
  }

  function payloadIsolamentoAtual() {
    const extras = [...(criterioSemValor ? ["sem_valor"] : []), ...(criterioSemCpf ? ["sem_cpf"] : [])]
    return {
      origem: modoIsolar === "layout" ? "layout" : modoIsolar === "data" ? "data_entrada" : "manual",
      motivo: motivoIsolar,
      cliente_ids: modoIsolar === "selecionados" ? selecionadosParaLote.map((c) => c.cliente_administradora_id) : [],
      linhas_layout: modoIsolar === "layout" ? linhasLayout : [],
      criterio_data: modoIsolar === "data" ? { de: dataEntradaDe || undefined, ate: dataEntradaAte || undefined } : undefined,
      criterios_extras: extras,
    }
  }

  async function carregarPreviewIsolarData() {
    if (!administradoraId || !grupoSelecionado) return
    if (!dataEntradaDe && !dataEntradaAte && !criterioSemValor && !criterioSemCpf) {
      toast.error("Informe a data de entrada (de e/ou até) para avançar.")
      return
    }
    setCarregandoPreviewIsolar(true)
    setPreviewIsolar([])
    try {
      const res = await fetch("/api/administradora/fatura/isolamento", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: administradoraId,
          grupo_id: grupoSelecionado.id,
          acao: "preview",
          ...payloadIsolamentoAtual(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((data as { error?: string }).error || "Erro ao carregar pessoas do filtro")
      const lista = Array.isArray((data as { titulares?: unknown[] }).titulares)
        ? ((data as { titulares: typeof previewIsolar }).titulares || [])
        : []
      setPreviewIsolar(lista)
      setPassoIsolarData("preview")
      if (lista.length === 0) {
        toast.info((data as { aviso?: string }).aviso || "Nenhuma pessoa encontrada nesse período.")
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao carregar pessoas do filtro")
    } finally {
      setCarregandoPreviewIsolar(false)
    }
  }

  async function lerPlanilhaIsolamento(file: File) {
    try {
      const XLSX = await import("xlsx")
      const isCsv = /\.csv$/i.test(file.name) || file.type.includes("csv")
      let wb
      if (isCsv) {
        const text = await file.text()
        wb = XLSX.read(text, { type: "string", raw: true })
      } else {
        const buf = await file.arrayBuffer()
        wb = XLSX.read(buf, { type: "array" })
      }
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" })
      const linhas = rows
        .map((r) => {
          const keys = Object.keys(r)
          const cpfKey = keys.find((k) => /cpf/i.test(k)) || keys[1]
          const nomeKey = keys.find((k) => /nome/i.test(k)) || keys[0]
          return {
            nome: String(nomeKey ? r[nomeKey] : "").trim(),
            cpf: String(cpfKey ? r[cpfKey] : "").trim(),
          }
        })
        .filter((l) => l.cpf || l.nome)
      setLinhasLayout(linhas)
      setArquivoLayoutNome(file.name)
      if (linhas.length === 0) toast.error("Não encontrei nome/CPF na planilha.")
      else toast.success(`${linhas.length} linha(s) lida(s) da planilha.`)
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Falha ao ler o arquivo")
    }
  }

  async function gerarBoletosLote() {
    if (!administradoraId || selecionadosParaLote.length === 0) {
      toast.error("Selecione pelo menos um cliente")
      return
    }
    if (!financeiraLote) {
      toast.error("Selecione a financeira")
      return
    }
    if (!vencimentoLote.trim()) {
      toast.error("Informe a data de vencimento")
      return
    }
    const taxaNum = parseFloat(String(taxaLote).replace(",", ".")) || 0
    if (taxaNum < 0) {
      toast.error("Taxa de administração não pode ser negativa")
      return
    }
    const lista = selecionadosParaLote
    const chunks = chunkArray(lista, TAMANHO_CHUNK_LOTE_BOLETOS)

    async function executarUmChunk(
      clientesChunk: ClienteFatura[]
    ): Promise<Array<{ success: boolean; cliente_administradora_id?: string; cliente_nome?: string; boleto_url?: string; error?: string; http_status?: number }>> {
      const res = await fetch("/api/administradora/fatura/gerar-boletos-lote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          administradora_id: administradoraId,
          financeira_id: financeiraLote,
          vencimento: vencimentoLote.trim().slice(0, 10),
          taxa_administracao: taxaNum > 0 ? taxaNum : undefined,
          grupo_id: grupoSelecionado?.id,
          incluir_isolados: listaClientesAba === "isolados",
          pular_checagem_isolamento: true,
          clientes: montarClientesPayloadLote(clientesChunk),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const apiErr =
          typeof (data as { error?: string }).error === "string" && (data as { error: string }).error.trim()
            ? (data as { error: string }).error.trim()
            : ""
        if (res.status === 504) {
          throw new Error(
            "Tempo esgotado (504): este sub-lote demorou além do limite. Tente novamente ou reduza o tamanho do sub-lote."
          )
        }
        if (res.status === 502 || res.status === 503) {
          throw new Error(
            "502/503: o gateway encerrou a conexão neste sub-lote. Alguns boletos podem já ter sido gerados — confira o histórico. Continue gerando só para quem faltar."
          )
        }
        throw new Error(
          apiErr ||
            `Falha na geração em lote (HTTP ${res.status}${res.statusText ? ` — ${res.statusText}` : ""}).`
        )
      }
      return (data.results || []) as Array<{
        success: boolean
        cliente_administradora_id?: string
        cliente_nome?: string
        boleto_url?: string
        invoice_url?: string
        fatura_id?: string
        numero_fatura?: string
        valor?: number
        error?: string
        http_status?: number
      }>
    }

    function incorporarSucessosLote(
      part: Array<{
        success: boolean
        cliente_administradora_id?: string
        cliente_nome?: string
        boleto_url?: string
        invoice_url?: string
        fatura_id?: string
        numero_fatura?: string
        valor?: number
      }>
    ) {
      const venc = vencimentoLote.trim().slice(0, 10)
      const mes = obterAnoMes(venc)
      const novos: BoletoGrupo[] = part
        .filter((r) => r.success && r.cliente_administradora_id)
        .map((r) => ({
          id: String(r.fatura_id || `tmp-${r.cliente_administradora_id}`),
          cliente_administradora_id: String(r.cliente_administradora_id),
          cliente_nome: r.cliente_nome || "Cliente",
          numero_fatura: r.numero_fatura,
          valor_total: Number(r.valor ?? 0),
          status: "pendente",
          data_vencimento: venc,
          data_geracao: new Date().toISOString(),
          boleto_url: r.boleto_url,
          invoice_url: r.invoice_url || r.boleto_url,
        }))
      if (novos.length === 0) return
      setBoletosGrupo((prev) => {
        const ids = new Set(prev.map((b) => b.id))
        const clientesMes = new Set(
          prev
            .filter((b) => obterAnoMes(b.data_vencimento) === mes)
            .map((b) => b.cliente_administradora_id)
        )
        const extra = novos.filter(
          (n) => !ids.has(n.id) && !clientesMes.has(n.cliente_administradora_id)
        )
        return extra.length ? [...extra, ...prev] : prev
      })
      if (administradoraId && grupoSelecionado && mes) {
        acrescentarGeradosCheckpoint(administradoraId, grupoSelecionado.id, mes, novos as BoletoCheckpoint[])
      }
    }

    let avisoParcialExibido = false
    try {
      setGerandoLote(true)
      setResultadoLote(null)
      setProgressoLote({
        total: lista.length,
        processados: 0,
        geradosOk: 0,
        comErro: 0,
        etapa: 1,
        totalEtapas: chunks.length,
      })
      const todosResults: Array<{
        success: boolean
        cliente_administradora_id?: string
        cliente_nome?: string
        boleto_url?: string
        error?: string
        http_status?: number
      }> = []

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]
        setProgressoLote((prev) =>
          prev
            ? { ...prev, etapa: i + 1 }
            : {
                total: lista.length,
                processados: 0,
                geradosOk: 0,
                comErro: 0,
                etapa: i + 1,
                totalEtapas: chunks.length,
              }
        )
        try {
          const part = await executarUmChunk(chunk)
          todosResults.push(...part)
          incorporarSucessosLote(part)
          const ok = part.filter((r) => r.success).length
          const fail = part.length - ok
          setProgressoLote((prev) =>
            prev
              ? {
                  ...prev,
                  processados: prev.processados + part.length,
                  geradosOk: prev.geradosOk + ok,
                  comErro: prev.comErro + fail,
                }
              : null
          )
        } catch (chunkErr) {
          if (todosResults.length > 0) {
            setResultadoLote(todosResults)
            toast.warning("Lote interrompido. Os boletos já gerados saíram da lista pendente; continue só com quem falta.", {
              description: chunkErr instanceof Error ? chunkErr.message : String(chunkErr),
              duration: 12000,
            })
            avisoParcialExibido = true
          }
          throw chunkErr
        }
      }

      setResultadoLote(todosResults)
      const nOk = todosResults.filter((r) => r.success).length
      const nErr = todosResults.filter((r) => !r.success).length
      if (nErr > 0) {
        toast.warning(`${nOk} boleto(s) gerado(s); ${nErr} falha(s). Os gerados já não aparecem como pendentes.`)
      } else {
        toast.success(`${nOk} boleto(s) gerado(s).`)
      }
      setSelecionadosLote(new Set())
      if (grupoSelecionado && administradoraId) {
        const mesLote = obterAnoMes(vencimentoLote.trim())
        if (mesLote) setMesVencimentoBoletos(mesLote)
        await carregarBoletosDoGrupo(grupoSelecionado.id, { silent: true, mes: mesLote || undefined })
      }
    } catch (e: unknown) {
      if (!avisoParcialExibido) {
        toast.error(e instanceof Error ? e.message : "Erro ao gerar boletos em lote")
      }
      if (grupoSelecionado && administradoraId) {
        const mesLote = obterAnoMes(vencimentoLote.trim())
        if (mesLote) setMesVencimentoBoletos(mesLote)
        await carregarBoletosDoGrupo(grupoSelecionado.id, { silent: true, mes: mesLote || undefined })
      }
    } finally {
      setGerandoLote(false)
      setProgressoLote(null)
    }
  }

  if (!administradoraId) return null

  const financeirasAtivas = financeiras.filter((f) => f.status_integracao === "ativa")

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-white border-b border-gray-200 px-6 py-4">
        <h1 className="text-xl font-semibold text-gray-800">Gerar fatura</h1>
        <p className="text-sm text-gray-500 mt-0.5">
          Selecione um grupo de beneficiários e gere boletos para os clientes do grupo usando uma
          financeira cadastrada (como no completar cadastro do admin).
        </p>
      </div>

      <div className="px-6 py-6">
        {financeirasAtivas.length === 0 && !loadingGrupos && (
          <Alert variant="warning" className="text-sm py-3">
            <Info className="h-4 w-4" />
            <AlertDescription>
              Cadastre e ative pelo menos uma financeira (menu &quot;Financeira&quot;) para gerar boletos.
            </AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 mt-6 xl:items-start">
          <div className="xl:col-span-3 2xl:col-span-3 xl:sticky xl:top-6 xl:self-start xl:max-h-[calc(100vh-6.5rem)]">
            <Card className="rounded-md xl:flex xl:min-h-0 xl:max-h-[calc(100vh-6.5rem)] xl:flex-col">
              <CardHeader className="shrink-0">
                <CardTitle className="text-xl font-semibold tracking-tight">
                  Grupos de beneficiários
                </CardTitle>
                <p className="text-[15px] leading-relaxed text-gray-600 font-normal">
                  Selecione um grupo para carregar clientes e faturas.
                </p>
              </CardHeader>
              <CardContent className="xl:flex xl:min-h-0 xl:flex-1 xl:flex-col">
                {loadingGrupos ? (
                  <div className="space-y-2 py-2">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <div key={i} className="h-12 rounded-lg bg-gray-100 animate-pulse" />
                    ))}
                  </div>
                ) : grupos.length === 0 ? (
                  <p className="text-sm text-gray-500 py-6 text-center">
                    Nenhum grupo de beneficiários encontrado.
                  </p>
                ) : (
                  <div className="space-y-2.5 overflow-y-auto pr-1 min-h-[min(50vh,320px)] max-h-[min(72vh,640px)] xl:min-h-[12rem] xl:max-h-[calc(100vh-11.5rem)] xl:flex-1">
                    {grupos.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => selecionarGrupo(g)}
                        className={`w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-md border text-left transition-colors ${
                          grupoSelecionado?.id === g.id
                            ? "border-slate-700 bg-slate-100 hover:bg-slate-100"
                            : "border-gray-200 hover:bg-gray-50"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <span className={`block text-[15px] font-semibold leading-snug ${grupoSelecionado?.id === g.id ? "text-slate-900" : "text-gray-800"}`}>
                            {g.nome}
                          </span>
                          <span className={`block text-xs mt-1 ${grupoSelecionado?.id === g.id ? "text-slate-600" : "text-gray-500"}`}>
                            {g.total_clientes != null ? `${g.total_clientes} beneficiário(s)` : ""}
                            {grupoSelecionado?.id === g.id && statusCarregamentoGrupo !== "idle" ? (
                              <span className="ml-1 text-slate-700">
                                · {statusCarregamentoGrupo === "boletos" ? "carregando boletos…" : "carregando titulares…"}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        {grupoSelecionado?.id === g.id && statusCarregamentoGrupo !== "idle" ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-700" />
                        ) : (
                          <ChevronRight className={`h-4 w-4 shrink-0 ${grupoSelecionado?.id === g.id ? "text-slate-600" : "text-gray-400"}`} />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="xl:col-span-9 2xl:col-span-9 space-y-6">
            {!grupoSelecionado && (
              <Card className="rounded-md">
                <CardContent className="py-10">
                  <p className="text-sm text-center text-gray-500">
                    Selecione um grupo para carregar os dados de faturamento.
                  </p>
                </CardContent>
              </Card>
            )}

            {/* Boletos já gerados do grupo — carrega antes da lista de clientes */}
            {grupoSelecionado && (
              <Card className="rounded-md">
                <CardHeader className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <CardTitle className="flex items-center gap-2 text-lg">
                      <FileCheck className="h-5 w-5" />
                      Boletos Gerados
                    </CardTitle>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setBoletosMinimizado((v) => !v)}
                      className="shrink-0"
                    >
                      {boletosMinimizado ? (
                        <>
                          <Plus className="h-4 w-4 mr-1" />
                          Expandir
                        </>
                      ) : (
                        <>
                          <Minus className="h-4 w-4 mr-1" />
                          Minimizar
                        </>
                      )}
                    </Button>
                  </div>
                  <p className="text-sm font-medium text-gray-800">{grupoSelecionado.nome}</p>
                  <p className="text-sm text-gray-500 font-normal">
                    Faturas e boletos gerados na financeira para os clientes deste grupo. Ordenação: mais recente primeiro
                    pela data de geração; registros antigos sem essa data usam o vencimento para ordenar, como antes.
                  </p>
                </CardHeader>
                {!boletosMinimizado && <CardContent>
              {loadingBoletos ? (
                <PainelCarregando
                  titulo="Carregando boletos gerados"
                  detalhe={
                    mesVencimentoBoletos && mesVencimentoBoletos !== "todos"
                      ? `Buscando faturas com vencimento em ${formatarMesAnoResumo(mesVencimentoBoletos)}. Em grupos grandes isso pode levar alguns segundos.`
                      : "Buscando o histórico de faturas deste grupo."
                  }
                />
              ) : boletosGrupo.length === 0 ? (
                <p className="text-sm text-gray-500 py-6 text-center">
                  Nenhum boleto gerado ainda para este grupo neste contexto. Após gerar, o histórico aparece aqui.
                </p>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between xl:gap-6">
                    <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 xl:max-w-2xl xl:shrink-0">
                      <div className="space-y-2">
                        <Label className="text-xs font-medium text-gray-600">Mês de referência (vencimento)</Label>
                        <Select
                          value={mesVencimentoBoletos}
                          onValueChange={(v) => {
                            setMesVencimentoBoletos(v)
                            setPaginaBoletos(1)
                            if (grupoSelecionado) {
                              void carregarBoletosDoGrupo(grupoSelecionado.id, {
                                silent: true,
                                mes: v === "todos" ? undefined : v,
                              })
                            }
                          }}
                        >
                          <SelectTrigger className="h-10 w-full border-gray-200 bg-white">
                            <SelectValue placeholder="Mês" />
                          </SelectTrigger>
                          <SelectContent className="max-h-[min(60vh,320px)]">
                            <SelectItem value="todos">Todos os meses</SelectItem>
                            {mesesOpcoesBoletos.map((ym) => (
                              <SelectItem key={ym} value={ym}>
                                {formatarMesAnoResumo(ym)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs font-medium text-gray-600">Dia de vencimento</Label>
                        <Select
                          value={diaVencimentoBoletos}
                          onValueChange={(v) => {
                            setDiaVencimentoBoletos(v)
                            setPaginaBoletos(1)
                          }}
                        >
                          <SelectTrigger className="h-10 w-full border-gray-200 bg-white">
                            <SelectValue placeholder="Dia" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="todos">Todos os dias</SelectItem>
                            <SelectItem value="01">Dia 01</SelectItem>
                            <SelectItem value="10">Dia 10</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="relative w-full xl:flex-1 xl:max-w-md">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                      <Input
                        value={buscaBoletos}
                        onChange={(e) => {
                          setBuscaBoletos(e.target.value)
                          setPaginaBoletos(1)
                        }}
                        placeholder="Buscar por cliente, status, nº da fatura ou data de geração..."
                        className="pl-9 h-10"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-gray-500 leading-relaxed -mt-1 xl:-mt-2">
                    Resumo e tabela usam a <strong className="text-gray-700">data de vencimento</strong> do boleto (mês
                    e, se escolhido, dia 01 ou 10). A busca refina sobre o resultado desses filtros.
                  </p>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="rounded-md border border-gray-200 bg-white px-4 py-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-gray-500">
                        <CalendarRange className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
                        Boletos (vencimento)
                      </div>
                      <p className="mt-1.5 text-xl font-semibold tabular-nums text-gray-900">{resumoBoletosMes.total}</p>
                      <p className="mt-0.5 text-xs text-gray-500 line-clamp-2">{labelFiltrosBoletosResumo}</p>
                    </div>
                    <div className="rounded-md border border-gray-200 bg-white px-4 py-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-gray-500">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
                        Pagos
                      </div>
                      <p className="mt-1.5 text-xl font-semibold tabular-nums text-gray-900">{resumoBoletosMes.pagos}</p>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {resumoBoletosMes.total > 0
                          ? `${Math.round((resumoBoletosMes.pagos / resumoBoletosMes.total) * 100)}% do total`
                          : "—"}
                      </p>
                    </div>
                    <div className="rounded-md border border-gray-200 bg-white px-4 py-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-gray-500">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
                        Não pagos
                      </div>
                      <p className="mt-1.5 text-xl font-semibold tabular-nums text-gray-900">{resumoBoletosMes.naoPagos}</p>
                      <p className="mt-0.5 text-xs text-gray-500">Exceto status &quot;paga&quot;</p>
                    </div>
                    <div className="rounded-md border border-gray-200 bg-white px-4 py-3 sm:col-span-2 xl:col-span-1">
                      <div className="flex items-center gap-2 text-xs font-medium text-gray-500">
                        <CircleDashed className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
                        Detalhe (não pagos)
                      </div>
                      <ul className="mt-2 space-y-1 text-sm text-gray-700">
                        <li className="flex justify-between gap-2">
                          <span className="text-gray-600">Em aberto</span>
                          <span className="font-medium tabular-nums text-gray-900">{resumoBoletosMes.pendentes}</span>
                        </li>
                        <li className="flex justify-between gap-2">
                          <span className="text-gray-600">Atrasados</span>
                          <span className="font-medium tabular-nums text-gray-900">{resumoBoletosMes.atrasados}</span>
                        </li>
                        <li className="flex justify-between gap-2">
                          <span className="text-gray-600">Parcialmente pago</span>
                          <span className="font-medium tabular-nums text-gray-900">{resumoBoletosMes.parcialmentePagas}</span>
                        </li>
                        <li className="flex justify-between gap-2">
                          <span className="text-gray-600">Cancelados</span>
                          <span className="font-medium tabular-nums text-gray-900">{resumoBoletosMes.canceladas}</span>
                        </li>
                        {resumoBoletosMes.outros > 0 && (
                          <li className="flex justify-between gap-2 border-t border-gray-100 pt-1.5 mt-1">
                            <span className="text-gray-600">Outros status</span>
                            <span className="font-medium tabular-nums text-gray-900">{resumoBoletosMes.outros}</span>
                          </li>
                        )}
                      </ul>
                    </div>
                  </div>

                  {boletosGrupoFiltrados.length === 0 ? (
                    <p className="text-sm text-gray-500 py-4 text-center">Nenhum boleto encontrado para a busca informada.</p>
                  ) : (
                    <>
                      <div className="w-full overflow-x-auto rounded-md border border-gray-100">
                        <Table className="w-full min-w-[720px] table-fixed">
                          <TableHeader>
                            <TableRow className="bg-gray-100">
                              <TableHead className="font-semibold w-[26%]">Cliente</TableHead>
                              <TableHead className="font-semibold w-[18%]">Vencimento</TableHead>
                              <TableHead className="font-semibold w-[14%]">Valor</TableHead>
                              <TableHead className="font-semibold w-[18%]">Gerado em</TableHead>
                              <TableHead className="font-semibold w-[12%]">Status</TableHead>
                              <TableHead className="font-semibold w-[12%] text-right">Link</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {boletosGrupoPaginados.map((b) => (
                              <TableRow key={b.id}>
                                <TableCell className="font-medium break-words">{b.cliente_nome || "—"}</TableCell>
                                <TableCell className="text-gray-600">
                                  {b.data_vencimento
                                    ? formatarData(b.data_vencimento)
                                    : "—"}
                                  {b.data_pagamento && (
                                    <span className="block text-xs text-green-600">
                                      Pago em {formatarData(b.data_pagamento)}
                                    </span>
                                  )}
                                </TableCell>
                                <TableCell>{formatarMoeda(b.valor_total)}</TableCell>
                                <TableCell className="text-gray-600 text-sm whitespace-nowrap">
                                  {formatarDataHora(b.data_geracao)}
                                </TableCell>
                                <TableCell>
                                  <span
                                    className={`inline-flex px-2 py-0.5 text-xs font-medium rounded ${
                                      b.status === "paga"
                                        ? "bg-green-100 text-green-800"
                                        : b.status === "atrasada"
                                          ? "bg-amber-100 text-amber-800"
                                          : "bg-gray-100 text-gray-800"
                                    }`}
                                  >
                                    {b.status === "paga" ? "Pago" : b.status === "atrasada" ? "Atrasada" : "Em aberto"}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  {(b.boleto_url || b.invoice_url) ? (
                                    <a
                                      href={b.boleto_url || b.invoice_url || "#"}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline"
                                    >
                                      <ExternalLink className="h-4 w-4" />
                                      Boleto
                                    </a>
                                  ) : (
                                    <span className="text-gray-400">—</span>
                                  )}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>

                      <div className="flex items-center justify-between pt-2">
                        <p className="text-sm text-gray-500">
                          Mostrando {boletosGrupoPaginados.length} de {boletosGrupoFiltrados.length} boleto(s)
                        </p>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPaginaBoletos((p) => Math.max(1, p - 1))}
                            disabled={paginaBoletos === 1}
                          >
                            Anterior
                          </Button>
                          <span className="text-sm text-gray-600">
                            Página {paginaBoletos} de {totalPaginasBoletos}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPaginaBoletos((p) => Math.min(totalPaginasBoletos, p + 1))}
                            disabled={paginaBoletos >= totalPaginasBoletos}
                          >
                            Próxima
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
                </CardContent>}
              </Card>
            )}

            {grupoSelecionado && (
              <Card className="rounded-md">
            <CardHeader className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Banknote className="h-5 w-5" />
                    Clientes do grupo
                  </CardTitle>
                  <p className="text-sm font-medium text-gray-800 mt-1">{grupoSelecionado.nome}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setClientesMinimizado((v) => !v)}
                  className="shrink-0"
                >
                  {clientesMinimizado ? (
                    <>
                      <Plus className="h-4 w-4 mr-1" />
                      Expandir
                    </>
                  ) : (
                    <>
                      <Minus className="h-4 w-4 mr-1" />
                      Minimizar
                    </>
                  )}
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => trocarAbaClientes("elegiveis")}
                  className={cn(
                    "rounded-md px-3 py-2.5 text-sm font-medium transition-colors",
                    listaClientesAba === "elegiveis"
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  )}
                >
                  Prontos para gerar
                  <span className="ml-1 tabular-nums text-slate-500">
                    ({loadingClientes || loadingBoletos ? "…" : clientesFiltradosElegiveisGerar.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => trocarAbaClientes("isolados")}
                  className={cn(
                    "rounded-md px-3 py-2.5 text-sm font-medium transition-colors",
                    listaClientesAba === "isolados"
                      ? "bg-white text-amber-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  )}
                >
                  Isolados para revisão
                  <span className="ml-1 tabular-nums text-slate-500">
                    ({loadingClientes || loadingBoletos ? "…" : clientesIsoladosFiltrados.length})
                  </span>
                </button>
              </div>

              <p className="text-xs text-gray-500 leading-relaxed">
                {listaClientesAba === "isolados"
                  ? "Titulares separados para revisar valor ou cadastro. Não entram no lote principal até serem liberados."
                  : "Titulares ainda sem fatura neste mês. Quem já gerou boleto aparece acima, em Boletos gerados."}
              </p>

              {clientesDisponiveisLoteFiltrados.length > 0 && !loadingBoletos && !loadingClientes && (
                <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-slate-700">
                      <span className="font-semibold tabular-nums">{selecionadosParaLote.length}</span>
                      <span className="text-slate-500"> de {clientesDisponiveisLoteFiltrados.length} selecionados</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={selecionarTodosLote}>
                        <CheckSquare className="h-4 w-4 mr-1" />
                        Selecionar todos
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={desmarcarTodosLote}>
                        <Square className="h-4 w-4 mr-1" />
                        Limpar seleção
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
                    {listaClientesAba === "elegiveis" ? (
                      <>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="outline" size="sm">
                              <UserX className="h-4 w-4 mr-1" />
                              Isolar da geração
                              <ChevronDown className="h-4 w-4 ml-1" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start" className="w-56">
                            <DropdownMenuItem
                              disabled={selecionadosParaLote.length === 0}
                              onClick={() => abrirModalIsolar("selecionados")}
                            >
                              Isolar selecionados
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => abrirModalIsolar("layout")}>
                              Por planilha (nome e CPF)
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => abrirModalIsolar("data")}>
                              Por data de entrada
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <Button
                          type="button"
                          size="sm"
                          onClick={abrirModalLote}
                          disabled={selecionadosParaLote.length === 0 || financeirasAtivas.length === 0}
                          className="bg-[#0F172A] hover:bg-[#1E293B] text-white ml-auto"
                        >
                          <Banknote className="h-4 w-4 mr-1" />
                          Gerar em lote ({selecionadosParaLote.length})
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={selecionadosParaLote.length === 0 || isolando}
                          onClick={() =>
                            void enviarIsolamento({
                              acao: "liberar",
                              cliente_ids: selecionadosParaLote.map((c) => c.cliente_administradora_id),
                            })
                          }
                        >
                          {isolando ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <UserCheck className="h-4 w-4 mr-1" />}
                          Liberar selecionados
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={abrirModalLote}
                          disabled={selecionadosParaLote.length === 0 || financeirasAtivas.length === 0}
                          className="bg-amber-700 hover:bg-amber-800 text-white ml-auto"
                        >
                          <Banknote className="h-4 w-4 mr-1" />
                          Gerar isolados ({selecionadosParaLote.length})
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </CardHeader>
            {!clientesMinimizado && <CardContent className="relative">
              {loadingBoletos ? (
                <PainelCarregando
                  titulo="Separando gerados e pendentes"
                  detalhe="Aguarde os boletos do mês para não misturar quem já faturou com quem ainda pode gerar."
                />
              ) : loadingClientes ? (
                <PainelCarregando
                  titulo="Carregando titulares do grupo"
                  detalhe="Em grupos grandes a lista de clientes pode levar alguns segundos."
                />
              ) : erroCarregarClientes ? (
                <Alert variant="warning" className="py-3">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="space-y-2">
                    <p className="text-sm font-medium text-slate-900">Falha ao carregar clientes deste grupo.</p>
                    <p className="text-xs text-slate-600 break-words">{erroCarregarClientes}</p>
                    <div className="pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => grupoSelecionado && carregarClientesDoGrupo(grupoSelecionado.id)}
                      >
                        Tentar novamente
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              ) : clientes.length === 0 ? (
                <p className="text-sm text-gray-500 py-8 text-center">
                  Nenhum cliente com vínculo de fatura neste grupo. Vincule clientes ao grupo na
                  página do grupo.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-col md:flex-row gap-2 md:items-center md:justify-between">
                    <div className="relative max-w-md w-full">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                      <Input
                        value={buscaClientes}
                        onChange={(e) => {
                          setBuscaClientes(e.target.value)
                          setPaginaClientes(1)
                        }}
                        placeholder="Buscar por titular, plano, email, CPF ou dependente..."
                        className="pl-9"
                      />
                    </div>
                    <div className="w-full md:w-48">
                      <Select
                        value={filtroDiaVencimento}
                        onValueChange={(v) => {
                          setFiltroDiaVencimento(v)
                          setPaginaClientes(1)
                        }}
                      >
                        <SelectTrigger className="h-10">
                          <SelectValue placeholder="Dia vencimento" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="todos">Todos os vencimentos</SelectItem>
                          <SelectItem value="01">Dia 01</SelectItem>
                          <SelectItem value="10">Dia 10</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {clientesFiltrados.length === 0 ? (
                    <div className="py-6 text-center space-y-1">
                      <p className="text-sm text-gray-600">
                        {filtroDiaVencimento !== "todos" && termoBuscaClientes
                          ? "Nenhum titular corresponde à busca e ao dia de vencimento selecionados."
                          : filtroDiaVencimento !== "todos"
                            ? "Nenhum titular corresponde ao dia de vencimento selecionado."
                            : "Nenhum cliente encontrado para a busca informada."}
                      </p>
                      {clientes.length > 0 && filtroDiaVencimento !== "todos" && (
                        <p className="text-xs text-gray-500 max-w-md mx-auto">
                          Há {clientes.length} titular(es) no grupo; importados sem dia 01/10 gravado só aparecem em &quot;Todos os vencimentos&quot; até vincular o dia na linha.
                        </p>
                      )}
                    </div>
                  ) : clientesDaAba.length === 0 ? (
                    <div className="py-6 text-center space-y-2">
                      <p className="text-sm text-gray-700 font-medium">
                        {listaClientesAba === "isolados"
                          ? "Nenhum titular isolado com os filtros atuais."
                          : "Nenhum titular disponível para nova fatura no mês de competência atual."}
                      </p>
                      <p className="text-xs text-gray-500 max-w-lg mx-auto">
                        {listaClientesAba === "isolados"
                          ? "Isole pela planilha, pela data de entrada ou pelos selecionados para revisão sem atrasar o lote do grupo."
                          : "Todos os titulares visíveis já possuem boleto neste mês ou estão isolados para revisão."}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="w-full rounded-md border border-gray-100">
                        <Table className="w-full table-fixed">
                          <TableHeader>
                            <TableRow className="bg-gray-100">
                              <TableHead className="font-semibold w-[8%]">Lote</TableHead>
                              <TableHead className="font-semibold w-[34%]">Titular / Plano</TableHead>
                              <TableHead className="font-semibold w-[12%]">Dia</TableHead>
                              <TableHead className="font-semibold w-[18%]">Valor</TableHead>
                              <TableHead className="font-semibold w-[28%] text-right">Ação</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {clientesPaginados.map((c) => {
                              const isSelecionado = selecionadosLote.has(c.id) || selecionadosLote.has(c.cliente_administradora_id)
                              return (
                                <TableRow key={c.id}>
                                  <TableCell className="w-10">
                                    <button
                                      type="button"
                                      onClick={() => toggleSelecaoLote(c)}
                                      className="p-1 rounded hover:bg-gray-100"
                                      aria-label={isSelecionado ? "Desmarcar" : "Selecionar para lote"}
                                    >
                                      {isSelecionado ? <CheckSquare className="h-5 w-5 text-[#0F172A]" /> : <Square className="h-5 w-5 text-gray-400" />}
                                    </button>
                                  </TableCell>
                                  <TableCell className="font-medium">
                                    <span>{c.cliente_nome || "—"}</span>
                                    {c.produto_nome && (
                                      <span className="block text-xs text-gray-500 break-words">Plano: {c.produto_nome}</span>
                                    )}
                                    {c.dependentes_nomes && c.dependentes_nomes.length > 0 && (
                                      <span className="block text-xs text-gray-500 break-words">Dependentes: {c.dependentes_nomes.join(", ")}</span>
                                    )}
                                    {c.isolado_faturamento && (
                                      <span className="mt-1 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                                        Isolado{c.isolamento_motivo ? ` · ${c.isolamento_motivo}` : ""}
                                      </span>
                                    )}
                                    {c.data_entrada && (
                                      <span className="block text-xs text-gray-400">
                                        Entrada {formatarData(c.data_entrada)} · {c.dias_ativos_sugeridos ?? "—"} dia(s) sugerido(s)
                                      </span>
                                    )}
                                    {c.cliente_email && !c.produto_nome && (
                                      <span className="block text-xs text-gray-500 break-all">{c.cliente_email}</span>
                                    )}
                                  </TableCell>
                                  <TableCell>{c.dia_vencimento || "—"}</TableCell>
                                  <TableCell>{formatarMoeda(c.valor_mensal || 0)}</TableCell>
                                  <TableCell className="text-right">
                                    <div className="flex flex-col xl:flex-row justify-end items-end gap-2">
                                      {!c.dia_vencimento && (
                                        <>
                                          <Select
                                            value={draftDiaVencimento[c.id] || ""}
                                            onValueChange={(v) =>
                                              setDraftDiaVencimento((prev) => ({ ...prev, [c.id]: v }))
                                            }
                                          >
                                            <SelectTrigger className="h-8 w-24">
                                              <SelectValue placeholder="Dia" />
                                            </SelectTrigger>
                                            <SelectContent>
                                              <SelectItem value="01">Dia 01</SelectItem>
                                              <SelectItem value="10">Dia 10</SelectItem>
                                            </SelectContent>
                                          </Select>
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => vincularDiaVencimentoCliente(c)}
                                            disabled={!!salvandoDiaCliente[c.id]}
                                          >
                                            {salvandoDiaCliente[c.id] ? "Salvando..." : "Vincular"}
                                          </Button>
                                        </>
                                      )}
                                      {listaClientesAba === "isolados" ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          disabled={isolando}
                                          onClick={() =>
                                            void enviarIsolamento({
                                              acao: "liberar",
                                              cliente_ids: [c.cliente_administradora_id],
                                            })
                                          }
                                        >
                                          Liberar
                                        </Button>
                                      ) : (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          disabled={isolando}
                                          onClick={() =>
                                            void enviarIsolamento({
                                              acao: "isolar",
                                              origem: "manual",
                                              motivo: "Isolado manualmente na geração",
                                              cliente_ids: [c.cliente_administradora_id],
                                            })
                                          }
                                        >
                                          Isolar
                                        </Button>
                                      )}
                                      <Button
                                        size="sm"
                                        onClick={() => abrirModal(c)}
                                        disabled={financeirasAtivas.length === 0}
                                        className="bg-[#0F172A] hover:bg-[#1E293B] text-white"
                                      >
                                        Gerar boleto
                                      </Button>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>

                      <div className="flex items-center justify-between pt-2">
                        <p className="text-sm text-gray-500">
                          Mostrando {clientesPaginados.length} de {clientesDaAba.length} titular(es)
                        </p>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPaginaClientes((p) => Math.max(1, p - 1))}
                            disabled={paginaClientesClamp <= 1}
                          >
                            Anterior
                          </Button>
                          <span className="text-sm text-gray-600">
                            Página {paginaClientesClamp} de {totalPaginasClientes}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setPaginaClientes((p) => Math.min(totalPaginasClientes, p + 1))}
                            disabled={paginaClientesClamp >= totalPaginasClientes}
                          >
                            Próxima
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
              {(isPendingAba || isolando) && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-white/80 backdrop-blur-[1px]">
                  <Loader2 className="h-7 w-7 animate-spin text-slate-700" />
                  <p className="text-sm font-medium text-slate-800">
                    {isolando
                      ? "Atualizando isolamento…"
                      : (abaDestinoPendente || listaClientesAba) === "isolados"
                        ? "Abrindo isolados para revisão…"
                        : "Abrindo prontos para gerar…"}
                  </p>
                  <p className="text-xs text-slate-500">Montando a lista desta aba</p>
                </div>
              )}
            </CardContent>}
              </Card>
            )}
          </div>
        </div>
      </div>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="w-[95vw] max-w-[95vw] lg:max-w-4xl xl:max-w-5xl rounded-xl shadow-xl border border-gray-200 p-0 max-h-[92vh] overflow-hidden">
          <DialogHeader className="space-y-1 px-6 py-4 border-b border-gray-100 bg-gradient-to-r from-gray-50 to-white">
            <DialogTitle className="text-lg font-semibold text-gray-900">Gerar fatura</DialogTitle>
            <DialogDescription className="text-sm text-gray-500">
              Preencha a financeira, valor e vencimento. O total será valor base + taxa de administração.
            </DialogDescription>
          </DialogHeader>
          {clienteSelecionado && (
            <div className="px-6 py-5 overflow-y-auto space-y-5">
              {(() => {
                const diaVinculado = String(clienteSelecionado.dia_vencimento || draftDiaVencimento[clienteSelecionado.id] || "").replace(/\D/g, "").padStart(2, "0").slice(-2)
                const diaSelecionado = String(vencimento || "").slice(8, 10)
                if (!diaVinculado || !diaSelecionado || diaVinculado === diaSelecionado) return null
                return (
                  <Alert variant="warning" className="py-3 text-sm">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription>
                      O vencimento escolhido ({diaSelecionado}) difere do dia vinculado para este cliente ({diaVinculado}).
                    </AlertDescription>
                  </Alert>
                )
              })()}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-5 rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-3 h-fit">
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Beneficiário</p>
                  <div>
                    <Label className="text-gray-500 text-xs">Titular</Label>
                    <p className="mt-0.5 font-semibold text-gray-900">{clienteSelecionado.cliente_nome || "—"}</p>
                  </div>
                  {clienteSelecionado.produto_nome && (
                    <div>
                      <Label className="text-gray-500 text-xs">Plano</Label>
                      <p className="mt-0.5 text-gray-700">{clienteSelecionado.produto_nome}</p>
                    </div>
                  )}
                  {(clienteSelecionado.dependentes_nomes?.length ?? 0) > 0 && (
                    <div>
                      <Label className="text-gray-500 text-xs">Dependentes vinculados</Label>
                      <p className="mt-0.5 text-sm text-gray-700">
                        {clienteSelecionado.dependentes_nomes!.length} dependente(s): {clienteSelecionado.dependentes_nomes!.join(", ")}
                      </p>
                    </div>
                  )}
                  <div>
                    <Label className="text-gray-500 text-xs">Dia de vencimento vinculado</Label>
                    <p className="mt-0.5 text-sm font-medium text-gray-800">{clienteSelecionado.dia_vencimento || "Não vinculado"}</p>
                  </div>
                </div>

                <div className="lg:col-span-7 space-y-4 rounded-lg border border-gray-200 bg-white p-4">
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Dados da fatura</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Label className="text-sm">Financeira *</Label>
                      <Select value={financeiraId} onValueChange={setFinanceiraId}>
                        <SelectTrigger className="mt-1.5 h-10">
                          <SelectValue placeholder="Selecione..." />
                        </SelectTrigger>
                        <SelectContent>
                          {financeirasAtivas.map((f) => (
                            <SelectItem key={f.id} value={f.id}>
                              {f.nome}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-sm">Vencimento *</Label>
                      <Input
                        type="date"
                        value={vencimento}
                        onChange={(e) => setVencimento(e.target.value)}
                        className="mt-1.5 h-10"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Label className="text-sm">Valor base (R$) *</Label>
                      <Input
                        type="text"
                        value={valor}
                        onChange={(e) => setValor(e.target.value)}
                        placeholder="0,00"
                        className="mt-1.5 h-10"
                      />
                    </div>
                    <div>
                      <Label className="text-sm">Taxa de administração (R$)</Label>
                      <Input
                        type="text"
                        value={taxaAdministracao}
                        onChange={(e) => setTaxaAdministracao(e.target.value)}
                        placeholder="0,00"
                        className="mt-1.5 h-10"
                      />
                    </div>
                  </div>
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-3 space-y-2">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <Checkbox
                        checked={aplicarProRata}
                        onCheckedChange={(v) => setAplicarProRata(v === true)}
                        className="mt-0.5"
                      />
                      <span className="text-sm text-slate-800 leading-snug">
                        Aplicar desconto pontual (pró-rata). Valor cobrado = mensalidade ÷ 30 × dias ativos. Não altera a mensalidade cadastrada.
                      </span>
                    </label>
                    {aplicarProRata && (
                      <div className="grid grid-cols-2 gap-3 pl-6">
                        <div>
                          <Label className="text-xs">Dias ativos</Label>
                          <Input
                            type="number"
                            min={1}
                            max={30}
                            value={diasAtivosStr}
                            onChange={(e) => setDiasAtivosStr(e.target.value)}
                            className="mt-1 h-9"
                          />
                        </div>
                        {(() => {
                          const cheio = parseFloat(String(valor).replace(",", ".")) || 0
                          const pr = calcularProRataFatura(cheio, diasAtivosStr)
                          const taxa = parseFloat(String(taxaAdministracao).replace(",", ".")) || 0
                          return (
                            <div className="text-xs text-slate-600 space-y-0.5 pt-5">
                              <p>Valor cheio: {formatarMoeda(pr.valorCheio)}</p>
                              <p>Desconto: {formatarMoeda(pr.desconto)}</p>
                              <p className="font-semibold text-slate-900">Cobrado: {formatarMoeda(pr.valorCobrado + taxa)}</p>
                            </div>
                          )
                        })()}
                      </div>
                    )}
                    {(valor || taxaAdministracao) && !aplicarProRata && (
                      <p className="text-sm font-semibold text-gray-900">
                        Total da fatura: {formatarMoeda((parseFloat(String(valor).replace(",", ".")) || 0) + (parseFloat(String(taxaAdministracao).replace(",", ".")) || 0))}
                      </p>
                    )}
                  </div>
                  <div>
                    <Label className="text-sm">Descrição (opcional)</Label>
                    <Input
                      value={descricao}
                      onChange={(e) => setDescricao(e.target.value)}
                      placeholder="Produto, titular e dependentes"
                      className="mt-1.5 h-10"
                    />
                  </div>
                </div>
              </div>

              {faturaGerada && (ultimoBoletoUrl || ultimoInvoiceUrl) && (
                <Alert variant="success" className="py-3">
                  <FileCheck className="h-4 w-4" />
                  <AlertDescription className="flex flex-wrap gap-x-4 gap-y-2 [&_a]:text-slate-800 [&_button]:text-slate-800">
                    <a
                      href={ultimoBoletoUrl || ultimoInvoiceUrl || "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Visualizar boleto
                    </a>
                    {grupoSelecionado && (
                      <button
                        type="button"
                        onClick={irParaAbaFinanceiro}
                        className="inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
                      >
                        <FileText className="h-4 w-4" />
                        Ver na aba Financeiro do beneficiário
                      </button>
                    )}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
          <DialogFooter className="px-6 py-4 border-t border-gray-100 bg-white">
            <Button variant="outline" onClick={() => setModalOpen(false)} disabled={gerando}>
              Cancelar
            </Button>
            <Button
              onClick={gerarBoleto}
              disabled={gerando || !financeiraId}
              className="bg-[#0F172A] hover:bg-[#1E293B]"
            >
              {gerando ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Gerando...
                </>
              ) : (
                "Gerar boleto"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={segundaViaDialogOpen} onOpenChange={setSegundaViaDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-900">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              Segunda via no mesmo mês
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-600 pt-1">
              {segundaViaInfo?.error ||
                "Este cliente já possui boleto/fatura com vencimento neste mês."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {segundaViaInfo?.fatura_existente_numero ? (
              <p className="text-slate-700">
                Fatura existente:{" "}
                <span className="font-medium">{segundaViaInfo.fatura_existente_numero}</span>
                {segundaViaInfo.fatura_existente_vencimento
                  ? ` · venc. ${formatarData(String(segundaViaInfo.fatura_existente_vencimento).slice(0, 10))}`
                  : ""}
                {segundaViaInfo.fatura_existente_status
                  ? ` · ${segundaViaInfo.fatura_existente_status}`
                  : ""}
              </p>
            ) : null}
            <div>
              <Label htmlFor="motivo-segunda-via" className="text-sm">
                Motivo (opcional)
              </Label>
              <Input
                id="motivo-segunda-via"
                value={motivoSegundaVia}
                onChange={(e) => setMotivoSegundaVia(e.target.value)}
                placeholder="Ex.: correção de valor, segunda via solicitada pelo cliente"
                className="mt-1.5 h-10"
              />
            </div>
            <label className="flex items-start gap-2 cursor-pointer">
              <Checkbox
                checked={confirmarSegundaVia}
                onCheckedChange={(v) => setConfirmarSegundaVia(v === true)}
                className="mt-0.5"
              />
              <span className="text-slate-700 leading-snug">
                Confirmo que preciso gerar outro boleto para este cliente no mesmo mês de vencimento.
              </span>
            </label>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setSegundaViaDialogOpen(false)} disabled={gerando}>
              Cancelar
            </Button>
            <Button
              onClick={() => void confirmarGerarSegundaVia()}
              disabled={gerando || !confirmarSegundaVia}
              className="bg-amber-700 hover:bg-amber-800"
            >
              {gerando ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Gerando…
                </>
              ) : (
                "Gerar segunda via"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Gerar em lote */}
      <Dialog
        open={modalLoteOpen}
        onOpenChange={(open) => {
          if (!open && gerandoLote) return
          setModalLoteOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-xl md:max-w-2xl rounded-xl shadow-xl border border-gray-200 max-h-[90vh] overflow-y-auto">
          <DialogHeader className="space-y-1 pb-2 border-b border-gray-100">
            <DialogTitle className="text-lg font-semibold text-gray-900">Gerar faturas em lote</DialogTitle>
            <DialogDescription className="text-sm text-gray-500">
              Mesma financeira, vencimento e taxa de administração para todos. Cada cliente recebe boleto com seu valor e descrição.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-3">
            <div className="rounded-lg bg-gray-50 p-3 max-h-40 overflow-y-auto">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">
                Clientes selecionados ({selecionadosParaLote.length})
              </p>
              <ul className="text-sm text-gray-700 space-y-1">
                {selecionadosParaLote.map((c) => (
                  <li key={c.id} className="flex justify-between gap-2">
                    <span>{c.cliente_nome || "—"}</span>
                    <span className="font-medium">{formatarMoeda(c.valor_mensal || 0)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label className="text-sm">Financeira *</Label>
                <Select value={financeiraLote} onValueChange={setFinanceiraLote}>
                  <SelectTrigger className="mt-1.5 h-10">
                    <SelectValue placeholder="Selecione..." />
                  </SelectTrigger>
                  <SelectContent>
                    {financeirasAtivas.map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.nome}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-sm">Vencimento *</Label>
                <Input
                  type="date"
                  value={vencimentoLote}
                  onChange={(e) => setVencimentoLote(e.target.value)}
                  className="mt-1.5 h-10"
                />
              </div>
            </div>
            <div>
              <Label className="text-sm">Taxa de administração (R$) — mesma para todos</Label>
              <Input
                type="text"
                value={taxaLote}
                onChange={(e) => setTaxaLote(e.target.value)}
                placeholder="0,00"
                className="mt-1.5 h-10"
              />
            </div>
            <label className="flex items-start gap-2 cursor-pointer rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
              <Checkbox
                checked={aplicarProRataLote}
                onCheckedChange={(v) => setAplicarProRataLote(v === true)}
                className="mt-0.5"
              />
              <span className="text-sm text-slate-800 leading-snug">
                Aplicar pró-rata pontual em cada boleto (mensalidade ÷ 30 × dias ativos desde a entrada). Só nesta geração.
              </span>
            </label>
            {gerandoLote && progressoLote && (
              <div className="rounded-xl border border-slate-200 bg-gradient-to-br from-slate-50 to-white p-4 shadow-sm space-y-3 overflow-hidden">
                <div className="flex items-center gap-3">
                  <Loader2 className="h-10 w-10 shrink-0 text-slate-800 animate-spin" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900">Gerando boletos…</p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Etapa {progressoLote.etapa} de {progressoLote.totalEtapas}
                      {progressoLote.totalEtapas > 1
                        ? ` (até ${TAMANHO_CHUNK_LOTE_BOLETOS} por etapa)`
                        : ""}
                    </p>
                    {progressoLote.processados === 0 && (
                      <p className="text-xs text-slate-500 mt-1">Enviando ao servidor…</p>
                    )}
                  </div>
                </div>
                <Progress
                  value={
                    progressoLote.total > 0
                      ? Math.min(100, Math.round((progressoLote.processados / progressoLote.total) * 100))
                      : 0
                  }
                  className={`h-2.5 bg-slate-200 [&>div]:bg-slate-800 ${progressoLote.processados === 0 ? "animate-pulse" : ""}`}
                />
                <div className="grid grid-cols-2 gap-2 text-center sm:text-left">
                  <div className="rounded-md bg-white/80 px-2 py-1.5 border border-slate-100">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">Gerados com sucesso</p>
                    <p className="text-lg font-semibold tabular-nums text-emerald-800">
                      {progressoLote.geradosOk}
                      <span className="text-sm font-normal text-slate-500"> / {progressoLote.total}</span>
                    </p>
                  </div>
                  <div className="rounded-md bg-white/80 px-2 py-1.5 border border-slate-100">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500">Faltam na fila</p>
                    <p className="text-lg font-semibold tabular-nums text-slate-900">
                      {Math.max(0, progressoLote.total - progressoLote.processados)}
                    </p>
                  </div>
                </div>
                {progressoLote.comErro > 0 && (
                  <p className="text-xs text-amber-800 text-center sm:text-left rounded-md bg-amber-50 border border-amber-100 px-2 py-1.5">
                    Falhas até agora: {progressoLote.comErro} (detalhe ao finalizar)
                  </p>
                )}
                <p className="text-xs text-slate-500 text-center sm:text-left">
                  A barra avança após cada etapa concluída.
                </p>
              </div>
            )}
            {resultadoLote && resultadoLote.length > 0 && (
              <div className="rounded-lg border border-gray-200 p-3 max-h-56 overflow-y-auto space-y-3">
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Resultado por cliente</p>
                {resultadoLote.map((r, i) => (
                  <div
                    key={`${r.cliente_administradora_id || r.cliente_nome || "x"}-${i}`}
                    className="border-b border-gray-100 last:border-0 pb-2 last:pb-0 text-sm"
                  >
                    <div className="font-medium text-gray-900">
                      {r.cliente_nome || "Cliente sem nome"}
                      {r.cliente_administradora_id && (
                        <span className="block text-xs font-normal text-gray-500 font-mono truncate" title={r.cliente_administradora_id}>
                          ID: {r.cliente_administradora_id}
                        </span>
                      )}
                    </div>
                    {r.success ? (
                      <div className="mt-1 flex items-center gap-2">
                        {r.boleto_url ? (
                          <a
                            href={r.boleto_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 hover:underline text-sm"
                          >
                            <ExternalLink className="h-4 w-4" /> Abrir boleto
                          </a>
                        ) : (
                          <span className="text-green-700 font-medium">Gerado com sucesso</span>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 text-xs text-red-700 break-words leading-relaxed">
                        {r.error || "Erro desconhecido"}
                        {typeof r.http_status === "number" && (
                          <span className="block text-[11px] text-red-600/90 mt-0.5">Código HTTP: {r.http_status}</span>
                        )}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalLoteOpen(false)} disabled={gerandoLote}>
              {resultadoLote ? "Fechar" : "Cancelar"}
            </Button>
            {(!resultadoLote || resultadoLote.length === 0) && (
              <Button
                onClick={gerarBoletosLote}
                disabled={gerandoLote || !financeiraLote || !vencimentoLote.trim()}
                className="bg-[#0F172A] hover:bg-[#1E293B]"
              >
                {gerandoLote ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Gerando {selecionadosParaLote.length} boleto(s)...
                  </>
                ) : (
                  `Gerar ${selecionadosParaLote.length} boleto(s)`
                )}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={modalIsolarOpen}
        onOpenChange={(open) => {
          if (isolando || carregandoPreviewIsolar) return
          setModalIsolarOpen(open)
          if (!open) {
            setPassoIsolarData("filtro")
            setPreviewIsolar([])
          }
        }}
      >
        <DialogContent
          className={cn(
            "rounded-xl",
            modoIsolar === "data" && passoIsolarData === "preview" ? "sm:max-w-2xl" : "sm:max-w-lg"
          )}
        >
          <DialogHeader>
            <DialogTitle>
              {modoIsolar === "layout"
                ? "Isolar por planilha"
                : modoIsolar === "data"
                  ? passoIsolarData === "preview"
                    ? "Confirmar isolamento por data"
                    : "Isolar por data de entrada"
                  : "Isolar selecionados"}
            </DialogTitle>
            <DialogDescription>
              {modoIsolar === "data" && passoIsolarData === "preview"
                ? "Confira quem entrou no filtro. Só depois disso as pessoas saem da geração em lote."
                : "Quem for isolado sai da geração em lote até ser liberado ou ter o boleto gerado."}
            </DialogDescription>
          </DialogHeader>
          <div className="relative space-y-3">
            {(isolando || carregandoPreviewIsolar) && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg bg-white/85 backdrop-blur-[1px]">
                <Loader2 className="h-7 w-7 animate-spin text-slate-700" />
                <p className="text-sm font-semibold text-slate-800">
                  {carregandoPreviewIsolar ? "Buscando pessoas do período…" : "Isolando da geração…"}
                </p>
                <p className="text-xs text-slate-500 px-6 text-center">
                  {carregandoPreviewIsolar
                    ? "Lendo as vidas do grupo e aplicando o filtro de data de entrada."
                    : "Gravando o isolamento. Em grupos grandes isso pode levar alguns segundos."}
                </p>
              </div>
            )}
            <div>
              <Label className="text-sm">Motivo (opcional)</Label>
              <Input
                value={motivoIsolar}
                onChange={(e) => setMotivoIsolar(e.target.value)}
                placeholder="Ex.: revisar valor, aguardar matrícula"
                className="mt-1.5 h-10"
                disabled={isolando || carregandoPreviewIsolar}
              />
            </div>
            {modoIsolar === "layout" && (
              <div className="space-y-2">
                <Label className="text-sm">Arquivo com nome e CPF (CSV ou Excel)</Label>
                <Input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void lerPlanilhaIsolamento(f)
                  }}
                />
                {arquivoLayoutNome && (
                  <p className="text-xs text-slate-600">
                    {arquivoLayoutNome} · {linhasLayout.length} linha(s)
                  </p>
                )}
              </div>
            )}
            {modoIsolar === "data" && passoIsolarData === "filtro" && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-sm">Entraram a partir de</Label>
                  <Input
                    type="date"
                    value={dataEntradaDe}
                    onChange={(e) => {
                      setDataEntradaDe(e.target.value)
                      setPassoIsolarData("filtro")
                      setPreviewIsolar([])
                    }}
                    className="mt-1.5 h-10"
                  />
                </div>
                <div>
                  <Label className="text-sm">Até</Label>
                  <Input
                    type="date"
                    value={dataEntradaAte}
                    onChange={(e) => {
                      setDataEntradaAte(e.target.value)
                      setPassoIsolarData("filtro")
                      setPreviewIsolar([])
                    }}
                    className="mt-1.5 h-10"
                  />
                </div>
              </div>
            )}
            {modoIsolar === "data" && passoIsolarData === "preview" && (
              <div className="space-y-2">
                <p className="text-sm text-slate-700">
                  {previewIsolar.length === 0
                    ? "Nenhuma pessoa encontrada nesse filtro."
                    : `${previewIsolar.length} titular(es) serão isolados. Deseja continuar?`}
                </p>
                {(dataEntradaDe || dataEntradaAte) && (
                  <p className="text-xs text-slate-500">
                    Período: {dataEntradaDe ? formatarData(dataEntradaDe) : "sem início"} até{" "}
                    {dataEntradaAte ? formatarData(dataEntradaAte) : "sem fim"}
                  </p>
                )}
                {previewIsolar.length > 0 && (
                  <div className="max-h-64 overflow-auto rounded-md border border-slate-200">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Nome</TableHead>
                          <TableHead>CPF</TableHead>
                          <TableHead>Entrada</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {previewIsolar.map((p) => (
                          <TableRow key={p.vida_id || `${p.nome}-${p.cpf}`}>
                            <TableCell className="font-medium">
                              {p.nome}
                              {p.ja_isolado ? (
                                <span className="ml-2 text-[11px] font-normal text-amber-700">já isolado</span>
                              ) : null}
                            </TableCell>
                            <TableCell className="tabular-nums text-slate-600">
                              {p.cpf.length === 11
                                ? p.cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4")
                                : p.cpf || "—"}
                            </TableCell>
                            <TableCell className="text-slate-600">
                              {p.data_entrada ? formatarData(p.data_entrada) : "—"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            )}
            {modoIsolar === "selecionados" && (
              <p className="text-sm text-slate-600">{selecionadosParaLote.length} titular(es) serão isolados.</p>
            )}
            {(modoIsolar !== "data" || passoIsolarData === "filtro") && (
              <div className="flex flex-col gap-2 text-sm">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={criterioSemValor}
                    onCheckedChange={(v) => {
                      setCriterioSemValor(v === true)
                      setPassoIsolarData("filtro")
                      setPreviewIsolar([])
                    }}
                  />
                  Incluir também titulares sem valor mensal
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={criterioSemCpf}
                    onCheckedChange={(v) => {
                      setCriterioSemCpf(v === true)
                      setPassoIsolarData("filtro")
                      setPreviewIsolar([])
                    }}
                  />
                  Incluir também titulares sem CPF
                </label>
              </div>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            {modoIsolar === "data" && passoIsolarData === "preview" ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => setPassoIsolarData("filtro")}
                  disabled={isolando || carregandoPreviewIsolar}
                >
                  Voltar
                </Button>
                <Button
                  disabled={isolando || carregandoPreviewIsolar || previewIsolar.length === 0}
                  className="bg-amber-700 hover:bg-amber-800"
                  onClick={() => void enviarIsolamento({ acao: "isolar", ...payloadIsolamentoAtual() })}
                >
                  {isolando ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Isolando {previewIsolar.length}…
                    </>
                  ) : (
                    `Isolar ${previewIsolar.length} pessoa(s)`
                  )}
                </Button>
              </>
            ) : modoIsolar === "data" ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => setModalIsolarOpen(false)}
                  disabled={isolando || carregandoPreviewIsolar}
                >
                  Cancelar
                </Button>
                <Button
                  disabled={isolando || carregandoPreviewIsolar}
                  className="bg-[#0F172A] hover:bg-[#1E293B]"
                  onClick={() => void carregarPreviewIsolarData()}
                >
                  {carregandoPreviewIsolar ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Carregando…
                    </>
                  ) : (
                    "Avançar"
                  )}
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={() => setModalIsolarOpen(false)} disabled={isolando}>
                  Cancelar
                </Button>
                <Button
                  disabled={isolando}
                  className="bg-amber-700 hover:bg-amber-800"
                  onClick={() => void enviarIsolamento({ acao: "isolar", ...payloadIsolamentoAtual() })}
                >
                  {isolando ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Isolando…
                    </>
                  ) : (
                    "Isolar da geração"
                  )}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default function FaturaGerarPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500">Carregando…</div>}>
      <FaturaGerarPageContent />
    </Suspense>
  )
}
