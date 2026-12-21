/** Base comercial do mês no pró-rata pontual (não altera o cadastro). */
export const DIAS_BASE_MES_PRO_RATA = 30

export type ResultadoProRataFatura = {
  valorCheio: number
  diasAtivos: number
  valorDia: number
  valorCobrado: number
  desconto: number
}

function arred2(n: number): number {
  return Number(n.toFixed(2))
}

export function normalizarDiasAtivosProRata(dias: unknown): number {
  const n = Math.round(Number(dias))
  if (!Number.isFinite(n)) return DIAS_BASE_MES_PRO_RATA
  return Math.max(1, Math.min(DIAS_BASE_MES_PRO_RATA, n))
}

/**
 * Valor cobrado = (mensalidade / 30) * dias ativos.
 * Desconto = mensalidade − valor cobrado. Sem efeito se dias >= 30.
 */
export function calcularProRataFatura(valorCheio: number, diasAtivos: unknown): ResultadoProRataFatura {
  const cheio = Number(valorCheio)
  const valorOk = Number.isFinite(cheio) && cheio > 0 ? cheio : 0
  const dias = normalizarDiasAtivosProRata(diasAtivos)
  const valorDia = valorOk > 0 ? arred2(valorOk / DIAS_BASE_MES_PRO_RATA) : 0
  const valorCobrado = valorOk > 0 ? arred2((valorOk / DIAS_BASE_MES_PRO_RATA) * dias) : 0
  const desconto = arred2(Math.max(0, valorOk - valorCobrado))
  return { valorCheio: arred2(valorOk), diasAtivos: dias, valorDia, valorCobrado, desconto }
}

export function dataEntradaParaIsoDate(raw: unknown): string | null {
  if (raw == null) return null
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10)
  }
  const s = String(raw).trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/)
  if (br) return `${br[3]}-${br[2]}-${br[1]}`
  const d = new Date(s)
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
  return null
}

/** Dias inclusivos da entrada até a data de referência, limitados a 30. */
export function sugerirDiasAtivos(dataEntradaIso: string | null | undefined, dataReferenciaIso?: string | null): number {
  const entrada = dataEntradaParaIsoDate(dataEntradaIso)
  if (!entrada) return DIAS_BASE_MES_PRO_RATA
  const ref = dataEntradaParaIsoDate(dataReferenciaIso) || new Date().toISOString().slice(0, 10)
  const t0 = Date.parse(`${entrada}T00:00:00Z`)
  const t1 = Date.parse(`${ref}T00:00:00Z`)
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0) return DIAS_BASE_MES_PRO_RATA
  const dias = Math.floor((t1 - t0) / 86400000) + 1
  return normalizarDiasAtivosProRata(dias)
}

export function textoDescricaoProRata(p: ResultadoProRataFatura): string {
  if (p.diasAtivos >= DIAS_BASE_MES_PRO_RATA || p.desconto <= 0) return ""
  return `Pró-rata pontual: ${p.diasAtivos}/${DIAS_BASE_MES_PRO_RATA} dias ativos. Valor cheio R$ ${p.valorCheio.toFixed(2)}. Valor cobrado R$ ${p.valorCobrado.toFixed(2)}. Desconto R$ ${p.desconto.toFixed(2)}.`
}
