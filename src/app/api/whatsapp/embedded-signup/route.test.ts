import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin',
  enabled: true,
  exchange: vi.fn(async () => 'biz-token'),
  save: vi.fn(),
  webhooks: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async (min: string) => {
    if (min === 'admin' && h.role !== 'admin') throw new Error('forbidden')
    return { supabase: { db: true }, accountId: 'acc-1', userId: 'user-1' }
  }),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 403 })),
}))

vi.mock('@/lib/meta/facebook-login', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  facebookLoginClientConfig: () =>
    h.enabled ? { appId: '123', configId: '456', graphVersion: 'v21.0' } : null,
  facebookLoginMissing: () => (h.enabled ? [] : ['META_WA_SIGNUP_CONFIG_ID']),
  exchangeLoginCode: h.exchange,
  generateRegistrationPin: () => '424242',
}))

vi.mock('@/lib/whatsapp/connect-number', () => ({ saveWhatsAppConnection: h.save }))
vi.mock('@/lib/meta/app-webhooks', () => ({ ensureAppWebhooks: h.webhooks }))

import { GET, POST } from './route'

const PAYLOAD = { code: 'AQB-code-123', phone_number_id: '1111111111', waba_id: '2222222222' }

function post(body: unknown) {
  return new Request('http://localhost/api/whatsapp/embedded-signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.role = 'admin'
  h.enabled = true
  h.exchange.mockClear()
  h.webhooks.mockReset().mockResolvedValue({ whatsapp: 'ok' })
  h.save.mockReset().mockResolvedValue(
    NextResponse.json({ success: true, saved: true, registered: true }),
  )
})

describe('/api/whatsapp/embedded-signup', () => {
  it('GET tells the browser how to open the popup', async () => {
    expect(await (await GET()).json()).toEqual({
      enabled: true,
      appId: '123',
      configId: '456',
      graphVersion: 'v21.0',
    })
    h.enabled = false
    expect(await (await GET()).json()).toEqual({
      enabled: false,
      missing: ['META_WA_SIGNUP_CONFIG_ID'],
    })
  })

  it('exchanges the code and connects the number with a fresh PIN, returned once', async () => {
    const res = await POST(post(PAYLOAD))
    expect(res.status).toBe(200)
    expect(h.exchange).toHaveBeenCalledWith('AQB-code-123')
    expect(h.save).toHaveBeenCalledWith(
      { supabase: { db: true }, accountId: 'acc-1', userId: 'user-1' },
      { phone_number_id: '1111111111', waba_id: '2222222222', access_token: 'biz-token', pin: '424242' },
    )
    expect(h.webhooks).toHaveBeenCalledWith(['whatsapp'])
    expect(await res.json()).toMatchObject({
      success: true,
      registration_pin: '424242',
      app_webhook: 'ok',
    })
  })

  it('does not reveal the PIN when registration failed', async () => {
    h.save.mockResolvedValue(
      NextResponse.json({ success: false, saved: true, registered: false, error: 'PIN mismatch' }),
    )
    const json = await (await POST(post(PAYLOAD))).json()
    expect(json.registration_pin).toBeUndefined()
    expect(json.error).toBe('PIN mismatch')
  })

  it('passes connection errors through with their status', async () => {
    h.save.mockResolvedValue(NextResponse.json({ error: 'linked elsewhere' }, { status: 409 }))
    expect((await POST(post(PAYLOAD))).status).toBe(409)
  })

  it('rejects bad payloads, failed exchanges, missing config and non-admins', async () => {
    expect((await POST(post({ ...PAYLOAD, waba_id: 'abc' }))).status).toBe(400)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.exchange.mockRejectedValueOnce(new Error('expired'))
    const failed = await POST(post(PAYLOAD))
    expect(await failed.json()).toEqual({ error: 'code_exchange_failed' })

    h.enabled = false
    expect(await (await POST(post(PAYLOAD))).json()).toEqual({ error: 'not_configured' })

    h.role = 'agent'
    expect((await POST(post(PAYLOAD))).status).toBe(403)
    expect(h.save).not.toHaveBeenCalled()
  })
})
