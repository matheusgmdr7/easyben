import { NextRequest, NextResponse } from "next/server"

export const maxDuration = 120
import {
  carregarVidasGrupoParaIsolamento,
  casarLayoutComVidas,
  gravarIsolamentoNasVidas,
  tipoOrigem,
  vidaIdsPorClienteAdministradora,
  vidasPorDataEntrada,
  vidasSemValorOuCpf,
  titularesPreviewPorVidaIds,
  type LinhaLayoutIsolamento,
  type OrigemIsolamento,
} from "@/lib/isolamento-faturamento"

function tipoOrigemSafe(v: unknown): OrigemIsolamento {
  const s = String(v || "manual")
  if (s === "layout" || s === "data_entrada" || s === "sem_valor" || s === "sem_cpf" || s === "manual") {
    return s
  }
  return "manual"
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const administradoraId = String(body.administradora_id || "").trim()
    const grupoId = String(body.grupo_id || "").trim()
    const acaoRaw = String(body.acao || "isolar").toLowerCase()
    const acao = acaoRaw === "liberar" ? "liberar" : acaoRaw === "preview" ? "preview" : "isolar"
    const motivo = body.motivo != null ? String(body.motivo).trim() : ""
    const origem = tipoOrigemSafe(body.origem)

    if (!administradoraId || !grupoId) {
      return NextResponse.json({ error: "administradora_id e grupo_id são obrigatórios" }, { status: 400 })
    }

    const vidas = await carregarVidasGrupoParaIsolamento(grupoId, administradoraId)
    if (vidas.length === 0) {
      return NextResponse.json({ error: "Nenhuma vida encontrada neste grupo" }, { status: 404 })
    }

    const vidaIds = new Set<string>()

    const clienteIds = Array.isArray(body.cliente_ids)
      ? (body.cliente_ids as unknown[]).map((x) => String(x || "").trim()).filter(Boolean)
      : []
    if (clienteIds.length > 0) {
      for (const id of vidaIdsPorClienteAdministradora(vidas, clienteIds)) vidaIds.add(id)
    }

    const criterioData = body.criterio_data as { de?: string; ate?: string } | undefined
    if (criterioData && (criterioData.de || criterioData.ate)) {
      for (const id of vidasPorDataEntrada(vidas, criterioData.de, criterioData.ate)) vidaIds.add(id)
    }

    const layout = Array.isArray(body.linhas_layout)
      ? (body.linhas_layout as Array<{ nome?: string; cpf?: string }>)
          .map((l) => ({ nome: String(l.nome || "").trim(), cpf: String(l.cpf || "").trim() }))
          .filter((l) => l.cpf || l.nome)
      : ([] as LinhaLayoutIsolamento[])

    let naoEncontrados: LinhaLayoutIsolamento[] = []
    let encontradosLayout = 0
    if (layout.length > 0) {
      const r = casarLayoutComVidas(vidas, layout)
      encontradosLayout = r.encontrados
      naoEncontrados = r.naoEncontrados
      for (const id of r.vidaIds) vidaIds.add(id)
    }

    const extras = Array.isArray(body.criterios_extras)
      ? (body.criterios_extras as unknown[]).map((x) => String(x))
      : []
    if (extras.includes("sem_valor")) {
      for (const id of vidasSemValorOuCpf(vidas, "sem_valor")) vidaIds.add(id)
    }
    if (extras.includes("sem_cpf")) {
      for (const id of vidasSemValorOuCpf(vidas, "sem_cpf")) vidaIds.add(id)
    }

    const titulares = titularesPreviewPorVidaIds(vidas, vidaIds)

    if (acao === "preview") {
      return NextResponse.json({
        success: true,
        acao: "preview",
        titulares,
        vidas_afetadas: vidaIds.size,
        encontrados_layout: encontradosLayout,
        nao_encontrados: naoEncontrados,
        aviso: titulares.length === 0 ? "Nenhum titular correspondeu aos critérios." : undefined,
      })
    }

    if (vidaIds.size === 0) {
      return NextResponse.json({
        success: true,
        acao,
        vidas_afetadas: 0,
        titulares: [],
        encontrados_layout: encontradosLayout,
        nao_encontrados: naoEncontrados,
        aviso: "Nenhum titular correspondeu aos critérios.",
      })
    }

    const isolamento =
      acao === "liberar"
        ? null
        : {
            ativo: true as const,
            motivo: motivo || (origem === "layout" ? "Isolado por planilha" : origem === "data_entrada" ? "Isolado por data de entrada" : "Isolado para revisão"),
            origem,
            em: new Date().toISOString(),
          }

    const atualizados = await gravarIsolamentoNasVidas({
      vidaIds: Array.from(vidaIds),
      isolamento,
    })

    return NextResponse.json({
      success: true,
      acao,
      vidas_afetadas: atualizados,
      encontrados_layout: encontradosLayout,
      nao_encontrados: naoEncontrados,
    })
  } catch (e: unknown) {
    console.error("[isolamento-faturamento]", e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erro ao atualizar isolamento" },
      { status: 500 }
    )
  }
}
