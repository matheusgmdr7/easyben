import { NextRequest, NextResponse } from "next/server"
import { supabaseAdmin } from "@/lib/supabase-admin"
import { getCurrentTenantId } from "@/lib/tenant-query-helper"
import { resolveTenantIdForAdministradora } from "@/lib/resolve-tenant-administradora"
import {
  carregarMatriculasOdontoPorClienteAdministradora,
  carregarMatriculasPorClienteAdministradora,
  resolverMatriculaOdontoVida,
  resolverMatriculaVida,
} from "@/lib/matricula-beneficiario"

/**
 * GET /api/administradora/vidas-importadas?grupo_id=xxx
 * GET /api/administradora/vidas-importadas?grupo_ids=id1,id2,id3
 * Lista vidas importadas para um grupo ou multiplos grupos.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const grupoId = searchParams.get("grupo_id")
    const grupoIdsRaw = searchParams.get("grupo_ids")
    const grupoIds = (grupoIdsRaw || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
    const administradoraId = searchParams.get("administradora_id")
    const somenteAtivos = ["1", "true", "sim"].includes(
      String(searchParams.get("somente_ativos") || "").toLowerCase()
    )
    const somenteInativos = ["1", "true", "sim"].includes(
      String(searchParams.get("somente_inativos") || "").toLowerCase()
    )
    const modoLista = ["1", "true", "sim"].includes(String(searchParams.get("lista") || "").toLowerCase())

    if (somenteAtivos && somenteInativos) {
      return NextResponse.json(
        { error: "Use somente_ativos ou somente_inativos, não ambos." },
        { status: 400 }
      )
    }

    if (!grupoId && grupoIds.length === 0 && !administradoraId) {
      return NextResponse.json({ error: "grupo_id, grupo_ids ou administradora_id é obrigatório" }, { status: 400 })
    }

    const tenantId = administradoraId
      ? await resolveTenantIdForAdministradora(administradoraId)
      : await getCurrentTenantId()

    const COLS_LISTA =
      "id, nome, cpf, nome_mae, tipo, data_nascimento, idade, parentesco, cpf_titular, produto_id, plano, acomodacao, ativo, valor_mensal, cliente_administradora_id, corretor_id, emails, telefones, dados_adicionais, grupo_id, administradora_id"
    const selectCols = modoLista ? COLS_LISTA : "*"

    // Buscar todas as vidas em lotes (Supabase/PostgREST limitam a 1000 por request).
    // A primeira página sai sozinha; as seguintes vão juntas para não somar a espera.
    const PAGE_SIZE = 1000
    const PAGINAS_EM_PARALELO = 3

    function montarConsulta() {
      let query = supabaseAdmin
        .from("vidas_importadas")
        .select(selectCols)
        .eq("tenant_id", tenantId)
        .order("tipo", { ascending: true })
        .order("nome", { ascending: true })
      if (grupoIds.length > 0) {
        query = query.in("grupo_id", grupoIds)
      } else if (grupoId) {
        query = query.eq("grupo_id", grupoId)
      }
      if (administradoraId) {
        query = query.eq("administradora_id", administradoraId)
      }
      if (somenteAtivos) {
        query = query.neq("ativo", false)
      } else if (somenteInativos) {
        query = query.eq("ativo", false)
      }
      return query
    }

    async function buscarPagina(from: number) {
      const { data, error } = await montarConsulta().range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error("Erro ao buscar vidas importadas:", error)
        throw new Error("Erro ao buscar vidas importadas")
      }
      return data || []
    }

    const allData: any[] = []
    const primeira = await buscarPagina(0)
    allData.push(...primeira)
    let from = PAGE_SIZE
    while (allData.length > 0 && allData.length % PAGE_SIZE === 0) {
      const paginas = await Promise.all(
        Array.from({ length: PAGINAS_EM_PARALELO }, (_, indice) => buscarPagina(from + indice * PAGE_SIZE))
      )
      let acabou = false
      for (const pagina of paginas) {
        allData.push(...pagina)
        if (pagina.length < PAGE_SIZE) {
          acabou = true
          break
        }
      }
      if (acabou) break
      from += PAGINAS_EM_PARALELO * PAGE_SIZE
    }

    const caIds = allData
      .map((row) => String((row as { cliente_administradora_id?: string })?.cliente_administradora_id || "").trim())
      .filter(Boolean)
    let matriculaPorCa = new Map<string, string>()
    let matriculaOdontoPorCa = new Map<string, string>()
    try {
      matriculaPorCa = await carregarMatriculasPorClienteAdministradora(supabaseAdmin, caIds)
    } catch (err) {
      console.warn("vidas-importadas: não foi possível carregar matrículas de contrato", err)
    }
    try {
      matriculaOdontoPorCa = await carregarMatriculasOdontoPorClienteAdministradora(supabaseAdmin, caIds)
    } catch (err) {
      console.warn("vidas-importadas: não foi possível carregar matrículas odonto de contrato", err)
    }

    const enriquecidas = allData.map((row) => {
      const vida = (row || {}) as Record<string, unknown>
      const matricula = resolverMatriculaVida(vida, matriculaPorCa)
      const matriculaOdonto = resolverMatriculaOdontoVida(vida, matriculaOdontoPorCa)
      return {
        ...vida,
        matricula,
        matricula_odonto: matriculaOdonto,
        numero_carteirinha: String(vida.numero_carteirinha || "").trim() || matricula || null,
        numero_carteirinha_odonto:
          String(vida.numero_carteirinha_odonto || "").trim() || matriculaOdonto || null,
      }
    })

    return NextResponse.json(enriquecidas)
  } catch (e: unknown) {
    console.error("Erro vidas-importadas:", e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erro ao buscar vidas" },
      { status: 500 }
    )
  }
}
