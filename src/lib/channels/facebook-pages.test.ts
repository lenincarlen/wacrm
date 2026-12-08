import { describe, expect, it, vi } from 'vitest'

import {
  listManagedPages,
  openPageSelection,
  sealPageSelection,
  SELECTION_TTL_MS,
  toPublicPages,
} from './facebook-pages'

const PAGES = [
  { id: '111', name: 'El Paisa', accessToken: 'page-tok-1', instagram: { id: '1784', username: 'elpaisa' } },
  { id: '222', name: 'Otra', accessToken: 'page-tok-2', instagram: null },
]

describe('listManagedPages', () => {
  it('reads pages with tokens and Instagram, following Graph paging only', async () => {
    const next = 'https://graph.facebook.com/v21.0/me/accounts?after=X'
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: '111',
                name: 'El Paisa',
                access_token: 'page-tok-1',
                instagram_business_account: { id: '1784', username: 'elpaisa' },
              },
              { id: 'no-token' },
            ],
            paging: { next },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: '222', name: 'Otra', access_token: 'page-tok-2' }],
            paging: { next: 'https://evil.example/steal' },
          }),
        ),
      )

    const pages = await listManagedPages('user-tok', fetchImpl as unknown as typeof fetch)
    expect(pages).toEqual(PAGES)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[1][0]).toBe(next)
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer user-tok')
  })

  it("throws Meta's error", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: 'Invalid OAuth token' } }), { status: 400 }),
    )
    await expect(listManagedPages('bad', fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      'Invalid OAuth token',
    )
  })
})

describe('page selection sealing', () => {
  it('drops tokens from the public view', () => {
    expect(JSON.stringify(toPublicPages(PAGES))).not.toContain('page-tok')
  })

  it('round-trips for the same account within the TTL, hiding tokens', () => {
    const sealed = sealPageSelection('acc-1', PAGES, 1_000)
    expect(sealed).not.toContain('page-tok')
    expect(openPageSelection(sealed, 'acc-1', 1_000 + SELECTION_TTL_MS - 1)).toEqual(PAGES)
  })

  it('rejects another account, expiry and tampering', () => {
    const sealed = sealPageSelection('acc-1', PAGES, 1_000)
    expect(openPageSelection(sealed, 'acc-2', 1_000)).toBeNull()
    expect(openPageSelection(sealed, 'acc-1', 1_000 + SELECTION_TTL_MS + 1)).toBeNull()
    const flipped = sealed.slice(0, -2) + (sealed.endsWith('a') ? 'bb' : 'aa')
    expect(openPageSelection(flipped, 'acc-1', 1_000)).toBeNull()
    expect(openPageSelection(42, 'acc-1')).toBeNull()
  })
})
