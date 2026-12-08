import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---- In-memory database ------------------------------------------------
type Row = Record<string, unknown>
interface Op {
  table: string
  kind: 'select' | 'update' | 'insert'
  payload?: Row
  filters: [string, string, unknown][]
}

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  ops: [] as {
    table: string
    kind: 'select' | 'update' | 'insert'
    payload?: Record<string, unknown>
    filters: [string, string, unknown][]
  }[],
  claim: true as boolean,
  newerInbound: false,
  dispatchInboundToAiReply: vi.fn(async () => {}),
  generateRawText: vi.fn(),
  loadAiConfig: vi.fn(),
  engineSendText: vi.fn(async () => ({ whatsapp_message_id: 'w1' })),
  engineSendInteractiveList: vi.fn(async () => ({ whatsapp_message_id: 'w2' })),
  engineSendChannelMessage: vi.fn(async () => ({ message_id: 'm1' })),
}))

function query(table: string) {
  const op: Op = { table, kind: 'select', filters: [] }
  const result = () => {
    h.ops.push(op)
    if (op.kind !== 'select') return { data: null, error: null }
    const rows = (h.tables[table] ?? []).filter((r) =>
      op.filters.every(([f, col, v]) => (f === 'eq' ? r[col] === v : f === 'neq' ? r[col] !== v : true)),
    )
    return { data: rows, error: null }
  }
  const chain: Record<string, unknown> = {
    select: () => chain,
    update: (payload: Row) => ((op.kind = 'update'), (op.payload = payload), chain),
    insert: (payload: Row) => ((op.kind = 'insert'), (op.payload = payload), Promise.resolve(result())),
    eq: (col: string, v: unknown) => (op.filters.push(['eq', col, v]), chain),
    neq: (col: string, v: unknown) => (op.filters.push(['neq', col, v]), chain),
    in: () => chain,
    is: (col: string, v: unknown) => (op.filters.push(['is', col, v]), chain),
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: () => {
      const r = result()
      return Promise.resolve({ data: (r.data as Row[] | null)?.[0] ?? null, error: null })
    },
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  }
  return chain
}

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => query(table),
    rpc: async () => ({ data: h.claim, error: null }),
  }),
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
  hasNewerInbound: async () => h.newerInbound,
  showTypingIndicator: async () => {},
  sleep: async () => {},
}))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai/generate', () => ({ generateRawText: h.generateRawText }))
vi.mock('@/lib/ai/knowledge', () => ({ retrieveKnowledge: async () => [] }))
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: async () => {} }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  engineSendInteractiveList: h.engineSendInteractiveList,
}))
vi.mock('@/lib/channels/engine-send', () => ({
  engineSendChannelMessage: h.engineSendChannelMessage,
  showChannelTyping: async () => {},
}))

import { dispatchInboundToBot, type BotDispatchArgs } from './engine'

const ARGS: BotDispatchArgs = {
  accountId: 'acc',
  conversationId: 'conv',
  contactId: 'contact',
  configOwnerUserId: 'owner',
  inboundMessageId: 'wamid.1',
  text: 'hola',
  interactiveReplyId: null,
}

const AI_CONFIG = {
  provider: 'anthropic',
  model: 'm',
  apiKey: 'k',
  autoReplyMaxPerConversation: 500,
  handoffAgentId: 'agent-1',
}

function seed(over: { enabled?: boolean; conv?: Row } = {}) {
  h.tables = {
    assistant_configs: [
      { account_id: 'acc', enabled: over.enabled ?? true, timezone: 'Europe/Madrid', human_pause_hours: 12, menu_repeat_limit: 2, faq: [] },
    ],
    automations: [],
    conversations: [
      {
        id: 'conv',
        account_id: 'acc',
        ai_autoreply_disabled: false,
        bot_paused_until: null,
        assigned_agent_id: null,
        service_in_progress: null,
        collected_data: {},
        last_menu: null,
        menu_repeat_count: 0,
        ...over.conv,
      },
    ],
    assistant_menus: [
      { id: 'main', account_id: 'acc', key: 'main', name: 'Principal', is_main: true, intro: 'Elige:', footer: null, button_label: 'Ver', rate_source: null },
    ],
    assistant_menu_options: [
      { id: 'o1', account_id: 'acc', menu_id: 'main', position: 1, label: 'Envíos', active: true, action: 'text', reply_text: 'Envíos en tienda.' },
    ],
    rates: [],
    contacts: [{ id: 'contact', account_id: 'acc', name: null, promo_consent: 'pending' }],
    messages: [{ conversation_id: 'conv', sender_type: 'customer', content_type: 'text', content_text: 'hola' }],
    assistant_requests: [],
  }
}

const updates = (table: string) => h.ops.filter((o) => o.table === table && o.kind === 'update').map((o) => o.payload)
const inserts = (table: string) => h.ops.filter((o) => o.table === table && o.kind === 'insert').map((o) => o.payload)

beforeEach(() => {
  vi.clearAllMocks()
  h.ops = []
  h.claim = true
  h.newerInbound = false
  h.loadAiConfig.mockResolvedValue(AI_CONFIG)
  h.generateRawText.mockResolvedValue({
    text: JSON.stringify({ reply: '¡Hola! Soy Danny.', send_main_menu: true, customer_name: 'Ana' }),
    usage: null,
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  seed()
})

describe('dispatchInboundToBot', () => {
  it('uses the generic AI auto-reply when the assistant is off', async () => {
    seed({ enabled: false })
    await dispatchInboundToBot(ARGS)
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('never hands a tap to the generic AI auto-reply', async () => {
    seed({ enabled: false })
    await dispatchInboundToBot({ ...ARGS, interactiveReplyId: 'YES' })
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it("leaves taps on other features' buttons alone", async () => {
    await dispatchInboundToBot({ ...ARGS, interactiveReplyId: 'YES_INTERESTED' })
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('answers on WhatsApp: reply, then the main menu as a list, and stores the state', async () => {
    await dispatchInboundToBot(ARGS)
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: '¡Hola! Soy Danny.', aiGenerated: true }))
    expect(h.engineSendInteractiveList).toHaveBeenCalledWith(
      expect.objectContaining({ bodyText: 'Elige:', buttonLabel: 'Ver' }),
    )
    expect(updates('conversations')[0]).toMatchObject({
      last_menu: { menu_id: 'main', items: [{ n: 1, label: 'Envíos', option_id: 'o1' }] },
      menu_repeat_count: 1,
    })
    expect(updates('contacts')[0]).toEqual({ name: 'Ana' })
  })

  it('resolves a typed number against the stored menu without the AI', async () => {
    seed({ conv: { last_menu: { menu_id: 'main', items: [{ n: 1, label: 'Envíos', option_id: 'o1' }] } } })
    await dispatchInboundToBot({ ...ARGS, text: '1' })
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Envíos en tienda.' }))
  })

  it('sends on Messenger / Instagram through the page', async () => {
    await dispatchInboundToBot({ ...ARGS, channel: 'instagram' })
    expect(h.engineSendText).not.toHaveBeenCalled()
    const calls = h.engineSendChannelMessage.mock.calls as unknown as [{ params: { messageType: string } }][]
    expect(calls.map((c) => c[0].params.messageType)).toEqual(['text', 'interactive'])
  })

  it('stays quiet while a person handles the conversation', async () => {
    seed({ conv: { bot_paused_until: new Date(Date.now() + 3_600_000).toISOString() } })
    await dispatchInboundToBot(ARGS)
    seed({ conv: { ai_autoreply_disabled: true } })
    await dispatchInboundToBot(ARGS)
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('lets the newest message of a burst answer', async () => {
    h.newerInbound = true
    await dispatchInboundToBot(ARGS)
    expect(h.generateRawText).not.toHaveBeenCalled()
  })

  it('on an AI failure tells the customer, pauses the bot, assigns and records the error', async () => {
    h.generateRawText.mockRejectedValue(new Error('provider down'))
    await dispatchInboundToBot(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Disculpa, en un momento te atiende un asesor.' }),
    )
    const conv = updates('conversations')
    expect(conv[0]).toMatchObject({ ai_autoreply_disabled: false, bot_paused_until: expect.any(String) })
    expect(conv[1]).toEqual({ assigned_agent_id: 'agent-1' })
    expect(inserts('assistant_errors')[0]).toMatchObject({ kind: 'ai_error', detail: 'provider down', conversation_id: 'conv' })
    expect(inserts('assistant_requests')[0]).toEqual([
      expect.objectContaining({ service: 'asesor', conversation_id: 'conv', contact_id: 'contact', channel: 'whatsapp' }),
    ])
  })

  it('honours BAJA in any mode: records the proof and confirms, without the AI', async () => {
    seed({ conv: { ai_autoreply_disabled: true } })
    h.tables.assistant_configs[0].privacy_version = 'v2'
    await dispatchInboundToBot({ ...ARGS, text: ' Baja. ' })
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(updates('contacts')[0]).toMatchObject({ promo_consent: 'no', promo_consent_at: expect.any(String) })
    expect(inserts('consent_events')[0]).toMatchObject({
      contact_id: 'contact',
      value: 'no',
      action: 'opt_out',
      channel: 'whatsapp',
      source_text: ' Baja. ',
      privacy_version: 'v2',
    })
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('ya no te enviaremos promociones') }),
    )
  })

  it('uses the account opt-out words and reply', async () => {
    Object.assign(h.tables.assistant_configs[0], { optout_keywords: ['NO MAS'], optout_reply: 'Hecho.' })
    await dispatchInboundToBot({ ...ARGS, text: 'no más' })
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hecho.' }))
    expect(inserts('consent_events')).toHaveLength(1)
  })

  it('answers a voice note with the fixed text, without the AI', async () => {
    await dispatchInboundToBot({ ...ARGS, text: '', contentType: 'audio' })
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Solo puedo atender mensajes escritos. ¿Me escribes lo que necesitas?' }),
    )
  })

  it('treats a lone document file name as a file, not as text', async () => {
    h.tables.assistant_configs[0].media_reply = 'Un asesor lo revisa.'
    await dispatchInboundToBot({ ...ARGS, text: 'factura.pdf', contentType: 'document' })
    expect(h.generateRawText).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Un asesor lo revisa.' }))
  })

  it('stores completed requests and the promotions answer', async () => {
    h.generateRawText.mockResolvedValue({
      text: JSON.stringify({
        reply: 'Un asesor te llama en breve.',
        handoff: true,
        promo_consent: 'yes',
        completed_requests: [
          { service: 'vuelos', summary: 'Madrid–Tegucigalpa en marzo', priority: 'low', contact_preference: 'call', call_phone: '+34 600 00 00 00' },
        ],
      }),
      usage: null,
    })
    await dispatchInboundToBot({ ...ARGS, text: 'sí' })
    expect(inserts('assistant_requests')[0]).toEqual([
      expect.objectContaining({ service: 'vuelos', priority: 'low', contact_preference: 'call', call_phone: '34600000000' }),
    ])
    expect(inserts('consent_events')[0]).toMatchObject({ value: 'yes', action: 'answer', source_text: 'sí' })
    expect(updates('contacts')).toContainEqual(expect.objectContaining({ promo_consent: 'yes' }))
  })

  it('does not open a second request while one is open for the conversation', async () => {
    h.tables.assistant_requests = [{ account_id: 'acc', conversation_id: 'conv', service: 'asesor', status: 'pending_agent' }]
    h.generateRawText.mockResolvedValue({ text: JSON.stringify({ reply: 'Te paso con un asesor.', handoff: true }), usage: null })
    await dispatchInboundToBot(ARGS)
    expect(inserts('assistant_requests')).toHaveLength(0)

    h.tables.assistant_requests[0].status = 'done'
    await dispatchInboundToBot(ARGS)
    expect(inserts('assistant_requests')).toHaveLength(1)
  })

  it("isn't limited by the generic auto-reply's per-conversation cap", async () => {
    h.claim = false
    await dispatchInboundToBot(ARGS)
    expect(h.generateRawText).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: '¡Hola! Soy Danny.' }))
  })

  it('without an AI configured still answers menu choices', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    seed({ conv: { last_menu: { menu_id: 'main', items: [{ n: 1, label: 'Envíos', option_id: 'o1' }] } } })
    await dispatchInboundToBot({ ...ARGS, text: '1' })
    expect(h.engineSendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'Envíos en tienda.' }))
  })

  it('falls back to numbered text when the WhatsApp list is rejected', async () => {
    h.engineSendInteractiveList.mockRejectedValueOnce(new Error('bad list'))
    await dispatchInboundToBot(ARGS)
    expect(h.engineSendText).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Elige:\n\n1. Envíos' }))
  })
})
