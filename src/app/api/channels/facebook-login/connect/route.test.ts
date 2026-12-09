import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  save: vi.fn(),
  webhooks: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ accountId: 'acc-1', userId: 'user-1' })),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 403 })),
}))
vi.mock('@/lib/channels/admin-client', () => ({ supabaseAdmin: () => ({ fake: 'db' }) }))
vi.mock('@/lib/channels/save-connection', () => ({ saveChannelConnection: h.save }))
vi.mock('@/lib/meta/app-webhooks', () => ({ ensureAppWebhooks: h.webhooks }))

import { sealPageSelection } from '@/lib/channels/facebook-pages'
import { POST } from './route'

const PAGE = { id: '111', name: 'El Paisa', accessToken: 'page-tok', instagram: { id: '1784', username: 'elpaisa' } }

function post(body: unknown) {
  return new Request('http://localhost/api/channels/facebook-login/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  h.save.mockReset().mockResolvedValue({ ok: true, created: true, connection: {}, subscribed: true })
  h.webhooks.mockReset().mockResolvedValue({ page: 'ok', instagram: 'ok' })
})

describe('/api/channels/facebook-login/connect', () => {
  it('connects each chosen channel with the sealed page token', async () => {
    const selection = sealPageSelection('acc-1', [PAGE])
    const res = await POST(
      post({
        selection,
        choices: [
          { page_id: '111', channel: 'messenger' },
          { page_id: '111', channel: 'instagram' },
          { page_id: '111', channel: 'instagram' },
          { page_id: '999', channel: 'messenger' },
        ],
      }),
    )
    expect(await res.json()).toEqual({
      results: [
        { page_id: '111', channel: 'messenger', ok: true, subscribed: true },
        { page_id: '111', channel: 'instagram', ok: true, subscribed: true },
        { page_id: '999', channel: 'messenger', ok: false, error: 'unknown_page' },
      ],
      app_webhooks: { page: 'ok', instagram: 'ok' },
    })
    expect(h.webhooks).toHaveBeenCalledWith(['page', 'instagram', 'page'])
    expect(h.save).toHaveBeenCalledTimes(2)
    expect(h.save).toHaveBeenCalledWith(
      { fake: 'db' },
      { accountId: 'acc-1', userId: 'user-1' },
      { channel: 'instagram', page: PAGE, accessToken: 'page-tok' },
    )
  })

  it('reports per-choice save errors', async () => {
    h.save.mockResolvedValue({ ok: false, error: 'already_connected_elsewhere', status: 409 })
    const res = await POST(
      post({ selection: sealPageSelection('acc-1', [PAGE]), choices: [{ page_id: '111', channel: 'messenger' }] }),
    )
    expect((await res.json()).results[0]).toMatchObject({ ok: false, error: 'already_connected_elsewhere' })
  })

  it("refuses another account's or expired selections and bad choices", async () => {
    const foreign = sealPageSelection('acc-2', [PAGE])
    expect(await (await POST(post({ selection: foreign, choices: [{ page_id: '111', channel: 'messenger' }] }))).json()).toEqual({
      error: 'selection_expired',
    })
    const old = sealPageSelection('acc-1', [PAGE], Date.now() - 11 * 60 * 1000)
    expect((await POST(post({ selection: old, choices: [{ page_id: '111', channel: 'messenger' }] }))).status).toBe(400)
    const ok = sealPageSelection('acc-1', [PAGE])
    expect(await (await POST(post({ selection: ok, choices: [{ page_id: '111', channel: 'whatsapp' }] }))).json()).toEqual({
      error: 'invalid_choices',
    })
    expect(h.save).not.toHaveBeenCalled()
  })
})
