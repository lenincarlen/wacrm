import { describe, expect, it } from 'vitest'

import { historyFromRows } from './history'
import { buildAssistantPrompt, type PromptBusiness, type PromptTurn } from './prompt'
import type { Rate } from './types'

const business: PromptBusiness = {
  business_name: 'El Negocio',
  address: 'Calle 1',
  opening_hours: 'L-S 10-22',
  privacy_policy_url: null,
  assistant_name: 'Danny',
  tone: 'Cercano.',
  extra_rules: 'Solo compramos divisas.',
  faq: [{ q: '¿Pagos?', a: 'Tarjeta.' }, { q: ' ', a: 'RESPUESTA-SIN-PREGUNTA' }],
  catalog_url: 'https://wa.me/c/1',
  max_transfer_eur: 2800,
  promo_question: null,
  ongoing_reply: null,
  optout_keywords: ['BAJA', 'STOP'],
}

const rate = (over: Partial<Rate>): Rate => ({
  id: 'r',
  account_id: 'a',
  concept: 'Honduras',
  kind: 'transfer',
  currency: 'HNL',
  rate: 29.9,
  threshold_eur: 400,
  special_rate: 29.43,
  condition: null,
  updated_on: '2026-12-08',
  active: true,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  ...over,
})

const turn: PromptTurn = {
  today: '2026-12-08',
  mainMenuLabels: ['Envíos de dinero', 'Hablar con un asesor'],
  rates: [
    rate({}),
    rate({ id: 'old', concept: 'Perú', updated_on: '2026-12-01' }),
    rate({ id: 'info', concept: 'Límite por envío', kind: 'info', rate: null, condition: 'Hasta 2.800 €' }),
  ],
  customer: { name: 'Ana', promoConsent: 'pending' },
  serviceInProgress: 'envio_dinero',
  collectedData: { concept: 'Honduras' },
  chosenOption: null,
  awaitingAgent: false,
  knowledge: [],
}

describe('buildAssistantPrompt', () => {
  const prompt = buildAssistantPrompt(business, turn)

  it('uses the account blocks', () => {
    expect(prompt).toContain('Eres Danny, el asistente virtual de El Negocio.')
    expect(prompt).toContain('TONO\nCercano.')
    expect(prompt).toContain('Solo compramos divisas.')
    expect(prompt).toContain('P: ¿Pagos?\nR: Tarjeta.')
    expect(prompt).not.toContain('RESPUESTA-SIN-PREGUNTA')
    expect(prompt).toContain('Catálogo: https://wa.me/c/1')
    expect(prompt).toContain('- Envíos de dinero')
  })

  it("lists only today's rates, in Spanish format, plus information rows", () => {
    expect(prompt).toContain('- Honduras (Envío, HNL): tasa 29,90; más de 400 € → 29,43')
    expect(prompt).not.toContain('Perú')
    expect(prompt).toContain('- Límite por envío: Hasta 2.800 €')
    expect(prompt).toContain('2.800 €')
  })

  it('carries the conversation context and the JSON contract', () => {
    expect(prompt).toContain('Servicio en curso: envio_dinero')
    expect(prompt).toContain('Datos ya recogidos: {"concept":"Honduras"}')
    expect(prompt).toContain('Responde SOLO con un objeto JSON')
    expect(prompt).toContain('[RECIBE]')
  })

  it('works with an empty configuration', () => {
    const bare = buildAssistantPrompt(
      { ...business, business_name: null, assistant_name: null, tone: null, extra_rules: null, faq: [], catalog_url: null, max_transfer_eur: null, address: null, opening_hours: null },
      { ...turn, mainMenuLabels: [], rates: [] },
    )
    expect(bare.startsWith('Eres el asistente virtual de este negocio.')).toBe(true)
    expect(bare).toContain('(ninguna)')
    expect(bare).not.toContain('TONO')
  })
})

describe('historyFromRows', () => {
  it('keeps menus with their rows and taps, oldest first', () => {
    const history = historyFromRows([
      { sender_type: 'customer', content_type: 'interactive', content_text: '1. Honduras' },
      {
        sender_type: 'bot',
        content_type: 'interactive',
        content_text: '¿A qué país?',
        interactive_payload: { kind: 'list', sections: [{ rows: [{ title: '1. Honduras' }, { title: '2. Otro país' }] }] },
      },
      { sender_type: 'customer', content_type: 'text', content_text: ' hola ' },
      { sender_type: 'agent', content_type: 'text', content_text: '' },
    ])
    expect(history).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'assistant', content: '¿A qué país?\n1. Honduras\n2. Otro país' },
      { role: 'user', content: '1. Honduras' },
    ])
  })

  it('does not repeat rows already written in the body (Messenger / Instagram)', () => {
    const history = historyFromRows([
      {
        sender_type: 'bot',
        content_type: 'interactive',
        content_text: 'Elige:\n\n1. A\n2. B',
        interactive_payload: { kind: 'list', sections: [{ rows: [{ title: '1. A' }, { title: '2. B' }] }] },
      },
    ])
    expect(history).toEqual([{ role: 'assistant', content: 'Elige:\n\n1. A\n2. B' }])
  })

  it('asks about promotions only while the answer is pending, with the account text', () => {
    const prompt = buildAssistantPrompt(business, turn)
    expect(prompt).toContain('¿Quieres que te avisemos de promociones por este canal? (Sí o No)')
    expect(prompt).toContain('escribiendo BAJA')
    const custom = buildAssistantPrompt({ ...business, promo_question: '¿Te mando ofertas?' }, turn)
    expect(custom).toContain('"¿Te mando ofertas?"')
    const answered = buildAssistantPrompt(business, { ...turn, customer: { name: 'Ana', promoConsent: 'no' } })
    expect(answered).not.toContain('(Sí o No)')
    expect(answered).toContain('no la vuelvas a hacer')
  })

  it('tells the AI how to hand over requests and things already in progress', () => {
    const prompt = buildAssistantPrompt(business, turn)
    expect(prompt).toContain('completed_requests')
    expect(prompt).toContain('intent "tramite_en_curso"')
    expect(prompt).toContain('Perfecto, un asesor revisa tu caso')
    const custom = buildAssistantPrompt({ ...business, ongoing_reply: 'Lo miramos enseguida.' }, turn)
    expect(custom).toContain('responde "Lo miramos enseguida."')
  })
})
