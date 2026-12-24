import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadMedia,
  getMediaUrl,
  sendInteractiveList,
  sendMediaMessage,
  sendReactionMessage,
  sendTemplateMessage,
  sendTextMessage,
  sendTypingIndicator,
  verifyPhoneNumber,
} from '../meta-api'
import { bsuidFromLid, mediaIdFromWaha, wahaFromWamid, wamidFromWaha } from './ids'
import { interactiveToText, mimeFromUrl, serializedFromSendResult, typingDelayMs } from './graph-emulator'

const WAHA = 'http://waha:3000'
const PHONE_ID = 'waha:default'

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> }
let calls: Call[]
let responder: (call: Call) => { status?: number; body?: unknown }

beforeEach(() => {
  vi.stubEnv('WAHA_URL', WAHA)
  vi.stubEnv('WAHA_API_KEY', 'waha-key')
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  calls = []
  responder = () => ({ body: {} })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url,
        method: (init.method ?? 'GET').toUpperCase(),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        headers: (init.headers ?? {}) as Record<string, string>,
      }
      calls.push(call)
      const r = responder(call)
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 })
    }),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function settle<T>(p: Promise<T>): Promise<T> {
  // Observe the promise first so a rejection during the timers isn't unhandled.
  const observed = p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  await vi.runAllTimersAsync()
  const r = await observed
  if (!r.ok) throw r.error
  return r.value
}

const paths = () => calls.map((c) => `${c.method} ${c.url.replace(WAHA, '')}`)

describe('WAHA graph emulator through meta-api', () => {
  it('sends text to a phone with typing first and the X-Api-Key, never to graph.facebook.com', async () => {
    responder = (c) => (c.url.endsWith('/api/sendText') ? { body: { id: 'true_34600111222@c.us_ABC123' } } : { body: {} })
    const result = await settle(sendTextMessage({ phoneNumberId: PHONE_ID, accessToken: 'x', to: '34600111222', text: 'Hola' }))
    expect(wahaFromWamid(result.messageId)).toBe('true_34600111222@c.us_ABC123')
    expect(paths()).toEqual([
      'POST /api/startTyping',
      'POST /api/sendText',
      'POST /api/stopTyping',
      'POST /api/default/presence',
    ])
    const send = calls[1]
    expect(send.body).toEqual({ session: 'default', chatId: '34600111222@c.us', text: 'Hola', linkPreview: false })
    expect(send.headers['X-Api-Key']).toBe('waha-key')
    expect(calls.some((c) => c.url.includes('graph.facebook.com'))).toBe(false)
  })

  it('answers a lid customer on their @lid chat, quoting the message replied to', async () => {
    responder = (c) => (c.url.endsWith('/api/sendText') ? { body: { key: { id: 'XYZ' } } } : { body: {} })
    const ctx = wamidFromWaha('false_987@lid_IN1')
    const result = await settle(
      sendTextMessage({ phoneNumberId: PHONE_ID, accessToken: 'x', to: bsuidFromLid('987'), text: 'Hola', contextMessageId: ctx }),
    )
    expect(calls[1].body).toMatchObject({ chatId: '987@lid', reply_to: 'false_987@lid_IN1' })
    expect(wahaFromWamid(result.messageId)).toBe('true_987@lid_XYZ')
  })

  it('marks read and shows typing on the inbound message chat', async () => {
    await settle(sendTypingIndicator({ phoneNumberId: PHONE_ID, accessToken: 'x', messageId: wamidFromWaha('false_34600111222@c.us_IN1') }))
    expect(paths()).toEqual(['POST /api/sendSeen', 'POST /api/startTyping'])
    expect(calls[0].body).toEqual({ session: 'default', chatId: '34600111222@c.us', messageIds: ['false_34600111222@c.us_IN1'] })
  })

  it('sends an interactive list as numbered text', async () => {
    await settle(
      sendInteractiveList({
        phoneNumberId: PHONE_ID,
        accessToken: 'x',
        to: '34600111222',
        bodyText: '¿Qué necesitas?',
        buttonLabel: 'Ver opciones',
        sections: [{ rows: [{ id: 'am:1:1', title: '1. Envíos' }, { id: 'am:1:2', title: '2. Recargas' }] }],
      }),
    )
    const send = calls.find((c) => c.url.endsWith('/api/sendText'))
    expect(send?.body).toMatchObject({ text: '¿Qué necesitas?\n\n1. Envíos\n2. Recargas' })
  })

  it('sends media by URL to the matching WAHA endpoint', async () => {
    await settle(
      sendMediaMessage({ phoneNumberId: PHONE_ID, accessToken: 'x', to: '34600111222', kind: 'document', link: 'https://s.example/f/tarifas.pdf', caption: 'Tarifas' }),
    )
    const send = calls.find((c) => c.url.endsWith('/api/sendFile'))
    expect(send?.body).toMatchObject({
      chatId: '34600111222@c.us',
      caption: 'Tarifas',
      file: { url: 'https://s.example/f/tarifas.pdf', mimetype: 'application/pdf', filename: 'tarifas.pdf' },
    })
  })

  it('reacts to the target message', async () => {
    await settle(
      sendReactionMessage({ phoneNumberId: PHONE_ID, accessToken: 'x', to: '34600111222', targetMessageId: wamidFromWaha('false_34600111222@c.us_IN1'), emoji: '👍' }),
    )
    expect(calls[0]).toMatchObject({ method: 'PUT', body: { session: 'default', messageId: 'false_34600111222@c.us_IN1', reaction: '👍' } })
  })

  it('templates fail with a Meta-shaped error', async () => {
    await expect(
      settle(
        sendTemplateMessage({
          phoneNumberId: PHONE_ID,
          accessToken: 'x',
          to: '34600111222',
          templateName: 'hola',
          language: 'es',
        } as Parameters<typeof sendTemplateMessage>[0]),
      ),
    ).rejects.toThrow(/WAHA/)
    expect(calls).toHaveLength(0)
  })

  it('a WAHA failure surfaces as a MetaApiError with its message', async () => {
    responder = (c) => (c.url.endsWith('/api/sendText') ? { status: 422, body: { message: 'Session not WORKING' } } : { body: {} })
    await expect(settle(sendTextMessage({ phoneNumberId: PHONE_ID, accessToken: 'x', to: '34600111222', text: 'Hola' }))).rejects.toThrow(
      /Session not WORKING/,
    )
  })

  it('phone info reflects the WAHA session', async () => {
    responder = () => ({ body: { status: 'WORKING', me: { id: '34667274538@c.us', pushName: 'El Paisa' } } })
    const info = await verifyPhoneNumber({ phoneNumberId: PHONE_ID, accessToken: 'x' })
    expect(info).toMatchObject({ display_phone_number: '+34667274538', verified_name: 'El Paisa', platform_type: 'WAHA' })
  })

  it('inbound media resolves to the WAHA file and downloads with the API key', async () => {
    const mediaId = mediaIdFromWaha({ path: '/api/files/default/a.jpeg', mime: 'image/jpeg' })
    const info = await getMediaUrl({ mediaId, accessToken: 'x' })
    expect(info).toMatchObject({ url: `${WAHA}/api/files/default/a.jpeg`, mimeType: 'image/jpeg' })
    expect(calls).toHaveLength(0)
    await downloadMedia({ downloadUrl: info.url, accessToken: 'meta-token' })
    expect(calls[0].headers).toEqual({ 'X-Api-Key': 'waha-key' })
  })

  it('leaves real Meta ids on the Graph API', async () => {
    responder = () => ({ body: { messages: [{ id: 'wamid.HB1' }] } })
    await sendTextMessage({ phoneNumberId: '1463546206835013', accessToken: 'tok', to: '34600111222', text: 'Hola' })
    expect(calls[0].url).toContain('graph.facebook.com')
    expect(calls[0].headers.Authorization).toBe('Bearer tok')
  })
})

describe('graph emulator helpers', () => {
  it('interactiveToText numbers buttons and keeps numbered rows', () => {
    expect(
      interactiveToText({
        header: { type: 'text', text: 'Hola' },
        body: { text: 'Elige' },
        footer: { text: 'Gracias' },
        action: { buttons: [{ type: 'reply', reply: { id: 'a', title: 'Sí' } }, { type: 'reply', reply: { id: 'b', title: 'No' } }] },
      }),
    ).toBe('*Hola*\n\nElige\n\n1. Sí\n2. No\n\n_Gracias_')
  })

  it('serializedFromSendResult handles each engine shape', () => {
    expect(serializedFromSendResult({ id: 'true_1@c.us_A' }, '1@c.us')).toBe('true_1@c.us_A')
    expect(serializedFromSendResult({ id: { _serialized: 'true_1@c.us_B' } }, '1@c.us')).toBe('true_1@c.us_B')
    expect(serializedFromSendResult({ key: { id: 'C' } }, '1@c.us')).toBe('true_1@c.us_C')
    expect(serializedFromSendResult(null, '1@c.us')).toBeNull()
  })

  it('mimeFromUrl and typingDelayMs', () => {
    expect(mimeFromUrl('https://x/a.PNG', 'image')).toBe('image/png')
    expect(mimeFromUrl('https://x/a', 'video')).toBe('video/mp4')
    expect(typingDelayMs('')).toBe(600)
    expect(typingDelayMs('x'.repeat(1000))).toBe(3000)
  })
})
