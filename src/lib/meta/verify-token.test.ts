import { afterEach, describe, expect, it, vi } from 'vitest'

import { webhookVerifyToken } from './verify-token'

afterEach(() => vi.unstubAllEnvs())

describe('webhookVerifyToken', () => {
  it('uses META_WEBHOOK_VERIFY_TOKEN when set', () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '  explicit-token ')
    vi.stubEnv('META_APP_SECRET', 'secret-a')
    expect(webhookVerifyToken()).toBe('explicit-token')
  })

  it('derives a stable token from the first app secret otherwise', () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '')
    vi.stubEnv('META_APP_SECRET', 'secret-a, secret-old')
    const token = webhookVerifyToken()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(token).not.toContain('secret')
    expect(webhookVerifyToken()).toBe(token)
    vi.stubEnv('META_APP_SECRET', 'secret-a')
    expect(webhookVerifyToken()).toBe(token)
    vi.stubEnv('META_APP_SECRET', 'secret-b')
    expect(webhookVerifyToken()).not.toBe(token)
  })

  it('is null without either value', () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', '')
    vi.stubEnv('META_APP_SECRET', '')
    expect(webhookVerifyToken()).toBeNull()
  })
})
