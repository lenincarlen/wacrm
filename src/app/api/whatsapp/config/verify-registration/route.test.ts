import { beforeEach, describe, expect, it, vi } from 'vitest'

const ensureAppWebhooks = vi.fn()

const STORED = {
  phone_number_id: '111',
  waba_id: '222',
  access_token: 'enc',
  registered_at: '2026-12-01T00:00:00Z',
}

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq']) b[m] = vi.fn(() => b)
  b.maybeSingle = vi.fn(async () =>
    table === 'profiles'
      ? { data: { account_id: 'acct-1' }, error: null }
      : { data: STORED, error: null },
  )
  return b
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'u1' } }, error: null })) },
    from: vi.fn((table: string) => builder(table)),
  })),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: vi.fn(() => 'token') }))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  verifyPhoneNumber: vi.fn(async () => ({})),
  getSubscribedApps: vi.fn(async () => [{ id: 'app' }]),
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(() => ({ success: true })),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { whatsappAdmin: {} },
}))
vi.mock('@/lib/meta/app-webhooks', () => ({
  ensureAppWebhooks: (...args: unknown[]) => ensureAppWebhooks(...args),
}))

import { GET } from './route'

describe('GET /api/whatsapp/config/verify-registration', () => {
  beforeEach(() => ensureAppWebhooks.mockReset())

  it('re-registers the app WhatsApp webhook and reports it', async () => {
    ensureAppWebhooks.mockResolvedValue({ whatsapp: 'ok' })
    const json = await (await GET()).json()
    expect(ensureAppWebhooks).toHaveBeenCalledWith(['whatsapp'])
    expect(json.checks.app_webhook).toBe('ok')
    expect(json.errors).toEqual([])
    expect(json.live).toBe(true)
  })

  it('adds an error when the app webhook registration fails', async () => {
    ensureAppWebhooks.mockResolvedValue({ whatsapp: 'failed' })
    const json = await (await GET()).json()
    expect(json.checks.app_webhook).toBe('failed')
    expect(json.errors).toHaveLength(1)
  })
})
