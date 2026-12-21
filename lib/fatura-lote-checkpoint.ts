export type BoletoCheckpoint = {
  id: string
  cliente_administradora_id: string
  cliente_nome: string
  numero_fatura?: string
  valor_total: number
  status: string
  data_vencimento: string
  data_geracao?: string | null
  boleto_url?: string
  invoice_url?: string
}

export type FaturaLoteCheckpoint = {
  grupoId: string
  mes: string
  gerados: BoletoCheckpoint[]
  updatedAt: string
}

function chave(administradoraId: string, grupoId: string, mes: string) {
  return `easyben:fatura-lote:${administradoraId}:${grupoId}:${mes}`
}

export function lerCheckpointLote(
  administradoraId: string,
  grupoId: string,
  mes: string
): FaturaLoteCheckpoint | null {
  if (typeof window === "undefined") return null
  try {
    const raw = window.localStorage.getItem(chave(administradoraId, grupoId, mes))
    if (!raw) return null
    const parsed = JSON.parse(raw) as FaturaLoteCheckpoint
    if (!parsed || !Array.isArray(parsed.gerados)) return null
    return parsed
  } catch {
    return null
  }
}

export function gravarCheckpointLote(administradoraId: string, data: FaturaLoteCheckpoint) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(chave(administradoraId, data.grupoId, data.mes), JSON.stringify(data))
  } catch {
    /* quota */
  }
}

export function mesclarBoletosComCheckpoint(
  atuais: BoletoCheckpoint[],
  checkpoint: FaturaLoteCheckpoint | null
): BoletoCheckpoint[] {
  if (!checkpoint?.gerados?.length) return atuais
  const ids = new Set(atuais.map((b) => b.id).filter(Boolean))
  const clientesMes = new Set(
    atuais.map((b) => `${b.cliente_administradora_id}|${String(b.data_vencimento || "").slice(0, 7)}`)
  )
  const extra = checkpoint.gerados.filter((g) => {
    if (g.id && ids.has(g.id)) return false
    const cm = `${g.cliente_administradora_id}|${String(g.data_vencimento || "").slice(0, 7)}`
    return !clientesMes.has(cm)
  })
  return extra.length ? [...extra, ...atuais] : atuais
}

export function acrescentarGeradosCheckpoint(
  administradoraId: string,
  grupoId: string,
  mes: string,
  novos: BoletoCheckpoint[]
) {
  const atual = lerCheckpointLote(administradoraId, grupoId, mes)
  const gerados = mesclarBoletosComCheckpoint(atual?.gerados || [], {
    grupoId,
    mes,
    gerados: novos,
    updatedAt: new Date().toISOString(),
  })
  gravarCheckpointLote(administradoraId, {
    grupoId,
    mes,
    gerados,
    updatedAt: new Date().toISOString(),
  })
}
