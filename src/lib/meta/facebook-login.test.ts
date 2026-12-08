import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  exchangeLoginCode,
  facebookLoginClientConfig,
  facebookLoginMissing,
  generateRegistrationPin,
  isPlausibleLoginCode,
} from './facebook-login'

afterEach(() => vi.unstubAllEnvs())

function configure(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
}

describe('facebookLoginClientConfig', () => {
  it('exposes app and config ids, never the secret', () => {
    configure({ META_APP_ID: '123', META_APP_SECRET: 's1,s2', META_WA_SIGNUP_CONFIG_ID: '456' })
    const config = facebookLoginClientConfig('whatsapp')
    expect(config).toEqual({ appId: '123', configId: '456', graphVersion: 'v21.0' })
    expect(JSON.stringify(config)).not.toContain('s1')
  })

  it('is off when any piece is missing or malformed', () => {
    configure({ META_APP_ID: '123', META_APP_SECRET: 's', META_WA_SIGNUP_CONFIG_ID: '' })
    expect(facebookLoginClientConfig('whatsapp')).toBeNull()
    configure({ META_WA_SIGNUP_CONFIG_ID: '456', META_APP_SECRET: '' })
    expect(facebookLoginClientConfig('whatsapp')).toBeNull()
    configure({ META_APP_SECRET: 's', META_APP_ID: 'my-app' })
    expect(facebookLoginClientConfig('whatsapp')).toBeNull()
    configure({ META_APP_ID: '123' })
    expect(facebookLoginClientConfig('pages')).toBeNull()
  })
})

describe('facebookLoginMissing', () => {
  it('names each missing server setting, never its value', () => {
    configure({ META_APP_ID: '', META_APP_SECRET: '', META_WA_SIGNUP_CONFIG_ID: '', META_PAGES_LOGIN_CONFIG_ID: '' })
    expect(facebookLoginMissing('whatsapp')).toEqual(['META_APP_ID', 'META_APP_SECRET', 'META_WA_SIGNUP_CONFIG_ID'])
    expect(facebookLoginMissing('pages')).toEqual(['META_APP_ID', 'META_APP_SECRET', 'META_PAGES_LOGIN_CONFIG_ID'])
  })

  it('flags malformed ids and is empty once configured', () => {
    configure({ META_APP_ID: 'my-app', META_APP_SECRET: 's', META_PAGES_LOGIN_CONFIG_ID: '789' })
    expect(facebookLoginMissing('pages')).toEqual(['META_APP_ID'])
    configure({ META_APP_ID: '123' })
    expect(facebookLoginMissing('pages')).toEqual([])
  })
})

describe('exchangeLoginCode', () => {
  it('posts the code with the first app secret in the body', async () => {
    configure({ META_APP_ID: '123', META_APP_SECRET: 'first, second' })
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ access_token: 'biz-token' }), { status: 200 }),
    )
    expect(await exchangeLoginCode('CODE123456', fetchImpl as unknown as typeof fetch)).toBe('biz-token')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://graph.facebook.com/v21.0/oauth/access_token')
    expect(url).not.toContain('first')
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      client_id: '123',
      client_secret: 'first',
      code: 'CODE123456',
    })
  })

  it("surfaces Meta's error message", async () => {
    configure({ META_APP_ID: '123', META_APP_SECRET: 's' })
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Code has expired' } }), { status: 400 }),
    )
    await expect(exchangeLoginCode('CODE123456', fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      'Code has expired',
    )
  })
})

describe('helpers', () => {
  it('generates 6-digit PINs', () => {
    for (let i = 0; i < 50; i++) expect(generateRegistrationPin()).toMatch(/^\d{6}$/)
  })

  it('accepts opaque codes and rejects junk', () => {
    expect(isPlausibleLoginCode('AQBx-_9.abcDEF')).toBe(true)
    expect(isPlausibleLoginCode('short')).toBe(false)
    expect(isPlausibleLoginCode('has spaces in it')).toBe(false)
    expect(isPlausibleLoginCode(42)).toBe(false)
  })
})

describe('extendUserToken', () => {
  it('requests a long-lived token with fb_exchange_token', async () => {
    vi.stubEnv('META_APP_ID', '123')
    vi.stubEnv('META_APP_SECRET', 'sec')
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ access_token: 'long' }), { status: 200 }),
    )
    const { extendUserToken } = await import('./facebook-login')
    expect(await extendUserToken('short', fetchImpl as unknown as typeof fetch)).toBe('long')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      client_id: '123',
      client_secret: 'sec',
      grant_type: 'fb_exchange_token',
      fb_exchange_token: 'short',
    })
  })
})
