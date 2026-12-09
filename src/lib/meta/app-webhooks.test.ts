import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ensureAppWebhooks, webhookOrigin } from './app-webhooks'

const ENV = {
  META_APP_ID: '2616794882172115',
  META_APP_SECRET: 'test-secret,old-secret',
  META_WEBHOOK_VERIFY_TOKEN: 'verify-me',
  NEXT_PUBLIC_SITE_URL: 'https://crm.example.com/',
}

function okFetch() {
  return vi.fn(async () => Response.json({ success: true }))
}

function form(call: unknown[]): URLSearchParams {
  return new URLSearchParams(String((call[1] as RequestInit).body))
}

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('webhookOrigin', () => {
  it('keeps public HTTPS origins only', () => {
    expect(webhookOrigin('https://crm.example.com/path')).toBe('https://crm.example.com')
    expect(webhookOrigin('http://crm.example.com')).toBeNull()
    expect(webhookOrigin('https://localhost:3000')).toBeNull()
    expect(webhookOrigin('https://app.localhost')).toBeNull()
    expect(webhookOrigin('not a url')).toBeNull()
    expect(webhookOrigin(undefined)).toBeNull()
  })
})

describe('ensureAppWebhooks', () => {
  it('subscribes each object to its callback with the app token in the body', async () => {
    const fetchImpl = okFetch()
    const out = await ensureAppWebhooks(['whatsapp', 'page', 'instagram', 'page'], fetchImpl)
    expect(out).toEqual({ whatsapp: 'ok', page: 'ok', instagram: 'ok' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)

    const calls = fetchImpl.mock.calls as unknown[][]
    expect(calls[0][0]).toBe('https://graph.facebook.com/v21.0/2616794882172115/subscriptions')
    expect(String(calls[0][0])).not.toContain('secret')
    const wa = form(calls[0])
    expect(wa.get('object')).toBe('whatsapp_business_account')
    expect(wa.get('callback_url')).toBe('https://crm.example.com/api/whatsapp/webhook')
    expect(wa.get('fields')).toBe('messages')
    expect(wa.get('verify_token')).toBe('verify-me')
    expect(wa.get('access_token')).toBe('2616794882172115|test-secret')

    const page = form(calls[1])
    expect(page.get('object')).toBe('page')
    expect(page.get('callback_url')).toBe('https://crm.example.com/api/meta/webhook')
    expect(page.get('fields')).toBe('messages,messaging_postbacks,message_reads,message_deliveries')

    const ig = form(calls[2])
    expect(ig.get('object')).toBe('instagram')
    expect(ig.get('fields')).toBe('messages,messaging_postbacks')
  })

  it('reports failures without throwing', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: { message: 'bad token' } }, { status: 400 }))
      .mockRejectedValueOnce(new Error('timeout'))
    const out = await ensureAppWebhooks(['whatsapp', 'page'], fetchImpl)
    expect(out).toEqual({ whatsapp: 'failed', page: 'failed' })
  })

  it('derives the verify token from the app secret when unset', async () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '')
    const fetchImpl = okFetch()
    expect(await ensureAppWebhooks(['page'], fetchImpl)).toEqual({ page: 'ok' })
    const token = form((fetchImpl.mock.calls as unknown[][])[0]).get('verify_token')
    expect(token).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each(['META_APP_ID', 'META_APP_SECRET', 'NEXT_PUBLIC_SITE_URL'])(
    'skips without calling Meta when %s is missing',
    async (name) => {
      vi.stubEnv(name, '')
      const fetchImpl = okFetch()
      expect(await ensureAppWebhooks(['page'], fetchImpl)).toEqual({ page: 'skipped' })
      expect(fetchImpl).not.toHaveBeenCalled()
    },
  )

  it('skips on a plain HTTP site', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://crm.example.com')
    const fetchImpl = okFetch()
    expect(await ensureAppWebhooks(['whatsapp'], fetchImpl)).toEqual({ whatsapp: 'skipped' })
  })
})
