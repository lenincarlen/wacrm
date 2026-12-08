import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  buildMetaMessages,
  loadSendConnection,
  MetaSendError,
  metaRecipientId,
  sendMetaMessages,
  sendMetaTypingOn,
  splitMetaText,
} from './meta-send'

describe('splitMetaText', () => {
  it('keeps short text whole', () => {
    expect(splitMetaText('  Hola  ', 10)).toEqual(['Hola'])
  })

  it('splits on paragraph, then word boundaries, never over the limit', () => {
    const text = 'Primer párrafo corto.\n\nSegundo párrafo bastante más largo que el anterior'
    const chunks = splitMetaText(text, 30)
    expect(chunks[0]).toBe('Primer párrafo corto.')
    expect(chunks.every((c) => c.length <= 30)).toBe(true)
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '))
  })

  it('hard-cuts a word longer than the limit', () => {
    expect(splitMetaText('a'.repeat(25), 10)).toEqual(['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)])
  })
})

describe('buildMetaMessages', () => {
  it('splits long Instagram text at 1000 chars and Messenger at 2000', () => {
    const text = 'palabra '.repeat(200) // 1600 chars
    expect(buildMetaMessages('instagram', { messageType: 'text', contentText: text })).toHaveLength(2)
    expect(buildMetaMessages('messenger', { messageType: 'text', contentText: text })).toHaveLength(1)
  })

  it('sends media as an attachment followed by its caption', () => {
    expect(
      buildMetaMessages('messenger', {
        messageType: 'image',
        mediaUrl: 'https://x/y.jpg',
        contentText: 'Tarifas',
      }),
    ).toEqual([
      { attachment: { type: 'image', payload: { url: 'https://x/y.jpg', is_reusable: false } } },
      { text: 'Tarifas' },
    ])
  })

  it('maps documents to file on Messenger and to a link on Instagram', () => {
    const params = { messageType: 'document', mediaUrl: 'https://x/a.pdf', contentText: 'Recibo' }
    expect(buildMetaMessages('messenger', params)[0]).toMatchObject({ attachment: { type: 'file' } })
    expect(buildMetaMessages('instagram', params)).toEqual([{ text: 'Recibo\nhttps://x/a.pdf' }])
  })

  it('flattens list rows into quick replies, joining header/body/footer and shortening titles', () => {
    const [msg] = buildMetaMessages('messenger', {
      messageType: 'interactive',
      interactivePayload: {
        kind: 'list',
        header: 'Locutorio',
        body: 'Elige una opción',
        footer: 'Responde con un toque',
        button_label: 'Ver',
        sections: [
          { title: 'A', rows: [{ id: 'r1', title: 'Envíos de dinero a Colombia' }] },
          { title: 'B', rows: [{ id: 'r2', title: 'Recargas' }] },
        ],
      },
    })
    expect(msg).toEqual({
      text: 'Locutorio\n\nElige una opción\n\nResponde con un toque',
      quick_replies: [
        { content_type: 'text', title: 'Envíos de dinero a…', payload: 'r1' },
        { content_type: 'text', title: 'Recargas', payload: 'r2' },
      ],
    })
  })

  it('rejects menus over 13 options and templates', () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, title: `Op ${i}` }))
    expect(() =>
      buildMetaMessages('instagram', {
        messageType: 'interactive',
        interactivePayload: { kind: 'list', body: 'x', button_label: 'Ver', sections: [{ rows }] },
      }),
    ).toThrow(/at most 13/)
    expect(() => buildMetaMessages('messenger', { messageType: 'template' })).toThrow(/WhatsApp/)
  })
})

function fetchReturning(...responses: Array<{ status?: number; json: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

describe('sendMetaMessages', () => {
  it('posts each part with the page token and returns the first mid', async () => {
    const { fetchImpl, calls } = fetchReturning({ json: { message_id: 'm_a' } }, { json: { message_id: 'm_b' } })
    const mid = await sendMetaMessages({
      channel: 'messenger',
      pageId: 'PAGE1',
      accessToken: 'tok',
      recipientId: 'PSID',
      messages: [{ text: 'uno' }, { text: 'dos' }],
      fetchImpl,
    })
    expect(mid).toBe('m_a')
    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/PAGE1/messages')
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      recipient: { id: 'PSID' },
      messaging_type: 'RESPONSE',
      message: { text: 'dos' },
    })
  })

  it('throws MetaSendError flagging the 24-hour window', async () => {
    const { fetchImpl } = fetchReturning({
      status: 400,
      json: { error: { message: 'outside window', code: 10, error_subcode: 2018278 } },
    })
    const err = await sendMetaMessages({
      channel: 'instagram',
      pageId: 'PAGE1',
      accessToken: 'tok',
      recipientId: 'IGSID',
      messages: [{ text: 'hola' }],
      fetchImpl,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(MetaSendError)
    expect(err.outsideWindow).toBe(true)
  })
})

describe('sendMetaTypingOn', () => {
  it('never throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fetchImpl } = fetchReturning({ status: 500, json: { error: { message: 'boom' } } })
    await expect(
      sendMetaTypingOn({ pageId: 'P', accessToken: 't', recipientId: 'R', fetchImpl }),
    ).resolves.toBeUndefined()
  })
})

describe('loadSendConnection', () => {
  function db(rows: unknown[]) {
    const filters: Array<[string, unknown]> = []
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => (filters.push([col, val]), builder),
      limit: async () => ({ data: rows, error: null }),
    }
    return { client: { from: () => builder } as unknown as SupabaseClient, filters }
  }

  it('uses the conversation connection when set', async () => {
    const { client, filters } = db([{ id: 'c1', page_id: 'P', access_token: 'x' }])
    expect(await loadSendConnection(client, 'acc', 'messenger', 'c1')).toMatchObject({ id: 'c1' })
    expect(filters).toContainEqual(['id', 'c1'])
    expect(filters).toContainEqual(['account_id', 'acc'])
  })

  it('refuses to guess between several pages', async () => {
    const { client } = db([{ id: 'c1' }, { id: 'c2' }])
    expect(await loadSendConnection(client, 'acc', 'messenger', null)).toBeNull()
  })
})

describe('metaRecipientId', () => {
  it('picks the id for the channel', () => {
    const contact = { messenger_psid: 'PSID', instagram_igsid: 'IGSID' }
    expect(metaRecipientId('messenger', contact)).toBe('PSID')
    expect(metaRecipientId('instagram', contact)).toBe('IGSID')
    expect(metaRecipientId('instagram', { instagram_igsid: ' ' })).toBeNull()
  })
})
