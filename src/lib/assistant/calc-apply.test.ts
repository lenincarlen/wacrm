import { describe, expect, it } from 'vitest'

import { applyCalculation, findRate, NO_RATE_TEXT } from './calc-apply'
import type { Rate } from './types'

const TODAY = '2026-12-08'

function rate(over: Partial<Rate>): Rate {
  return {
    id: 'r',
    account_id: 'a',
    concept: 'Honduras',
    kind: 'transfer',
    currency: 'HNL',
    rate: '29.9000',
    threshold_eur: '400.00',
    special_rate: '29.4300',
    condition: null,
    updated_on: TODAY,
    active: true,
    sort_order: 0,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

const rates = [
  rate({ id: 'hn' }),
  rate({ id: 'rd', concept: 'República Dominicana', currency: 'DOP', rate: '65.1', threshold_eur: null, special_rate: null }),
  rate({ id: 'old', concept: 'Perú', currency: 'PEN', updated_on: '2026-12-07' }),
  rate({ id: 'usd', concept: 'Dólares (USD)', kind: 'currency', currency: 'USD', rate: '0.91', threshold_eur: null, special_rate: null }),
]

const base = { rates, today: TODAY, maxTransferEur: 2800, calcNote: 'El importe final, con la comisión, te lo confirmamos en tienda.' }

describe('findRate', () => {
  it('matches the concept ignoring case and accents, or the currency code', () => {
    expect(findRate(rates, 'republica dominicana', TODAY)?.id).toBe('rd')
    expect(findRate(rates, 'HNL', TODAY)?.id).toBe('hn')
    expect(findRate(rates, 'usd', TODAY)?.id).toBe('usd')
  })

  it("ignores rates that aren't today's", () => {
    expect(findRate(rates, 'Perú', TODAY)).toBeNull()
    expect(findRate(rates, 'Marte', TODAY)).toBeNull()
  })
})

describe('applyCalculation', () => {
  it('fills [RECIBE] with the system figure and adds the note', () => {
    const r = applyCalculation({
      ...base,
      reply: 'Por 500 € recibiría aprox. [RECIBE] HNL.',
      calc: { concept: 'Honduras', amountEur: 500, amountTarget: null },
    })
    expect(r).toMatchObject({
      ok: true,
      text: 'Por 500 € recibiría aprox. 14.715,00 HNL. El importe final, con la comisión, te lo confirmamos en tienda.',
    })
  })

  it('fills [ENVIA] for the inverse calculation', () => {
    const r = applyCalculation({
      ...base,
      calcNote: null,
      reply: 'Para que reciban 10.000 HNL tendrías que enviar aprox. [ENVIA] €.',
      calc: { concept: 'Honduras', amountEur: null, amountTarget: 10000 },
    })
    expect(r).toMatchObject({ ok: true, text: 'Para que reciban 10.000 HNL tendrías que enviar aprox. 334,45 €.' })
  })

  it('writes the figure itself when the AI forgot the marker', () => {
    const r = applyCalculation({
      ...base,
      calcNote: null,
      reply: '¡Claro!',
      calc: { concept: 'Honduras', amountEur: 300, amountTarget: null },
    })
    expect(r).toMatchObject({ ok: true, text: '¡Claro! Por 300,00 € recibiría aprox. 8.970,00 HNL.' })
  })

  it('warns above the per-transfer limit', () => {
    const r = applyCalculation({
      ...base,
      calcNote: null,
      reply: 'Por 3000 € recibiría aprox. [RECIBE] HNL.',
      calc: { concept: 'Honduras', amountEur: 3000, amountTarget: null },
    })
    expect(r.ok && r.text).toBe('Por 3000 € recibiría aprox. 88.290,00 HNL. Ten en cuenta que el límite por envío es de 2.800 €.')
  })

  it('never gives a figure without a rate for today', () => {
    expect(
      applyCalculation({ ...base, reply: 'Recibe [RECIBE] PEN', calc: { concept: 'Perú', amountEur: 100, amountTarget: null } }),
    ).toEqual({ ok: false, reason: 'no_rate' })
    expect(applyCalculation({ ...base, reply: 'Recibe [RECIBE]', calc: null })).toEqual({
      ok: false,
      reason: 'marker_without_calc',
    })
    expect(NO_RATE_TEXT).not.toMatch(/\d/)
  })

  it('leaves a reply without calculation untouched', () => {
    expect(applyCalculation({ ...base, reply: 'Hola', calc: null })).toEqual({ ok: true, text: 'Hola', result: null, terms: null })
  })
})
