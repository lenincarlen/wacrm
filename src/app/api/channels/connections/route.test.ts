import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  existing: null as Record<string, unknown> | null,
  inserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  page: { id: '111', name: 'El Paisa', instagram: { id: '1784', username: 'elpaisa' } } as unknown,
  subscribed: true,
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async (min: string) => {
    if (min === 'admin' && h.role !== 'admin') throw new Error('forbidden')
    return { accountId: 'acc-1', userId: 'user-1' }
  }),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 403 })),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: (v: string) => `enc(${v})` }))

vi.mock('@/lib/channels/connect', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  inspectPage: vi.fn(async () => h.page),
  subscribePageToApp: vi.fn(async () => h.subscribed),
}))

vi.mock('@/lib/channels/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        order: async () => ({ data: [{ id: 'c1', channel: 'messenger' }], error: null }),
        maybeSingle: async () => ({ data: h.existing, error: null }),
        insert: (row: Record<string, unknown>) => (h.inserted.push(row), b),
        update: (row: Record<string, unknown>) => (h.updated.push(row), b),
        single: async () => ({ data: { id: 'c-new' }, error: null }),
      }
      return b
    },
  }),
}))

import { GET, POST } from './route'

const TOKEN = 'EAAG' + 'x'.repeat(40)

function post(body: unknown) {
  return new Request('http://localhost/api/channels/connections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.role = 'admin'
  h.existing = null
  h.inserted = []
  h.updated = []
  h.page = { id: '111', name: 'El Paisa', instagram: { id: '1784', username: 'elpaisa' } }
  h.subscribed = true
})

describe('/api/channels/connections', () => {
  it('lists connections without tokens', async () => {
    const res = await GET()
    expect(await res.json()).toEqual({ connections: [{ id: 'c1', channel: 'messenger' }] })
  })

  it('connects Instagram through the page, storing the token encrypted', async () => {
    const res = await POST(post({ channel: 'instagram', page_id: '1112223334', access_token: TOKEN }))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ connection: { id: 'c-new' }, subscribed: true })
    expect(h.inserted[0]).toMatchObject({
      account_id: 'acc-1',
      user_id: 'user-1',
      channel: 'instagram',
      page_id: '111',
      instagram_account_id: '1784',
      instagram_username: 'elpaisa',
      access_token: `enc(${TOKEN})`,
    })
  })

  it('refreshes an existing connection of the same account', async () => {
    h.existing = { id: 'c-old', account_id: 'acc-1' }
    const res = await POST(post({ channel: 'messenger', page_id: '1112223334', access_token: TOKEN }))
    expect(res.status).toBe(200)
    expect(h.inserted).toHaveLength(0)
    expect(h.updated[0]).toMatchObject({ page_name: 'El Paisa', instagram_account_id: null })
  })

  it('refuses a page connected to another account', async () => {
    h.existing = { id: 'c-x', account_id: 'other' }
    const res = await POST(post({ channel: 'messenger', page_id: '1112223334', access_token: TOKEN }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'already_connected_elsewhere' })
  })

  it('validates input, token and the Instagram link', async () => {
    expect((await POST(post({ channel: 'messenger', page_id: 'abc', access_token: TOKEN }))).status).toBe(400)

    h.page = null
    const bad = await POST(post({ channel: 'messenger', page_id: '1112223334', access_token: TOKEN }))
    expect(await bad.json()).toEqual({ error: 'invalid_token' })

    h.page = { id: '111', name: 'X', instagram: null }
    const noIg = await POST(post({ channel: 'instagram', page_id: '1112223334', access_token: TOKEN }))
    expect(await noIg.json()).toEqual({ error: 'no_instagram_account' })
    expect(h.inserted).toHaveLength(0)
  })

  it('requires admin to connect', async () => {
    h.role = 'agent'
    const res = await POST(post({ channel: 'messenger', page_id: '1112223334', access_token: TOKEN }))
    expect(res.status).toBe(403)
  })
})
