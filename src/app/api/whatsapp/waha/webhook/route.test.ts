import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const metaPost = vi.fn()
vi.mock('../../webhook/route', () => ({ POST: (req: Request) => metaPost(req) }))

const update = vi.fn()
const eq = vi.fn()
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      update: (patch: unknown) => {
        update(patch)
        return { eq: (col: string, val: string) => (eq(col, val), Promise.resolve({ error: null })) }
      },
    }),
  }),
}))

import { POST } from './route'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'

const SECRET = 'waha-secret'

function req(body: unknown, key = SECRET) {
  const raw = JSON.stringify(body)
  const hmac = crypto.createHmac('sha512', key).update(raw).digest('hex')
  return new Request('http://x/api/whatsapp/waha/webhook', { method: 'POST', headers: { 'x-webhook-hmac': hmac }, body: raw })
}

beforeEach(() => {
  vi.stubEnv('WAHA_WEBHOOK_SECRET', SECRET)
  vi.stubEnv('META_APP_SECRET', 'meta-secret')
  vi.stubEnv('WAHA_URL', 'http://waha:3000')
  vi.stubEnv('WAHA_API_KEY', 'k')
  metaPost.mockReset().mockResolvedValue(new Response('{}', { status: 200 }))
  update.mockReset()
  eq.mockReset()
})

afterEach(() => vi.unstubAllEnvs())

describe('POST /api/whatsapp/waha/webhook', () => {
  it('rejects a bad signature', async () => {
    const res = await POST(req({ event: 'message' }, 'wrong'))
    expect(res.status).toBe(401)
    expect(metaPost).not.toHaveBeenCalled()
  })

  it('forwards an inbound message to the WhatsApp webhook, signed like Meta', async () => {
    const res = await POST(
      req({
        event: 'message',
        session: 'default',
        payload: {
          id: 'false_34600111222@c.us_AAA',
          timestamp: Math.floor(Date.now() / 1000),
          from: '34600111222@c.us',
          fromMe: false,
          body: 'Hola',
          _data: { Info: { PushName: 'Ana' }, Message: { conversation: 'Hola' } },
        },
      }),
    )
    expect(res.status).toBe(200)
    expect(metaPost).toHaveBeenCalledTimes(1)
    const forwarded = metaPost.mock.calls[0][0] as Request
    const raw = await forwarded.text()
    expect(verifyMetaWebhookSignature(raw, forwarded.headers.get('x-hub-signature-256'))).toBe(true)
    const body = JSON.parse(raw)
    expect(body.entry[0].changes[0].value.metadata.phone_number_id).toBe('waha:default')
    expect(body.entry[0].changes[0].value.messages[0]).toMatchObject({ from: '34600111222', text: { body: 'Hola' } })
  })

  it('does not forward group messages or our own', async () => {
    await POST(req({ event: 'message', payload: { id: 'false_1@g.us_A', from: '1@g.us', body: 'x' } }))
    await POST(req({ event: 'message', payload: { id: 'true_1@c.us_A', from: '34600111222@c.us', fromMe: true, body: 'x' } }))
    expect(metaPost).not.toHaveBeenCalled()
  })

  it('session.status keeps whatsapp_config.status in step', async () => {
    await POST(req({ event: 'session.status', session: 'default', payload: { status: 'WORKING' } }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'connected' }))
    expect(eq).toHaveBeenCalledWith('phone_number_id', 'waha:default')
    await POST(req({ event: 'session.status', session: 'default', payload: { status: 'STARTING' } }))
    expect(update).toHaveBeenCalledTimes(1)
  })
})
