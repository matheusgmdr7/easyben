"use client"

import { useEffect, useMemo, useState } from "react"
import { getAdministradoraLogada } from "@/services/auth-administradoras-service"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FileDown, FileSpreadsheet, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { formatarData, formatarMoeda } from "@/utils/formatters"
import { cn } from "@/lib/utils"

type LinhaComissao = {
  fatura_id: string
  cliente_administradora_id: string
  cliente_nome: string
  cliente_cancelado?: boolean
  corretor_id: string | null
  corretor_nome: string
  numero_fatura: string | null
  valor_fatura: number
  vencimento: string | null
  /** Status normalizado da cobrança/boleto (ex.: paga, pendente). */
  status_boleto: string
  percentual_comissao: number
  valor_comissao: number
}

const ROTULO_STATUS_BOLETO: Record<string, string> = {
  pendente: "Pendente",
  paga: "Paga",
  atrasada: "Atrasada",
  cancelada: "Cancelada",
  parcialmente_paga: "Parcialmente Paga",
}

function rotuloStatusBoleto(codigo: string): string {
  const c = String(codigo || "").trim().toLowerCase()
  return ROTULO_STATUS_BOLETO[c] || (c ? c.charAt(0).toUpperCase() + c.slice(1) : "—")
}

function classeBadgeStatusBoleto(codigo: string): string {
  switch (String(codigo || "").trim().toLowerCase()) {
    case "paga":
      return "bg-emerald-100 text-emerald-900 border-transparent"
    case "atrasada":
      return "bg-red-100 text-red-900 border-transparent"
    case "cancelada":
      return "bg-gray-100 text-gray-800 border-transparent"
    case "parcialmente_paga":
      return "bg-blue-100 text-blue-900 border-transparent"
    case "pendente":
    default:
      return "bg-amber-100 text-amber-900 border-transparent"
  }
}

type Corretor = { id: string; nome: string }
type Financeira = { id: string; nome: string }

const MESES = [
  { value: "01", label: "Janeiro" },
  { value: "02", label: "Fevereiro" },
  { value: "03", label: "Março" },
  { value: "04", label: "Abril" },
  { value: "05", label: "Maio" },
  { value: "06", label: "Junho" },
  { value: "07", label: "Julho" },
  { value: "08", label: "Agosto" },
  { value: "09", label: "Setembro" },
  { value: "10", label: "Outubro" },
  { value: "11", label: "Novembro" },
  { value: "12", label: "Dezembro" },
]

const ITENS_POR_PAGINA = 15
const CORRETOR_TODAS = "todas"

export default function RelatorioComissaoPage() {
  const [linhas, setLinhas] = useState<LinhaComissao[]>([])
  const [totalFaturas, setTotalFaturas] = useState(0)
  const [totalComissao, setTotalComissao] = useState(0)
  const [totalClientesDistintos, setTotalClientesDistintos] = useState(0)
  const [totalClientesCancelados, setTotalClientesCancelados] = useState(0)
  const [totalFaturasCancelados, setTotalFaturasCancelados] = useState(0)
  const [totalComissaoCancelados, setTotalComissaoCancelados] = useState(0)
  const [corretorNome, setCorretorNome] = useState("")
  const [paginaAtual, setPaginaAtual] = useState(1)
  const [loading, setLoading] = useState(false)
  const [administradoraId, setAdministradoraId] = useState<string | null>(null)
  const [corretores, setCorretores] = useState<Corretor[]>([])
  const [financeiras, setFinanceiras] = useState<Financeira[]>([])
  const [exportandoPDF, setExportandoPDF] = useState(false)
  const [exportandoExcel, setExportandoExcel] = useState(false)
  const [relatorioGerado, setRelatorioGerado] = useState(false)

  const [mesRef, setMesRef] = useState("")
  const [anoRef, setAnoRef] = useState("")
  const [corretorId, setCorretorId] = useState<string>(CORRETOR_TODAS)
  const [financeiraFiltro, setFinanceiraFiltro] = useState<string>("todos")
  const [percentualStr, setPercentualStr] = useState("10")
  const [ocultarCancelados, setOcultarCancelados] = useState(true)

  useEffect(() => {
    const administradora = getAdministradoraLogada()
    if (administradora?.id) {
      setAdministradoraId(administradora.id)
      void carregarFiltros(administradora.id)
    }
    const agora = new Date()
    setMesRef(String(agora.getMonth() + 1).padStart(2, "0"))
    setAnoRef(String(agora.getFullYear()))
  }, [])

  useEffect(() => {
    const tp = Math.max(1, Math.ceil(linhas.length / ITENS_POR_PAGINA))
    setPaginaAtual((p) => Math.min(Math.max(1, p), tp))
  }, [linhas])

  async function carregarFiltros(admId: string) {
    try {
      const [corretoresRes, financeirasRes] = await Promise.all([
        fetch(`/api/administradora/corretores?administradora_id=${encodeURIComponent(admId)}`),
        fetch(`/api/administradora/financeiras?administradora_id=${encodeURIComponent(admId)}`),
      ])
      if (corretoresRes.ok) {
        const data = await corretoresRes.json()
        setCorretores(Array.isArray(data) ? data : [])
      } else {
        setCorretores([])
      }
      if (financeirasRes.ok) {
        const data = await financeirasRes.json()
        setFinanceiras(Array.isArray(data) ? data : [])
      } else {
        setFinanceiras([])
      }
    } catch {
      setCorretores([])
      setFinanceiras([])
    }
  }

  async function carregarRelatorio() {
    if (!administradoraId) return
    if (!corretorId) {
      toast.error("Selecione um corretor ou \"Todas as corretoras\".")
      return
    }
    const pct = Number(String(percentualStr).replace(",", "."))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      toast.error("Informe um percentual de comissão entre 0 e 100.")
      return
    }

    try {
      setLoading(true)
      const url = new URL("/api/administradora/relatorios/comissao", window.location.origin)
      url.searchParams.set("administradora_id", administradoraId)
      url.searchParams.set("mes", mesRef)
      url.searchParams.set("ano", anoRef)
      url.searchParams.set("corretor_id", corretorId)
      url.searchParams.set("percentual", String(pct))
      url.searchParams.set("ocultar_cancelados", ocultarCancelados ? "true" : "false")
      if (financeiraFiltro && financeiraFiltro !== "todos") {
        url.searchParams.set("financeira_id", financeiraFiltro)
      }

      const res = await fetch(url.toString(), { cache: "no-store" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error || "Erro ao buscar relatório")
      }

      setLinhas(
        Array.isArray(data?.linhas)
          ? data.linhas.map((l: LinhaComissao) => ({
              ...l,
              status_boleto: typeof l.status_boleto === "string" ? l.status_boleto : "pendente",
            }))
          : []
      )
      setTotalFaturas(Number(data?.total_valor_faturas ?? 0))
      setTotalComissao(Number(data?.total_comissao ?? 0))
      setTotalClientesDistintos(Number(data?.total_clientes_distintos ?? 0))
      setTotalClientesCancelados(Number(data?.total_clientes_cancelados ?? 0))
      setTotalFaturasCancelados(Number(data?.total_faturas_cancelados ?? 0))
      setTotalComissaoCancelados(Number(data?.total_comissao_cancelados ?? 0))
      setCorretorNome(String(data?.corretor?.nome || ""))
      setPaginaAtual(1)
      setRelatorioGerado(true)
      if (!data?.linhas?.length) {
        const nCancel = Number(data?.total_clientes_cancelados ?? 0)
        if (ocultarCancelados && nCancel > 0) {
          toast.info(
            `Nenhuma fatura visível. ${nCancel} cliente(s) cancelado(s) estavam no período e foram ocultos.`
          )
        } else {
          toast.info("Nenhuma fatura paga encontrada para os filtros selecionados.")
        }
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao buscar relatório")
      setLinhas([])
      setTotalFaturas(0)
      setTotalComissao(0)
      setTotalClientesDistintos(0)
      setTotalClientesCancelados(0)
      setTotalFaturasCancelados(0)
      setTotalComissaoCancelados(0)
      setCorretorNome("")
      setRelatorioGerado(false)
    } finally {
      setLoading(false)
    }
  }

  async function exportarPDF() {
    if (linhas.length === 0) {
      toast.error("Não há dados para exportar")
      return
    }
    try {
      setExportandoPDF(true)
      const jsPDF = (await import("jspdf")).default
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" })
      const margem = 8
      const larguraUtil = doc.internal.pageSize.getWidth() - margem * 2
      const headers = ["Qtd", "Corretora", "Cliente", "Nº fatura", "Vencimento", "Status", "Valor", "%", "Comissão"]
      const colWidths = [9, 32, 48, 28, 20, 22, 24, 12, 28]
      const headerRowH = 6
      const maxY = 196
      const pct = Number(String(percentualStr).replace(",", ".")) || 0

      let y = 12
      doc.setFontSize(12)
      doc.setTextColor(15, 23, 42)
      doc.setFont(undefined, "bold")
      doc.text("Relatório de comissão", margem, y)
      y += 5
      doc.setFont(undefined, "normal")
      doc.setFontSize(8)
      doc.setTextColor(100, 116, 139)
      doc.text(`Corretor(es): ${corretorNome || "—"}`, margem, y)
      doc.text(`Referência: ${mesRef}/${anoRef}`, margem + 88, y)
      doc.text(`Percentual: ${pct}%`, margem + 148, y)
      doc.text(`${linhas.length} fatura(s) · ${totalClientesDistintos} cliente(s)`, margem + 198, y)
      y += 6

      const drawTableHeader = () => {
        let x = margem
        doc.setFillColor(30, 41, 59)
        doc.rect(margem, y, larguraUtil, headerRowH, "F")
        doc.setTextColor(255, 255, 255)
        doc.setFont(undefined, "bold")
        doc.setFontSize(6.5)
        headers.forEach((h, i) => {
          doc.text(h, x + 1.2, y + 4.1)
          x += colWidths[i]
        })
        doc.setFont(undefined, "normal")
        y += headerRowH
      }

      drawTableHeader()
      const baselinePad = 4.1
      const rowMinMm = 6

      linhas.forEach((item, index) => {
        const rowH = rowMinMm
        if (y + rowH > maxY) {
          doc.addPage("landscape", "a4")
          y = 10
          drawTableHeader()
        }
        if (index % 2 === 0) {
          doc.setFillColor(248, 250, 252)
          doc.rect(margem, y, larguraUtil, rowH, "F")
        }
        doc.setTextColor(30, 41, 59)
        doc.setFontSize(6.5)
        let x = margem
        const nomeCorCurto =
          doc.splitTextToSize(item.corretor_nome || "—", colWidths[1] - 2)[0] || "—"
        const nomeClienteCurto =
          doc.splitTextToSize(item.cliente_nome || "—", colWidths[2] - 2)[0] || "—"
        const celulas = [
          String(index + 1),
          nomeCorCurto,
          nomeClienteCurto,
          item.numero_fatura || "—",
          item.vencimento ? formatarData(item.vencimento) : "—",
          rotuloStatusBoleto(item.status_boleto),
          formatarMoeda(item.valor_fatura),
          `${item.percentual_comissao}%`,
          formatarMoeda(item.valor_comissao),
        ]
        celulas.forEach((texto, i) => {
          doc.text(String(texto), x + 1.2, y + baselinePad)
          x += colWidths[i]
        })
        y += rowH
      })

      if (y > 188) {
        doc.addPage("landscape", "a4")
        y = 12
      } else {
        y += 3
      }
      doc.setDrawColor(203, 213, 225)
      doc.line(margem, y, margem + larguraUtil, y)
      y += 5
      doc.setFont(undefined, "bold")
      doc.setFontSize(9)
      doc.text(`Total faturas: ${formatarMoeda(totalFaturas)}`, margem, y)
      doc.text(`Total comissão (${pct}%): ${formatarMoeda(totalComissao)}`, margem + 88, y)
      doc.setFont(undefined, "normal")
      doc.setFontSize(8)
      doc.setTextColor(100, 116, 139)
      doc.text(`${linhas.length} linha(s) · ${totalClientesDistintos} cliente(s)`, margem + 188, y)

      doc.save(`relatorio-comissao-${anoRef}-${mesRef}.pdf`)
      toast.success("PDF exportado com sucesso")
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao exportar PDF")
    } finally {
      setExportandoPDF(false)
    }
  }

  async function exportarExcel() {
    if (linhas.length === 0) {
      toast.error("Não há dados para exportar")
      return
    }
    try {
      setExportandoExcel(true)
      const XLSX = await import("xlsx")
      const pct = Number(String(percentualStr).replace(",", ".")) || 0
      const rows = linhas.map((item, idx) => ({
        Qtd: idx + 1,
        Corretora: item.corretor_nome || "-",
        Cliente: item.cliente_nome || "-",
        SituacaoCliente: item.cliente_cancelado ? "Cancelado" : "Ativo",
        NumeroFatura: item.numero_fatura || "-",
        Vencimento: item.vencimento ? formatarData(item.vencimento) : "-",
        StatusBoleto: rotuloStatusBoleto(item.status_boleto),
        ValorFatura: item.valor_fatura,
        PercentualComissao: item.percentual_comissao,
        ValorComissao: item.valor_comissao,
      }))
      const ws = XLSX.utils.json_to_sheet(rows)
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, "Comissao")
      const meta = XLSX.utils.json_to_sheet([
        { Campo: "Corretor (filtro)", Valor: corretorNome || "—" },
        { Campo: "Período (vencimento)", Valor: `${mesRef}/${anoRef}` },
        { Campo: "Percentual", Valor: `${pct}%` },
        { Campo: "Total faturas (linhas)", Valor: linhas.length },
        { Campo: "Total clientes distintos", Valor: totalClientesDistintos },
        { Campo: "Soma valores faturas", Valor: totalFaturas },
        { Campo: "Total comissão", Valor: totalComissao },
        { Campo: "Ocultar cancelados", Valor: ocultarCancelados ? "Sim" : "Não" },
        { Campo: "Clientes cancelados no período", Valor: totalClientesCancelados },
        { Campo: "Faturas de cancelados", Valor: totalFaturasCancelados },
        { Campo: "Comissão dos cancelados", Valor: totalComissaoCancelados },
      ])
      XLSX.utils.book_append_sheet(wb, meta, "Resumo")
      XLSX.writeFile(wb, `relatorio-comissao-${anoRef}-${mesRef}.xlsx`)
      toast.success("Excel exportado com sucesso")
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erro ao exportar Excel")
    } finally {
      setExportandoExcel(false)
    }
  }

  const totalPaginas = Math.max(1, Math.ceil(linhas.length / ITENS_POR_PAGINA))
  const paginaSegura = Math.min(paginaAtual, totalPaginas)
  const linhasPaginadas = useMemo(() => {
    const inicio = (paginaSegura - 1) * ITENS_POR_PAGINA
    return linhas.slice(inicio, inicio + ITENS_POR_PAGINA)
  }, [linhas, paginaSegura])

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-white border-b border-gray-200 px-6 py-4">
        <h1 className="text-xl font-semibold text-gray-800">Relatório de comissão</h1>
        <p className="text-sm text-gray-500 mt-0.5 max-w-3xl">
          Faturas <strong>pagas</strong> com <strong>vencimento</strong> no mês de referência. Filtre por{" "}
          <strong>financeira</strong> e <strong>corretor</strong> para validar a origem de cada cobrança. Use{" "}
          <strong>Todas as corretoras</strong> para consolidar. A comissão de cada linha é o percentual sobre o valor
          da fatura. Marque <strong>Ocultar clientes cancelados</strong> para tirar do total quem está cancelado no
          sistema (status cancelado ou sem vidas ativas).
        </p>
      </div>

      <div className="bg-white border-b border-gray-200 px-6 py-4">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3 mb-4">
          <div>
            <label className="block text-xs text-gray-600 mb-1">Mês de referência</label>
            <Select value={mesRef} onValueChange={setMesRef}>
              <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                <SelectValue placeholder="Mês" />
              </SelectTrigger>
              <SelectContent>
                {MESES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Ano</label>
            <Input
              type="number"
              value={anoRef}
              onChange={(e) => setAnoRef(e.target.value)}
              placeholder="2026"
              className="h-10 border border-gray-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Corretor</label>
            <Select value={corretorId} onValueChange={setCorretorId}>
              <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CORRETOR_TODAS}>Todas as corretoras</SelectItem>
                {corretores.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Financeira</label>
            <Select value={financeiraFiltro} onValueChange={setFinanceiraFiltro}>
              <SelectTrigger className="h-10 w-full rounded-md border border-gray-300 bg-background px-3 py-2 text-sm">
                <SelectValue placeholder="Todas as financeiras" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todas as financeiras</SelectItem>
                {financeiras.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.nome}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Comissão (%)</label>
            <Input
              type="text"
              inputMode="decimal"
              value={percentualStr}
              onChange={(e) => setPercentualStr(e.target.value)}
              placeholder="10"
              className="h-10 border border-gray-300 rounded-md"
            />
          </div>
          <div className="flex items-end gap-2">
            <Button className="h-10" onClick={() => void carregarRelatorio()} disabled={loading}>
              <Search className="h-4 w-4 mr-2" />
              {loading ? "Carregando…" : "Gerar relatório"}
            </Button>
          </div>
        </div>
        <label className="mb-4 flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none w-fit">
          <Checkbox
            checked={ocultarCancelados}
            onCheckedChange={(v) => setOcultarCancelados(v === true)}
          />
          Ocultar clientes cancelados
        </label>

        {relatorioGerado && (
          <>
            <p className="text-sm text-slate-600 mb-3">
              <span className="font-semibold text-slate-800">{linhas.length}</span> fatura
              {linhas.length !== 1 ? "s" : ""} ·{" "}
              <span className="font-semibold text-slate-800">{totalClientesDistintos}</span> cliente
              {totalClientesDistintos !== 1 ? "s" : ""} distinto{totalClientesDistintos !== 1 ? "s" : ""}
              {totalClientesCancelados > 0 && (
                <>
                  {" "}
                  ·{" "}
                  <span className="font-semibold text-amber-800">{totalClientesCancelados}</span> cliente
                  {totalClientesCancelados !== 1 ? "s" : ""} cancelado
                  {totalClientesCancelados !== 1 ? "s" : ""} ({totalFaturasCancelados} fatura
                  {totalFaturasCancelados !== 1 ? "s" : ""}
                  {ocultarCancelados ? " ocultas" : " no relatório"}
                  {totalComissaoCancelados > 0
                    ? ` · ${formatarMoeda(totalComissaoCancelados)} de comissão`
                    : ""}
                  )
                </>
              )}
            </p>
            {linhas.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 mb-4">
              <Button variant="outline" size="sm" onClick={() => void exportarPDF()} disabled={exportandoPDF}>
                <FileDown className="h-4 w-4 mr-2" />
                {exportandoPDF ? "PDF…" : "Exportar PDF"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void exportarExcel()} disabled={exportandoExcel}>
                <FileSpreadsheet className="h-4 w-4 mr-2" />
                {exportandoExcel ? "Excel…" : "Exportar Excel"}
              </Button>
            </div>
            )}
          </>
        )}

        <div className="rounded-lg border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-800 text-white">
                <tr>
                  <th className="text-center px-2 py-2 font-semibold w-10">Qtd</th>
                  <th className="text-left px-3 py-2 font-semibold">Corretora</th>
                  <th className="text-left px-3 py-2 font-semibold">Cliente</th>
                  <th className="text-left px-3 py-2 font-semibold">Nº fatura</th>
                  <th className="text-left px-3 py-2 font-semibold">Vencimento</th>
                  <th className="text-left px-3 py-2 font-semibold">Status</th>
                  <th className="text-right px-3 py-2 font-semibold">Valor</th>
                  <th className="text-right px-3 py-2 font-semibold">% comissão</th>
                  <th className="text-right px-3 py-2 font-semibold">Comissão</th>
                </tr>
              </thead>
              <tbody>
                {linhasPaginadas.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-8 text-center text-gray-500">
                      {loading ? "Carregando…" : "Nenhum dado. Ajuste os filtros e clique em Gerar relatório."}
                    </td>
                  </tr>
                ) : (
                  linhasPaginadas.map((row, i) => {
                    const numGlobal = (paginaSegura - 1) * ITENS_POR_PAGINA + i + 1
                    return (
                      <tr
                        key={row.fatura_id}
                        className={cn(i % 2 === 0 ? "bg-white" : "bg-slate-50/80", "border-t border-gray-100")}
                      >
                        <td className="px-2 py-2 text-center tabular-nums text-gray-600">{numGlobal}</td>
                        <td className="px-3 py-2 text-gray-800">{row.corretor_nome}</td>
                        <td className="px-3 py-2 text-gray-900">
                          <span className="inline-flex items-center gap-2">
                            {row.cliente_nome}
                            {row.cliente_cancelado ? (
                              <Badge
                                variant="outline"
                                className="font-medium text-[10px] leading-tight shadow-none bg-gray-100 text-gray-800 border-transparent"
                              >
                                Cancelado
                              </Badge>
                            ) : null}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-gray-700 tabular-nums">{row.numero_fatura || "—"}</td>
                        <td className="px-3 py-2 text-gray-700">
                          {row.vencimento ? formatarData(row.vencimento) : "—"}
                        </td>
                        <td className="px-3 py-2 text-gray-800 whitespace-nowrap">
                          <Badge
                            variant="outline"
                            className={cn(
                              "font-medium text-[11px] leading-tight shadow-none",
                              classeBadgeStatusBoleto(row.status_boleto)
                            )}
                          >
                            {rotuloStatusBoleto(row.status_boleto)}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatarMoeda(row.valor_fatura)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{row.percentual_comissao}%</td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {formatarMoeda(row.valor_comissao)}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
              {linhas.length > 0 && (
                <tfoot className="bg-slate-100 border-t-2 border-slate-200">
                  <tr>
                    <td colSpan={6} className="px-3 py-2 text-right font-semibold text-gray-800">
                      Totais ({linhas.length} fatura{linhas.length !== 1 ? "s" : ""} · {totalClientesDistintos} cliente
                      {totalClientesDistintos !== 1 ? "s" : ""})
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{formatarMoeda(totalFaturas)}</td>
                    <td className="px-3 py-2" />
                    <td className="px-3 py-2 text-right font-bold text-emerald-800 tabular-nums">
                      {formatarMoeda(totalComissao)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        {linhas.length > ITENS_POR_PAGINA && (
          <div className="flex items-center justify-between mt-3 text-sm text-gray-600">
            <span>
              Página {paginaSegura} de {totalPaginas}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={paginaSegura <= 1}
                onClick={() => setPaginaAtual((p) => Math.max(1, p - 1))}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={paginaSegura >= totalPaginas}
                onClick={() => setPaginaAtual((p) => Math.min(totalPaginas, p + 1))}
              >
                Próxima
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
