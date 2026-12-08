import { describe, expect, it } from 'vitest'

import {
  calcReceive,
  calcSend,
  DEFAULT_CURRENCY_QUOTE,
  DEFAULT_TRANSFER_QUOTE,
  formatAmountEs,
  formatRateEs,
  rateTerms,
  renderRateQuote,
  type RateTerms,
} from './calc'

const honduras: RateTerms = {
  concept: 'Honduras',
  currency: 'HNL',
  rate: 29.9,
  thresholdEur: 400,
  specialRate: 29.43,
  condition: null,
}

describe('rate calculation (verified cases)', () => {
  it('300 € → 8.970,00 HNL at the normal rate', () => {
    const r = calcReceive(honduras, 300)!
    expect(formatAmountEs(r.received)).toBe('8.970,00')
    expect(r.special).toBe(false)
  })

  it('500 € → 14.715,00 HNL at the special rate', () => {
    const r = calcReceive(honduras, 500)!
    expect(formatAmountEs(r.received)).toBe('14.715,00')
    expect(r).toMatchObject({ special: true, rateUsed: 29.43 })
  })

  it('exactly 400 € keeps the normal rate', () => {
    const r = calcReceive(honduras, 400)!
    expect(formatAmountEs(r.received)).toBe('11.960,00')
    expect(r.special).toBe(false)
  })

  it('10.000 HNL to receive → 334,45 €', () => {
    const r = calcSend(honduras, 10000)!
    expect(formatAmountEs(r.eur)).toBe('334,45')
    expect(r.special).toBe(false)
  })

  it('inverse above the threshold uses the special rate', () => {
    const r = calcSend(honduras, 20000)!
    expect(r.special).toBe(true)
    expect(formatAmountEs(r.eur)).toBe('679,58')
  })

  it('flags transfers over the per-transfer limit', () => {
    expect(calcReceive(honduras, 2800, 2800)!.overLimit).toBe(false)
    expect(calcReceive(honduras, 3000, 2800)!.overLimit).toBe(true)
    expect(calcSend(honduras, 100000, 2800)!.overLimit).toBe(true)
    expect(calcReceive(honduras, 3000, null)!.overLimit).toBe(false)
  })

  it('refuses non-positive amounts', () => {
    expect(calcReceive(honduras, 0)).toBeNull()
    expect(calcReceive(honduras, Number.NaN)).toBeNull()
    expect(calcSend(honduras, -5)).toBeNull()
  })

  it('without a special pair the normal rate always applies', () => {
    const plain = { ...honduras, thresholdEur: null, specialRate: null }
    expect(calcReceive(plain, 1000)!.received).toBe(29900)
  })
})

describe('rateTerms', () => {
  it('reads NUMERIC strings and drops a half-filled special pair', () => {
    expect(
      rateTerms({
        concept: ' Honduras ',
        currency: 'HNL',
        rate: '29.9000',
        threshold_eur: '400.00',
        special_rate: null,
        condition: '',
      }),
    ).toEqual({
      concept: 'Honduras',
      currency: 'HNL',
      rate: 29.9,
      thresholdEur: null,
      specialRate: null,
      condition: null,
    })
  })

  it('returns null without a usable rate', () => {
    expect(
      rateTerms({ concept: 'X', currency: null, rate: null, threshold_eur: null, special_rate: null, condition: null }),
    ).toBeNull()
  })
})

describe('Spanish number formats', () => {
  it.each([
    [1234.5, '1.234,50'],
    [8970, '8.970,00'],
    [0.5, '0,50'],
    [1234567.891, '1.234.567,89'],
  ])('amount %s → %s', (n, s) => expect(formatAmountEs(n)).toBe(s))

  it.each([
    [29.9, '29,90'],
    [29.43, '29,43'],
    [1881, '1.881'],
    [1.094, '1,094'],
    [0.91, '0,91'],
  ])('rate %s → %s', (n, s) => expect(formatRateEs(n)).toBe(s))
})

describe('renderRateQuote', () => {
  it('matches the reference wording with a special rate', () => {
    expect(renderRateQuote(DEFAULT_TRANSFER_QUOTE, honduras)).toBe(
      'El cambio de hoy para Honduras está: 1 € = 29,90 HNL; si el envío es de más de 400 €, 1 € = 29,43 HNL. Si me dices cuánto quieres enviar, te calculo lo que recibe.',
    )
  })

  it('drops the optional section without a special rate and appends the condition', () => {
    const terms = { ...honduras, thresholdEur: null, specialRate: null, condition: 'Solo en tienda.' }
    expect(renderRateQuote(DEFAULT_TRANSFER_QUOTE, terms)).toBe(
      'El cambio de hoy para Honduras está: 1 € = 29,90 HNL. Si me dices cuánto quieres enviar, te calculo lo que recibe. Solo en tienda.',
    )
  })

  it('places the condition where the template says and tidies empty currency', () => {
    const terms = { ...honduras, currency: '', condition: 'Mínimo 50.' }
    expect(renderRateQuote('Hoy {concepto}: {tasa} {moneda}. {condicion}', terms)).toBe(
      'Hoy Honduras: 29,90. Mínimo 50.',
    )
    expect(renderRateQuote(DEFAULT_CURRENCY_QUOTE, { ...terms, concept: 'Dólares', rate: 0.91, condition: null })).toBe(
      'La tasa de compra de hoy para Dólares es 0,91.',
    )
  })

  it('leaves unknown placeholders untouched', () => {
    expect(renderRateQuote('{concepto} {otro}', honduras)).toBe('Honduras {otro}')
  })
})
