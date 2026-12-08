// Deterministic money maths for the assistant. The AI never does the
// arithmetic or picks the rate: it only returns the country and the
// amount, and this module computes and formats the result.
//
// Threshold rule: the special rate applies when the amount sent in
// euros is strictly greater than the threshold (400 € exactly → normal
// rate). For the inverse (amount to be received → euros to send) the
// same rule is applied to the euros that result from the normal rate.

import { toNumber } from './rates'
import type { Rate } from './types'

export interface RateTerms {
  concept: string
  currency: string
  rate: number
  thresholdEur: number | null
  specialRate: number | null
  condition: string | null
}

export interface CalcResult {
  /** Euros sent. */
  eur: number
  /** Amount received in the destination currency. */
  received: number
  /** Rate that was used. */
  rateUsed: number
  special: boolean
  /** The euros exceed the configured per-transfer limit. */
  overLimit: boolean
}

/** Terms of a rates row, or null when it has no usable rate. */
export function rateTerms(
  row: Pick<Rate, 'concept' | 'currency' | 'rate' | 'threshold_eur' | 'special_rate' | 'condition'>,
): RateTerms | null {
  const rate = toNumber(row.rate)
  if (rate === null || rate <= 0) return null
  const threshold = toNumber(row.threshold_eur)
  const special = toNumber(row.special_rate)
  const hasSpecial = threshold !== null && special !== null && threshold > 0 && special > 0
  return {
    concept: row.concept.trim(),
    currency: (row.currency ?? '').trim(),
    rate,
    thresholdEur: hasSpecial ? threshold : null,
    specialRate: hasSpecial ? special : null,
    condition: row.condition?.trim() || null,
  }
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

function appliesSpecial(terms: RateTerms, eur: number): boolean {
  return terms.thresholdEur !== null && terms.specialRate !== null && eur > terms.thresholdEur
}

function overLimit(eur: number, maxTransferEur: number | null | undefined): boolean {
  return typeof maxTransferEur === 'number' && maxTransferEur > 0 && eur > maxTransferEur
}

/** Euros sent → amount received. */
export function calcReceive(
  terms: RateTerms,
  eur: number,
  maxTransferEur?: number | null,
): CalcResult | null {
  if (!Number.isFinite(eur) || eur <= 0) return null
  const special = appliesSpecial(terms, eur)
  const rateUsed = special ? (terms.specialRate as number) : terms.rate
  return {
    eur: round2(eur),
    received: round2(eur * rateUsed),
    rateUsed,
    special,
    overLimit: overLimit(eur, maxTransferEur),
  }
}

/** Amount to be received → euros to send. */
export function calcSend(
  terms: RateTerms,
  received: number,
  maxTransferEur?: number | null,
): CalcResult | null {
  if (!Number.isFinite(received) || received <= 0) return null
  const atNormal = received / terms.rate
  const special = appliesSpecial(terms, atNormal)
  const rateUsed = special ? (terms.specialRate as number) : terms.rate
  const eur = received / rateUsed
  return {
    eur: round2(eur),
    received: round2(received),
    rateUsed,
    special,
    overLimit: overLimit(eur, maxTransferEur),
  }
}

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/** Spanish money format: 1234.5 → "1.234,50". */
export function formatAmountEs(n: number): string {
  const sign = n < 0 ? '-' : ''
  const [i, d] = Math.abs(round2(n)).toFixed(2).split('.')
  return `${sign}${group(i)},${d}`
}

/**
 * Spanish rate format: whole numbers keep no decimals (1881 → "1.881"),
 * others show at least two and at most four (29.9 → "29,90",
 * 1.094 → "1,094").
 */
export function formatRateEs(n: number): string {
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (Number.isInteger(abs)) return `${sign}${group(String(abs))}`
  let fixed = abs.toFixed(4).replace(/0+$/, '')
  const [i, d = ''] = fixed.split('.')
  fixed = `${group(i)},${d.padEnd(2, '0')}`
  return `${sign}${fixed}`
}

export const DEFAULT_TRANSFER_QUOTE =
  'El cambio de hoy para {concepto} está: 1 € = {tasa} {moneda}[[; si el envío es de más de {umbral} €, 1 € = {tasa_especial} {moneda}]]. Si me dices cuánto quieres enviar, te calculo lo que recibe.'

export const DEFAULT_CURRENCY_QUOTE =
  'La tasa de compra de hoy para {concepto} es {tasa} {moneda}.'

/**
 * Fill a quote template. Placeholders: {concepto} {moneda} {tasa}
 * {umbral} {tasa_especial} {condicion}. A [[...]] section is kept only
 * when the row has a threshold and special rate. The row's condition is
 * appended when the template does not place it itself.
 */
export function renderRateQuote(template: string, terms: RateTerms): string {
  const hasSpecial = terms.thresholdEur !== null && terms.specialRate !== null
  const values: Record<string, string> = {
    concepto: terms.concept,
    moneda: terms.currency,
    tasa: formatRateEs(terms.rate),
    umbral: hasSpecial ? formatRateEs(terms.thresholdEur as number) : '',
    tasa_especial: hasSpecial ? formatRateEs(terms.specialRate as number) : '',
    condicion: terms.condition ?? '',
  }
  let out = template.replace(/\[\[([\s\S]*?)\]\]/g, (_, inner: string) => (hasSpecial ? inner : ''))
  out = out.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? values[key] : whole))
  out = out.replace(/[ \t]{2,}/g, ' ').replace(/ ([.,;:])/g, '$1').trim()
  if (terms.condition && !template.includes('{condicion}')) out = `${out} ${terms.condition}`
  return out
}
