import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  enabled: true,
  exchange: vi.fn(async () => 'short'),
  extend: vi.fn(async () => 'long'),
  list: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ accountId: 'acc-1', userId: 'user-1' })),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 403 })),
}))

vi.mock('@/lib/meta/facebook-login', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  facebookLoginClientConfig: () =>
    h.enabled ? { appId: '123', configId: '789', graphVersion: 'v21.0' } : null,
  exchangeLoginCode: h.exchange,
  extendUserToken: h.extend,
}))

vi.mock('@/lib/channels/facebook-pages', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listManagedPages: h.list,
}))

import { openPageSelection } from '@/lib/channels/facebook-pages'
import { GET, POST } from './route'

function post(body: unknown) {
  return new Request('http://localhost/api/channels/facebook-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.enabled = true
  h.list.mockReset().mockResolvedValue([
    { id: '111', name: 'El Paisa', accessToken: 'page-tok', instagram: { id: '1784', username: 'elpaisa' } },
  ])
})

describe('/api/channels/facebook-login', () => {
  it('GET exposes the pages login config', async () => {
    expect(await (await GET()).json()).toEqual({
      enabled: true,
      appId: '123',
      configId: '789',
      graphVersion: 'v21.0',
    })
  })

  it('lists granted pages without tokens, with a sealed selection', async () => {
    const res = await POST(post({ code: 'AQB-code-123' }))
    const json = await res.json()
    expect(h.extend).toHaveBeenCalledWith('short')
    expect(h.list).toHaveBeenCalledWith('long')
    expect(json.pages).toEqual([
      { id: '111', name: 'El Paisa', instagram: { id: '1784', username: 'elpaisa' } },
    ])
    expect(JSON.stringify(json)).not.toContain('page-tok')
    expect(openPageSelection(json.selection, 'acc-1')?.[0].accessToken).toBe('page-tok')
  })

  it('keeps a system-user token that cannot be extended', async () => {
    h.extend.mockRejectedValueOnce(new Error('Invalid OAuth access token'))
    const res = await POST(post({ code: 'AQB-code-123' }))
    expect(res.status).toBe(200)
    expect(h.list).toHaveBeenCalledWith('short')
    expect((await res.json()).pages).toHaveLength(1)
  })

  it('reports failures without details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.list.mockRejectedValueOnce(new Error('Invalid OAuth token'))
    expect(await (await POST(post({ code: 'AQB-code-123' }))).json()).toEqual({
      error: 'code_exchange_failed',
    })
    expect((await POST(post({ code: 'x' }))).status).toBe(400)
    h.enabled = false
    expect(await (await POST(post({ code: 'AQB-code-123' }))).json()).toEqual({
      error: 'not_configured',
    })
  })
})
