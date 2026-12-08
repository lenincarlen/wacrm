import { describe, expect, it, vi } from 'vitest'

import { NO_RATE_TEXT } from './calc-apply'
import { buildMenuItems, menuReplyId, snapshotMenu } from './menus'
import { DEFAULT_AUDIO_REPLY, DEFAULT_MEDIA_REPLY } from './texts'
import { DEFAULT_AGENT_TEXT, FALLBACK_TEXT, OFFER_AGENT_TEXT, runTurn, type TurnState } from './turn'
import type { AssistantMenu, AssistantMenuOption, Rate } from './types'

const TODAY = '2026-12-08'

function menu(over: Partial<AssistantMenu>): AssistantMenu {
  return {
    id: 'm',
    account_id: 'a',
    key: 'k',
    name: 'n',
    is_main: false,
    intro: 'Elige:',
    footer: null,
    button_label: 'Ver',
    rate_source: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

function option(over: Partial<AssistantMenuOption>): AssistantMenuOption {
  return {
    id: 'o',
    account_id: 'a',
    menu_id: 'main',
    position: 1,
    label: 'x',
    description: null,
    active: true,
    action: 'ai',
    target_menu_id: null,
    reply_text: null,
    topic: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

const menus = [
  menu({ id: 'main', key: 'main', is_main: true, intro: 'Elige una opción escribiendo el número:' }),
  menu({ id: 'envios', key: 'envios', intro: '¿A qué país quieres enviar?', rate_source: 'transfer_rates' }),
]
const options = [
  option({ id: 'o-envios', label: 'Envíos de dinero', action: 'submenu', target_menu_id: 'envios', position: 1 }),
  option({ id: 'o-vuelos', label: 'Vuelos y financiación', action: 'ai', topic: 'vuelos', position: 2 }),
  option({ id: 'o-horario', label: 'Horario', action: 'text', reply_text: 'Abrimos de 10 a 22.', position: 3 }),
  option({ id: 'o-asesor', label: 'Hablar con un asesor', action: 'human', position: 4 }),
  option({ id: 'o-otro', menu_id: 'envios', label: 'Otro país', action: 'ai', topic: 'envio_dinero', position: 1 }),
]
const rates: Rate[] = [
  {
    id: 'hn',
    account_id: 'a',
    concept: 'Honduras',
    kind: 'transfer',
    currency: 'HNL',
    rate: '29.9',
    threshold_eur: '400',
    special_rate: '29.43',
    condition: null,
    updated_on: TODAY,
    active: true,
    sort_order: 1,
    created_at: '',
    updated_at: '',
  },
]

const mainSnapshot = snapshotMenu('main', buildMenuItems(menus[0], options, rates, TODAY))
const enviosSnapshot = snapshotMenu('envios', buildMenuItems(menus[1], options, rates, TODAY))

function state(over: Partial<TurnState> = {}, conv: Partial<TurnState['conversation']> = {}): TurnState {
  return {
    channel: 'whatsapp',
    today: TODAY,
    config: {
      business_name: 'El Negocio',
      address: null,
      opening_hours: null,
      privacy_policy_url: null,
      assistant_name: 'Danny',
      tone: null,
      extra_rules: null,
      faq: [],
      catalog_url: null,
      max_transfer_eur: 2800,
      rate_quote_template: null,
      currency_quote_template: null,
      calc_note: 'El importe final, con la comisión, te lo confirmamos en tienda.',
      menu_repeat_limit: 2,
      optout_keywords: ['BAJA', 'STOP'],
      promo_question: null,
      optout_reply: null,
      audio_reply: null,
      media_reply: null,
      ongoing_reply: null,
    },
    menus,
    options,
    rates,
    conversation: {
      serviceInProgress: null,
      collectedData: {},
      lastMenu: null,
      menuRepeatCount: 0,
      awaitingAgent: false,
      ...conv,
    },
    customer: { name: null, promoConsent: 'pending' },
    inbound: { text: 'hola', replyId: null },
    history: [{ role: 'user', content: 'hola' }],
    knowledge: [],
    ...over,
  }
}

const ai = (obj: Record<string, unknown>) => ({ generate: vi.fn(async () => JSON.stringify(obj)) })
const noAi = () => ({
  generate: vi.fn(async (): Promise<string> => {
    throw new Error('the AI must not be called')
  }),
})

describe('menu choices are resolved by the system', () => {
  it('a number in the main menu opens the submenu with today\'s countries', async () => {
    const deps = noAi()
    const plan = await runTurn(state({ inbound: { text: '1', replyId: null } }, { lastMenu: mainSnapshot }), deps)
    expect(deps.generate).not.toHaveBeenCalled()
    expect(plan.sends).toHaveLength(1)
    const out = plan.sends[0]
    if (out.kind !== 'menu') throw new Error('expected a menu')
    expect(out.rendered.contentText).toBe('¿A qué país quieres enviar?\n\n1. Honduras\n2. Otro país')
    expect(plan.conversation.last_menu).toEqual(enviosSnapshot)
    expect(plan.conversation.menu_repeat_count).toBe(0)
  })

  it('the same number in a submenu means the submenu option, not the main one', async () => {
    const plan = await runTurn(state({ inbound: { text: '1', replyId: null } }, { lastMenu: enviosSnapshot }), noAi())
    expect(plan.sends).toEqual([
      {
        kind: 'text',
        text: 'El cambio de hoy para Honduras está: 1 € = 29,90 HNL; si el envío es de más de 400 €, 1 € = 29,43 HNL. Si me dices cuánto quieres enviar, te calculo lo que recibe.',
      },
    ])
    expect(plan.conversation).toMatchObject({
      service_in_progress: 'envio_dinero',
      collected_data: { concept: 'Honduras' },
      last_menu: null,
    })
  })

  it('a tapped WhatsApp row resolves the same way', async () => {
    const plan = await runTurn(
      state({ inbound: { text: '1. Envíos de dinero', replyId: menuReplyId('main', 1) } }, { lastMenu: mainSnapshot }),
      noAi(),
    )
    expect(plan.sends[0].kind).toBe('menu')
  })

  it('an expired rate is never quoted', async () => {
    const stale = [{ ...rates[0], updated_on: '2026-12-07' }]
    const plan = await runTurn(
      state({ rates: stale, inbound: { text: '1', replyId: null } }, { lastMenu: enviosSnapshot }),
      noAi(),
    )
    expect(plan.sends).toEqual([{ kind: 'text', text: NO_RATE_TEXT }])
    expect(plan.handoff).toBe(true)
    expect(plan.error?.kind).toBe('no_rate')
  })

  it('a fixed-text option answers with its text', async () => {
    const plan = await runTurn(state({ inbound: { text: '3', replyId: null } }, { lastMenu: mainSnapshot }), noAi())
    expect(plan.sends).toEqual([{ kind: 'text', text: 'Abrimos de 10 a 22.' }])
  })

  it('the agent option hands over with the default text', async () => {
    const plan = await runTurn(state({ inbound: { text: 'opción 4', replyId: null } }, { lastMenu: mainSnapshot }), noAi())
    expect(plan.sends).toEqual([{ kind: 'text', text: DEFAULT_AGENT_TEXT }])
    expect(plan.handoff).toBe(true)
  })

  it('an AI option goes to the AI with the exact choice', async () => {
    const deps = ai({ reply: '¡Claro! ¿A qué destino quieres viajar?', service_in_progress: 'vuelos', data: {} })
    const plan = await runTurn(state({ inbound: { text: '2', replyId: null } }, { lastMenu: mainSnapshot }), deps)
    const prompt = (deps.generate.mock.calls[0] as unknown as [string])[0]
    expect(prompt).toContain('Opción elegida en el menú: "Vuelos y financiación" (tema: vuelos)')
    expect(plan.sends).toEqual([{ kind: 'text', text: '¡Claro! ¿A qué destino quieres viajar?' }])
    expect(plan.conversation.service_in_progress).toBe('vuelos')
  })

  it('a switched-off option is no longer resolved as such', async () => {
    const off = options.map((o) => (o.id === 'o-horario' ? { ...o, active: false } : o))
    const deps = ai({ reply: 'Te cuento el horario.' })
    await runTurn(state({ options: off, inbound: { text: '3', replyId: null } }, { lastMenu: mainSnapshot }), deps)
    expect(deps.generate).toHaveBeenCalled()
  })
})

describe('AI turns', () => {
  it('puts the system figure into the reply', async () => {
    const plan = await runTurn(
      state(
        { inbound: { text: 'quiero enviar 500', replyId: null } },
        { serviceInProgress: 'envio_dinero', collectedData: { concept: 'Honduras' } },
      ),
      ai({
        reply: 'Por 500 € recibiría aprox. [RECIBE] HNL.',
        calc: { concept: 'Honduras', amount_eur: 500 },
        service_in_progress: 'envio_dinero',
        data: { concept: 'Honduras', amount_eur: 500 },
      }),
    )
    expect(plan.sends).toEqual([
      {
        kind: 'text',
        text: 'Por 500 € recibiría aprox. 14.715,00 HNL. El importe final, con la comisión, te lo confirmamos en tienda.',
      },
    ])
    expect(plan.conversation.collected_data).toEqual({ concept: 'Honduras', amount_eur: 500 })
  })

  it('a calculation for a country without a rate today becomes a handoff', async () => {
    const plan = await runTurn(
      state(),
      ai({ reply: 'Recibe [RECIBE] PEN', calc: { concept: 'Perú', amount_eur: 100 } }),
    )
    expect(plan.sends).toEqual([{ kind: 'text', text: NO_RATE_TEXT }])
    expect(plan.handoff).toBe(true)
  })

  it('sends the main menu after a greeting and counts it', async () => {
    const plan = await runTurn(state(), ai({ reply: '¡Hola! Soy Danny.', send_main_menu: true }))
    expect(plan.sends.map((s) => s.kind)).toEqual(['text', 'menu'])
    expect(plan.conversation.last_menu).toEqual(mainSnapshot)
    expect(plan.conversation.menu_repeat_count).toBe(1)
  })

  it('offers an agent instead of a third menu in a row', async () => {
    const plan = await runTurn(
      state({ inbound: { text: 'ok', replyId: null } }, { lastMenu: mainSnapshot, menuRepeatCount: 2 }),
      ai({ reply: 'Para ayudarte, elige una opción.', send_main_menu: true }),
    )
    expect(plan.sends).toEqual([
      { kind: 'text', text: 'Para ayudarte, elige una opción.' },
      { kind: 'text', text: OFFER_AGENT_TEXT },
    ])
    expect(plan.conversation).toMatchObject({ last_menu: null, menu_repeat_count: 0 })
  })

  it('clears the last menu after a plain answer so a number is read as an amount', async () => {
    const plan = await runTurn(state({}, { lastMenu: mainSnapshot }), ai({ reply: '¿Cuánto quieres enviar?', service_in_progress: 'envio_dinero' }))
    expect(plan.conversation.last_menu).toBeNull()
  })

  it('keeps a name the customer gave only when the contact has none', async () => {
    const withName = await runTurn(state({ customer: { name: 'Ana P.', promoConsent: 'pending' } }), ai({ reply: 'ok', customer_name: 'Ana' }))
    expect(withName.contactName).toBeNull()
    const without = await runTurn(state(), ai({ reply: 'ok', customer_name: 'Ana' }))
    expect(without.contactName).toBe('Ana')
  })

  it('drops collected data when the service is finished', async () => {
    const plan = await runTurn(state({}, { serviceInProgress: 'vuelos', collectedData: { destino: 'TGU' } }), ai({ reply: 'Listo.', service_in_progress: null, data: { destino: 'TGU' } }))
    expect(plan.conversation).toMatchObject({ service_in_progress: null, collected_data: {} })
  })
})

describe('failures are safe', () => {
  it('a provider error sends the fallback and pauses the bot', async () => {
    const plan = await runTurn(state(), {
      generate: vi.fn(async () => {
        throw new Error('timeout')
      }),
    })
    expect(plan.sends).toEqual([{ kind: 'text', text: FALLBACK_TEXT }])
    expect(plan).toMatchObject({ handoff: true, pauseBot: true, error: { kind: 'ai_error', detail: 'timeout' } })
  })

  it('an unreadable answer is never sent to the customer', async () => {
    const plan = await runTurn(state(), { generate: vi.fn(async () => 'Hola, soy un texto sin JSON') })
    expect(plan.sends).toEqual([{ kind: 'text', text: FALLBACK_TEXT }])
    expect(plan.error?.kind).toBe('ai_invalid_output')
  })

  it('a skipped generation sends nothing and keeps the menu state', async () => {
    const plan = await runTurn(state({}, { lastMenu: mainSnapshot, menuRepeatCount: 1 }), { generate: vi.fn(async () => null) })
    expect(plan).toMatchObject({ skip: true, sends: [] })
    expect(plan.conversation).toMatchObject({ last_menu: mainSnapshot, menu_repeat_count: 1 })
  })
})

describe('voice notes and files', () => {
  it('a voice note gets the fixed text and keeps the menu the customer had', async () => {
    const deps = noAi()
    const plan = await runTurn(
      state({ inbound: { text: '', replyId: null, media: 'audio' } }, { lastMenu: mainSnapshot, menuRepeatCount: 1 }),
      deps,
    )
    expect(plan.sends).toEqual([{ kind: 'text', text: DEFAULT_AUDIO_REPLY }])
    expect(plan.conversation.last_menu).toEqual(mainSnapshot)
    expect(plan.conversation.menu_repeat_count).toBe(1)
    expect(plan.handoff).toBe(false)
  })

  it('a photo uses the account text when there is one', async () => {
    const s = state({ inbound: { text: '', replyId: null, media: 'file' } })
    expect((await runTurn(s, noAi())).sends).toEqual([{ kind: 'text', text: DEFAULT_MEDIA_REPLY }])
    s.config.media_reply = 'Lo revisa un asesor.'
    expect((await runTurn(s, noAi())).sends).toEqual([{ kind: 'text', text: 'Lo revisa un asesor.' }])
  })

  it('a photo with a caption is answered as text', async () => {
    const deps = ai({ reply: 'Vale.' })
    await runTurn(state({ inbound: { text: '¿esto vale?', replyId: null, media: 'file' } }), deps)
    expect(deps.generate).toHaveBeenCalledTimes(1)
  })
})

describe('requests for the team', () => {
  it('passes on the requests the AI completed and the promotions answer', async () => {
    const plan = await runTurn(
      state(),
      ai({
        reply: 'Un asesor te escribe.',
        handoff: true,
        promo_consent: 'no',
        completed_requests: [{ service: 'vuelos', summary: 'Vuelo a Honduras', priority: 'low' }],
      }),
    )
    expect(plan.requests).toEqual([expect.objectContaining({ service: 'vuelos', priority: 'low' })])
    expect(plan.fallbackRequest).toBeNull()
    expect(plan.promoConsent).toBe('no')
  })

  it('a hand-off without a request gets one written by the system', async () => {
    const plan = await runTurn(
      state({ inbound: { text: 'quiero hablar con alguien', replyId: null } }),
      ai({ reply: 'Te paso con un asesor.', handoff: true }),
    )
    expect(plan.fallbackRequest).toMatchObject({ service: 'asesor', priority: 'medium' })
    expect(plan.fallbackRequest?.summary).toContain('«quiero hablar con alguien»')
  })

  it('something already in progress is always a high-priority hand-off', async () => {
    const plan = await runTurn(
      state(),
      ai({ reply: 'Perfecto, un asesor revisa tu caso.', intent: 'tramite_en_curso', handoff: false }),
    )
    expect(plan.handoff).toBe(true)
    expect(plan.fallbackRequest).toMatchObject({ service: 'tramite_en_curso', priority: 'high' })

    const withRequest = await runTurn(
      state(),
      ai({
        reply: 'Perfecto.',
        intent: 'tramite_en_curso',
        handoff: true,
        completed_requests: [{ service: 'documentos', summary: 'Partida pendiente', priority: 'medium' }],
      }),
    )
    expect(withRequest.requests).toEqual([expect.objectContaining({ priority: 'high' })])
  })

  it('the agent option of a menu leaves a request', async () => {
    const plan = await runTurn(state({ inbound: { text: '4', replyId: null } }, { lastMenu: mainSnapshot }), noAi())
    expect(plan.handoff).toBe(true)
    expect(plan.fallbackRequest).toMatchObject({ service: 'asesor' })
    expect(plan.fallbackRequest?.summary).toContain('Hablar con un asesor')
  })

  it('no request when nobody is handed the conversation', async () => {
    const plan = await runTurn(state(), ai({ reply: 'Hola', send_main_menu: true }))
    expect(plan.requests).toEqual([])
    expect(plan.fallbackRequest).toBeNull()
  })
})
