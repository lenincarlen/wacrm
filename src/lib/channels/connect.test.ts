import { describe, expect, it, vi } from 'vitest'

import { inspectPage, parseConnectInput, subscribePageToApp } from './connect'

const TOKEN = 'EAAG' + 'x'.repeat(40)

describe('parseConnectInput', () => {
  it('accepts a Messenger or Instagram page id + token, trimmed', () => {
    expect(parseConnectInput({ channel: 'instagram', page_id: ' 1234567890 ', access_token: ` ${TOKEN} ` })).toEqual({
      ok: true,
      value: { channel: 'instagram', pageId: '1234567890', accessToken: TOKEN },
    })
  })

  it('rejects WhatsApp, non-numeric page ids and missing tokens', () => {
    expect(parseConnectInput({ channel: 'whatsapp', page_id: '12345', access_token: TOKEN })).toEqual({
      ok: false,
      error: 'invalid_channel',
    })
    expect(parseConnectInput({ channel: 'messenger', page_id: 'mi-pagina', access_token: TOKEN })).toEqual({
      ok: false,
      error: 'invalid_page_id',
    })
    expect(parseConnectInput({ channel: 'messenger', page_id: '12345', access_token: 'short' })).toEqual({
      ok: false,
      error: 'missing_token',
    })
    expect(parseConnectInput(null)).toMatchObject({ ok: false })
  })
})

function respond(status: number, json: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(json), { status })) as unknown as typeof fetch
}

describe('inspectPage', () => {
  it('returns the page and its linked Instagram account', async () => {
    const fetchImpl = respond(200, {
      id: '111',
      name: 'El Paisa',
      instagram_business_account: { id: '1784', username: 'elpaisa' },
    })
    expect(await inspectPage({ pageId: '111', accessToken: TOKEN, fetchImpl })).toEqual({
      id: '111',
      name: 'El Paisa',
      instagram: { id: '1784', username: 'elpaisa' },
    })
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toContain('/111?fields=')
    expect(String(url)).not.toContain(TOKEN)
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('returns null when Meta rejects the token', async () => {
    expect(
      await inspectPage({ pageId: '111', accessToken: TOKEN, fetchImpl: respond(400, { error: { code: 190 } }) }),
    ).toBeNull()
  })

  it('reports no Instagram when the page has none linked', async () => {
    const page = await inspectPage({ pageId: '111', accessToken: TOKEN, fetchImpl: respond(200, { id: '111' }) })
    expect(page).toEqual({ id: '111', name: null, instagram: null })
  })
})

describe('subscribePageToApp', () => {
  it('subscribes the messaging fields', async () => {
    const fetchImpl = respond(200, { success: true })
    expect(await subscribePageToApp({ pageId: '111', accessToken: TOKEN, fetchImpl })).toBe(true)
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toContain('/111/subscribed_apps')
    expect(JSON.parse(init.body)).toEqual({
      subscribed_fields: 'messages,messaging_postbacks,message_reads,message_deliveries',
    })
  })

  it('returns false instead of throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network')
    }) as unknown as typeof fetch
    expect(await subscribePageToApp({ pageId: '111', accessToken: TOKEN, fetchImpl })).toBe(false)
  })
})
