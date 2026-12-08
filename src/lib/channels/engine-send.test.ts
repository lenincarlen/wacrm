import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `dec(${v})` }))

import { engineSendChannelText, showChannelTyping } from './engine-send'

function fakeDb(conversation: Record<string, unknown> | null) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = []
  const updates: Array<{ table: string; patch: Record<string, unknown> }> = []
  const client = {
    from(table: string) {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => ({ data: conversation, error: null }),
        limit: async () => ({
          data: [{ id: 'conn-1', page_id: 'PAGE1', access_token: 'enc' }],
          error: null,
        }),
        insert: async (row: Record<string, unknown>) => {
          inserts.push({ table, row })
          return { error: null }
        },
        update: (patch: Record<string, unknown>) => {
          updates.push({ table, patch })
          return b
        },
        then: (resolve: (r: { error: null }) => unknown) => resolve({ error: null }),
      }
      return b
    },
  } as unknown as SupabaseClient
  return { client, inserts, updates }
}

const CONV = {
  id: 'conv-1',
  channel: 'messenger',
  channel_connection_id: 'conn-1',
  contact: { id: 'c-1', messenger_psid: 'PSID', instagram_igsid: null },
}

function okFetch() {
  const bodies: unknown[] = []
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ message_id: 'm_bot' }), { status: 200 })
  }) as unknown as typeof fetch
  return { fetchImpl, bodies }
}

describe('engineSendChannelText', () => {
  it('sends through the page and stores a bot row', async () => {
    const { client, inserts, updates } = fakeDb(CONV)
    const { fetchImpl, bodies } = okFetch()

    const result = await engineSendChannelText({
      db: client,
      accountId: 'acc-1',
      conversationId: 'conv-1',
      text: '¡Hola! ¿En qué te ayudo?',
      aiGenerated: true,
      fetchImpl,
    })

    expect(result).toEqual({ message_id: 'm_bot' })
    expect(bodies).toEqual([
      {
        recipient: { id: 'PSID' },
        messaging_type: 'RESPONSE',
        message: { text: '¡Hola! ¿En qué te ayudo?' },
      },
    ])
    expect(inserts).toEqual([
      {
        table: 'messages',
        row: expect.objectContaining({
          conversation_id: 'conv-1',
          sender_type: 'bot',
          message_id: 'm_bot',
          ai_generated: true,
        }),
      },
    ])
    expect(updates[0]).toMatchObject({
      table: 'conversations',
      patch: { last_message_text: '¡Hola! ¿En qué te ayudo?' },
    })
  })

  it('refuses WhatsApp conversations and unknown ones', async () => {
    const { fetchImpl } = okFetch()
    await expect(
      engineSendChannelText({
        db: fakeDb({ ...CONV, channel: 'whatsapp' }).client,
        accountId: 'acc-1',
        conversationId: 'conv-1',
        text: 'x',
        fetchImpl,
      }),
    ).rejects.toThrow(/Not a Messenger/)
    await expect(
      engineSendChannelText({
        db: fakeDb(null).client,
        accountId: 'acc-1',
        conversationId: 'conv-1',
        text: 'x',
        fetchImpl,
      }),
    ).rejects.toThrow(/not found/)
  })
})

describe('showChannelTyping', () => {
  it('sends typing_on and swallows failures', async () => {
    const { fetchImpl, bodies } = okFetch()
    await showChannelTyping(fakeDb(CONV).client, 'acc-1', 'conv-1', fetchImpl)
    expect(bodies).toEqual([{ recipient: { id: 'PSID' }, sender_action: 'typing_on' }])

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(showChannelTyping(fakeDb(null).client, 'acc-1', 'conv-1', fetchImpl)).resolves.toBeUndefined()
  })
})
