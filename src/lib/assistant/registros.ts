// Pure helpers for the «Registros» screens.

import { isRateUsable, toNumber } from './rates'
import { REQUEST_STATUSES, type AssistantRequest, type Rate, type RequestStatus } from './types'

/**
 * Parse a number typed by staff in Spanish or English style:
 * "29,90", "29.90", "1.234,56", "1,234.56", "400". Null when invalid.
 */
export function parseDecimalInput(raw: string): number | null {
  const s = raw.trim().replace(/\s/g, '')
  if (!s || !/^[0-9.,]+$/.test(s)) return null
  const lastComma = s.lastIndexOf(',')
  const lastDot = s.lastIndexOf('.')
  let normalized: string
  if (lastComma >= 0 && lastDot >= 0) {
    // The later separator is the decimal one.
    normalized =
      lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  } else if (lastComma >= 0) {
    normalized = (s.match(/,/g) ?? []).length > 1 ? s.replace(/,/g, '') : s.replace(',', '.')
  } else {
    // Dots only: one dot is a decimal point, several are thousands.
    normalized = (s.match(/\./g) ?? []).length > 1 ? s.replace(/\./g, '') : s
  }
  const n = Number(normalized)
  return Number.isFinite(n) ? n : null
}

/** Spanish formatting: 29,9 → "29,90"; up to 4 decimals for rates. */
export function formatDecimal(value: number | string | null | undefined, maxFraction = 4): string {
  const n = toNumber(value)
  if (n === null) return ''
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFraction,
    useGrouping: true,
  }).format(n)
}

export type RateStatus = 'info' | 'inactive' | 'today' | 'stale'

export function rateStatus(
  rate: Pick<Rate, 'kind' | 'active' | 'updated_on' | 'rate'>,
  today: string,
): RateStatus {
  if (!rate.active) return 'inactive'
  if (rate.kind === 'info') return 'info'
  return isRateUsable(rate, today) ? 'today' : 'stale'
}

export function groupRequestsByStatus(
  requests: AssistantRequest[],
): Record<RequestStatus, AssistantRequest[]> {
  const groups = Object.fromEntries(REQUEST_STATUSES.map((s) => [s, []])) as unknown as Record<
    RequestStatus,
    AssistantRequest[]
  >
  for (const r of requests) groups[r.status]?.push(r)
  const rank = { high: 0, medium: 1, low: 2 } as const
  for (const s of REQUEST_STATUSES) {
    groups[s].sort(
      (a, b) => rank[a.priority] - rank[b.priority] || b.created_at.localeCompare(a.created_at),
    )
  }
  return groups
}
