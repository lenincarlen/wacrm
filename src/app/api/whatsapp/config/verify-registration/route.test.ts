import { beforeEach, describe, expect, it, vi } from 'vitest'

const ensureAppWebhooks = vi.fn()
const configUpdates: Record<string, unknown>[] = []
let phoneInfo: Record<string, unknown> = {}

let STORED: Record<string, unknown>
const BASE = {
  phone_number_id: '111',
  waba_id: '222',
  access_token: 'enc',
  registered_at: '2026-12-01T00:00:00Z',
  status: 'connected',
}

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq']) b[m] = vi.fn(() => b)
  b.update = vi.fn((patch: Record<string, unknown>) => {
    if (table === 'whatsapp_config') configUpdates.push(patch)
    return b
  })
  b.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null })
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
  verifyPhoneNumber: vi.fn(async () => phoneInfo),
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
  beforeEach(() => {
    ensureAppWebhooks.mockReset()
    ensureAppWebhooks.mockResolvedValue({ whatsapp: 'ok' })
    STORED = { ...BASE }
    phoneInfo = {}
    configUpdates.length = 0
  })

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

  it('records a number already on the Cloud API as registered', async () => {
    STORED = { ...BASE, registered_at: null }
    phoneInfo = { platform_type: 'CLOUD_API' }
    const json = await (await GET()).json()
    expect(configUpdates).toHaveLength(1)
    expect(configUpdates[0].registered_at).toEqual(expect.any(String))
    expect(json.checks.locally_marked_registered).toBe(true)
    expect(json.platform_type).toBe('CLOUD_API')
    expect(json.live).toBe(true)
  })

  it('leaves an unregistered number alone when Meta does not report the Cloud API', async () => {
    STORED = { ...BASE, registered_at: null }
    phoneInfo = { platform_type: 'NOT_APPLICABLE' }
    const json = await (await GET()).json()
    expect(configUpdates).toHaveLength(0)
    expect(json.live).toBe(false)
  })

  it('flips a live but disconnected config back to connected', async () => {
    STORED = { ...BASE, status: 'disconnected', last_registration_error: 'old' }
    const json = await (await GET()).json()
    expect(json.live).toBe(true)
    expect(configUpdates).toEqual([{ status: 'connected', last_registration_error: null }])
    expect(json.last_registration_error).toBeNull()
  })

  it('does not touch the status when the check is not live', async () => {
    STORED = { ...BASE, status: 'disconnected', registered_at: null }
    await GET()
    expect(configUpdates).toHaveLength(0)
  })
})
