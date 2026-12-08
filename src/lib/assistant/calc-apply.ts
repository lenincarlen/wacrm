// Put the system's numbers into the AI's reply. The AI writes the
// markers [RECIBE] (amount received) or [ENVIA] (euros to send) and asks
// for a calculation; the figure always comes from calc.ts with today's
// rate. Without a usable rate no figure is given at all.

import type { AssistantCalcRequest } from './ai-output'
import { calcReceive, calcSend, formatAmountEs, formatRateEs, rateTerms, type CalcResult, type RateTerms } from './calc'
import { isRateUsable } from './rates'
import type { Rate } from './types'

export const RECEIVE_MARKER = '[RECIBE]'
export const SEND_MARKER = '[ENVIA]'

/** Said instead of a figure when there is no rate published today. */
export const NO_RATE_TEXT = 'La tasa de hoy te la confirma un asesor en un momento.'

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Today's usable rate (transfer first, then currency) for a concept or currency code. */
export function findRate(rates: Rate[], concept: string, today: string): Rate | null {
  const wanted = normalize(concept)
  if (!wanted) return null
  const usable = rates.filter((r) => r.kind !== 'info' && isRateUsable(r, today))
  const byKind = (kind: Rate['kind']) => usable.filter((r) => r.kind === kind)
  for (const list of [byKind('transfer'), byKind('currency')]) {
    const hit =
      list.find((r) => normalize(r.concept) === wanted) ??
      list.find((r) => r.currency && normalize(r.currency) === wanted)
    if (hit) return hit
  }
  return null
}

export type CalcApplied =
  | { ok: true; text: string; result: CalcResult | null; terms: RateTerms | null }
  | { ok: false; reason: 'no_rate' | 'marker_without_calc' }

export function applyCalculation(args: {
  reply: string
  calc: AssistantCalcRequest | null
  rates: Rate[]
  today: string
  maxTransferEur: number | null
  calcNote: string | null
}): CalcApplied {
  const { reply, calc, rates, today, maxTransferEur, calcNote } = args
  const hasMarker = reply.includes(RECEIVE_MARKER) || reply.includes(SEND_MARKER)

  if (!calc) {
    if (hasMarker) return { ok: false, reason: 'marker_without_calc' }
    return { ok: true, text: reply, result: null, terms: null }
  }

  const row = findRate(rates, calc.concept, today)
  const terms = row ? rateTerms(row) : null
  if (!terms) return { ok: false, reason: 'no_rate' }

  const result =
    calc.amountEur !== null
      ? calcReceive(terms, calc.amountEur, maxTransferEur)
      : calcSend(terms, calc.amountTarget as number, maxTransferEur)
  if (!result) return { ok: false, reason: 'no_rate' }

  const received = formatAmountEs(result.received)
  const eur = formatAmountEs(result.eur)
  const currency = terms.currency ? ` ${terms.currency}` : ''

  let text = hasMarker
    ? reply.split(RECEIVE_MARKER).join(received).split(SEND_MARKER).join(eur)
    : [
        reply,
        calc.amountEur !== null
          ? `Por ${eur} € recibiría aprox. ${received}${currency}.`
          : `Para que reciban ${received}${currency} tendrías que enviar aprox. ${eur} €.`,
      ]
        .filter(Boolean)
        .join(' ')

  if (result.overLimit && maxTransferEur) {
    text += ` Ten en cuenta que el límite por envío es de ${formatRateEs(maxTransferEur)} €.`
  }
  const note = calcNote?.trim()
  if (note && !text.includes(note)) text += ` ${note}`

  return { ok: true, text: text.replace(/\s{2,}/g, ' ').trim(), result, terms }
}
