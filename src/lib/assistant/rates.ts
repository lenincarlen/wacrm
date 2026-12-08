// Rate-of-the-day rules (migration 064). A transfer / currency rate is
// only valid on the calendar day it was updated, in the business's
// timezone; 'info' rows never expire. Nothing here guesses a rate.

import type { Rate } from './types'

/** Today's date (YYYY-MM-DD) in the given IANA timezone. */
export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  let tz = timeZone
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
  } catch {
    tz = 'UTC'
  }
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

export function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

/** Whether the assistant may quote this row today. */
export function isRateUsable(
  rate: Pick<Rate, 'kind' | 'active' | 'updated_on' | 'rate'>,
  today: string,
): boolean {
  if (!rate.active) return false
  if (rate.kind === 'info') return true
  return rate.updated_on === today && toNumber(rate.rate) !== null
}

/** Display reference for a request number, e.g. SOL-000042. */
export function formatRequestReference(number: number): string {
  return `SOL-${String(number).padStart(6, '0')}`
}
