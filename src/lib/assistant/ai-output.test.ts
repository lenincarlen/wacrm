import { describe, expect, it } from 'vitest'

import { amount, extractJsonObject, parseAssistantOutput } from './ai-output'

describe('extractJsonObject', () => {
  it('finds the object inside fences or prose, ignoring braces in strings', () => {
    expect(extractJsonObject('```json\n{"reply":"a {b}"}\n```')).toBe('{"reply":"a {b}"}')
    expect(extractJsonObject('Aquí va: {"a":{"b":1}} gracias')).toBe('{"a":{"b":1}}')
    expect(extractJsonObject('{"reply":"comilla \\" y }"}')).toBe('{"reply":"comilla \\" y }"}')
    expect(extractJsonObject('sin json')).toBeNull()
    expect(extractJsonObject('{"roto": ')).toBeNull()
  })
})

describe('amount', () => {
  it.each([
    [300, 300],
    [250.5, 250.5],
    ['300', 300],
    ['1.500', 1500],
    ['1.500,50', 1500.5],
    ['1,500.50', 1500.5],
    ['250,5', 250.5],
    ['300 €', 300],
    [0, null],
    [-5, null],
    ['', null],
    [null, null],
  ])('%j → %j', (input, out) => expect(amount(input)).toBe(out))
})

describe('parseAssistantOutput', () => {
  it('reads a full answer', () => {
    const out = parseAssistantOutput(
      JSON.stringify({
        reply: 'Por 300 € recibiría aprox. [RECIBE] HNL.',
        send_main_menu: false,
        calc: { concept: 'Honduras', amount_eur: 300, amount_target: null },
        intent: 'envio_dinero',
        service_in_progress: 'envio_dinero',
        data: { pais: 'Honduras' },
        handoff: false,
        customer_name: 'Ana',
        promo_consent: null,
        completed_requests: [
          { service: 'vuelos', summary: 'Madrid–Tegucigalpa', priority: 'urgent', call_phone: '+34 600 000 000', contact_preference: 'call' },
          { summary: 'sin servicio' },
        ],
      }),
    )
    expect(out).toMatchObject({
      reply: 'Por 300 € recibiría aprox. [RECIBE] HNL.',
      calc: { concept: 'Honduras', amountEur: 300, amountTarget: null },
      serviceInProgress: 'envio_dinero',
      customerName: 'Ana',
      handoff: false,
    })
    expect(out?.completedRequests).toEqual([
      {
        service: 'vuelos',
        summary: 'Madrid–Tegucigalpa',
        data: {},
        priority: 'medium',
        contactPreference: 'call',
        callPhone: '34600000000',
        callSlot: null,
      },
    ])
  })

  it('accepts the Spanish key names of the old blueprint for the calculation', () => {
    const out = parseAssistantOutput('{"reply":"x","calc":{"pais":"Honduras","importe_destino":"10.000"}}')
    expect(out?.calc).toEqual({ concept: 'Honduras', amountEur: null, amountTarget: 10000 })
  })

  it('drops a calculation without a country or an amount', () => {
    expect(parseAssistantOutput('{"reply":"x","calc":{"concept":"Honduras"}}')?.calc).toBeNull()
    expect(parseAssistantOutput('{"reply":"x","calc":{"amount_eur":300}}')?.calc).toBeNull()
  })

  it('a menu or a handoff without text is still a valid answer', () => {
    expect(parseAssistantOutput('{"reply":"","send_main_menu":true}')).toMatchObject({ sendMainMenu: true })
    expect(parseAssistantOutput('{"handoff":true}')).toMatchObject({ handoff: true, reply: '' })
  })

  it('returns null for unreadable or empty answers', () => {
    expect(parseAssistantOutput('Hola, ¿en qué te ayudo?')).toBeNull()
    expect(parseAssistantOutput('{"reply":"   "}')).toBeNull()
    expect(parseAssistantOutput('[1,2]')).toBeNull()
  })

  it('only keeps a consent answer of yes or no', () => {
    expect(parseAssistantOutput('{"reply":"ok","promo_consent":"si"}')?.promoConsent).toBeNull()
    expect(parseAssistantOutput('{"reply":"ok","promo_consent":"no"}')?.promoConsent).toBe('no')
  })
})
