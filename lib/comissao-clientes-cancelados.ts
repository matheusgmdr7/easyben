import { supabaseAdmin } from "@/lib/supabase-admin"

const CHUNK_IN = 100

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function statusCancelado(status: string | null | undefined): boolean {
  const s = String(status || "").trim().toLowerCase()
  return s === "cancelado" || s === "cancelada" || s === "inativo" || s === "inativa"
}

/**
 * Cliente cancelado no sistema: status cancelado em `clientes_administradoras`
 * ou, quando há vidas vinculadas, nenhuma vida permanece ativa.
 */
export async function identificarClientesCancelados(
  clienteIds: string[],
  administradoraId: string,
  tenantId?: string | null
): Promise<Set<string>> {
  const cancelados = new Set<string>()
  const ids = Array.from(new Set(clienteIds.map((id) => String(id || "").trim()).filter(Boolean)))
  if (ids.length === 0) return cancelados

  const temVida = new Set<string>()
  const temVidaAtiva = new Set<string>()

  for (const chunk of chunkArray(ids, CHUNK_IN)) {
    let qCa = supabaseAdmin
      .from("clientes_administradoras")
      .select("id, status")
      .eq("administradora_id", administradoraId)
      .in("id", chunk)
    if (tenantId) qCa = qCa.eq("tenant_id", tenantId)

    let { data, error } = await qCa
    if (error && tenantId) {
      const fb = await supabaseAdmin
        .from("clientes_administradoras")
        .select("id, status")
        .eq("administradora_id", administradoraId)
        .in("id", chunk)
      data = fb.data
      error = fb.error
    }
    if (error) throw error

    for (const row of data || []) {
      const id = String((row as { id?: string }).id || "").trim()
      if (!id) continue
      if (statusCancelado((row as { status?: string | null }).status)) {
        cancelados.add(id)
      }
    }

    let qVidas = supabaseAdmin
      .from("vidas_importadas")
      .select("cliente_administradora_id, ativo")
      .eq("administradora_id", administradoraId)
      .in("cliente_administradora_id", chunk)
    if (tenantId) qVidas = qVidas.or(`tenant_id.eq.${tenantId},tenant_id.is.null`)

    const { data: vidas, error: errVidas } = await qVidas
    if (errVidas) throw errVidas

    for (const v of vidas || []) {
      const cid = String((v as { cliente_administradora_id?: string }).cliente_administradora_id || "").trim()
      if (!cid) continue
      temVida.add(cid)
      if ((v as { ativo?: boolean | null }).ativo !== false) {
        temVidaAtiva.add(cid)
      }
    }
  }

  for (const id of ids) {
    if (cancelados.has(id)) continue
    if (temVida.has(id) && !temVidaAtiva.has(id)) {
      cancelados.add(id)
    }
  }

  return cancelados
}
