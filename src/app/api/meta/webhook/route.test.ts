import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  afterCallbacks: [] as (() => Promise<void> | void)[],
  processMetaWebhookEvents: vi.fn(async () => {}),
  dispatchInboundToAiReply: vi.fn(async () => {}),
}))

vi.mock('@/lib/assistant/engine', () => ({
  dispatchInboundToBot: h.dispatchInboundToAiReply,
}))

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }),
  },
}))

vi.mock('@/lib/channels/meta-inbound', () => ({
  processMetaWebhookEvents: h.processMetaWebhookEvents,
}))

vi.mock('@/lib/channels/admin-client', () => ({
  supabaseAdmin: () => ({ fake: 'db' }),
}))

import { webhookVerifyToken } from '@/lib/meta/verify-token'
import { GET, POST } from './route'

const SECRET = 'test-app-secret'

function sign(body: string, secret = SECRET) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
}

function post(body: string, signature: string | null) {
  return new Request('http://localhost/api/meta/webhook', {
    method: 'POST',
    body,
    headers: signature ? { 'x-hub-signature-256': signature } : {},
  })
}

const MESSAGE_BODY = JSON.stringify({
  object: 'page',
  entry: [
    {
      id: 'PAGE_1',
      messaging: [
        { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_1' }, timestamp: 1, message: { mid: 'm_1', text: 'Hola' } },
      ],
    },
  ],
})

beforeEach(() => {
  h.afterCallbacks.length = 0
  h.processMetaWebhookEvents.mockClear()
  h.dispatchInboundToAiReply.mockClear()
  vi.stubEnv('META_APP_SECRET', SECRET)
  vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', 'verify-me')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('GET /api/meta/webhook', () => {
  const url = (token: string) =>
    `http://localhost/api/meta/webhook?hub.mode=subscribe&hub.challenge=CHALLENGE_42&hub.verify_token=${token}`

  it('echoes the challenge for the configured verify token', async () => {
    const res = (await GET(new Request(url('verify-me')))) as Response
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('CHALLENGE_42')
  })

  it('rejects a wrong token', async () => {
    const res = (await GET(new Request(url('nope')))) as unknown as { status: number }
    expect(res.status).toBe(403)
  })

  it('accepts the token derived from the app secret when none is set', async () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '')
    const derived = webhookVerifyToken()!
    expect((await GET(new Request(url(derived)))).status).toBe(200)
    expect(((await GET(new Request(url('verify-me')))) as unknown as { status: number }).status).toBe(403)
  })

  it('rejects everything when neither token nor app secret is configured', async () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '')
    vi.stubEnv('META_APP_SECRET', '')
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const res = (await GET(new Request(url('verify-me')))) as unknown as { status: number }
    expect(res.status).toBe(403)
  })

  it('requires the subscription parameters', async () => {
    const res = (await GET(new Request('http://localhost/api/meta/webhook'))) as unknown as { status: number }
    expect(res.status).toBe(400)
  })
})

describe('POST /api/meta/webhook', () => {
  it('acknowledges a signed delivery and processes it after the response', async () => {
    const res = (await POST(post(MESSAGE_BODY, sign(MESSAGE_BODY)))) as unknown as { status: number }
    expect(res.status).toBe(200)
    expect(h.processMetaWebhookEvents).not.toHaveBeenCalled()

    expect(h.afterCallbacks).toHaveLength(1)
    await h.afterCallbacks[0]()

    expect(h.processMetaWebhookEvents).toHaveBeenCalledTimes(1)
    const [events, deps] = h.processMetaWebhookEvents.mock.calls[0] as unknown as [
      { kind: string; mid: string }[],
      { db: unknown },
    ]
    expect(events).toMatchObject([{ kind: 'message', mid: 'm_1' }])
    expect(deps.db).toEqual({ fake: 'db' })
  })

  it('hands each stored message to the bot on its channel', async () => {
    h.processMetaWebhookEvents.mockImplementationOnce((async (
      _events: unknown,
      deps: { onMessageStored: (m: unknown) => Promise<void> },
    ) => {
      await deps.onMessageStored({
        connection: { user_id: 'owner-1' },
        accountId: 'acc-1',
        contactId: 'c-1',
        conversationId: 'conv-1',
        channel: 'instagram',
        messageId: 'row-1',
        mid: 'm_1',
        text: 'Hola',
        interactiveReplyId: null,
      })
    }) as never)

    await POST(post(MESSAGE_BODY, sign(MESSAGE_BODY)))
    await h.afterCallbacks[0]()

    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith({
      accountId: 'acc-1',
      conversationId: 'conv-1',
      contactId: 'c-1',
      configOwnerUserId: 'owner-1',
      inboundMessageId: 'm_1',
      channel: 'instagram',
      text: 'Hola',
      interactiveReplyId: null,
    })
  })

  it('rejects a bad or missing signature without processing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bad = (await POST(post(MESSAGE_BODY, sign(MESSAGE_BODY, 'other')))) as unknown as { status: number }
    const missing = (await POST(post(MESSAGE_BODY, null))) as unknown as { status: number }
    expect(bad.status).toBe(401)
    expect(missing.status).toBe(401)
    expect(h.afterCallbacks).toHaveLength(0)
  })

  it('rejects invalid JSON', async () => {
    const body = '{not json'
    const res = (await POST(post(body, sign(body)))) as unknown as { status: number }
    expect(res.status).toBe(400)
  })

  it('acknowledges deliveries with nothing to process without scheduling work', async () => {
    const body = JSON.stringify({ object: 'page', entry: [{ id: 'PAGE_1', messaging: [] }] })
    const res = (await POST(post(body, sign(body)))) as unknown as { status: number }
    expect(res.status).toBe(200)
    expect(h.afterCallbacks).toHaveLength(0)
  })
})
