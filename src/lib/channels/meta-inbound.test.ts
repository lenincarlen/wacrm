import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { processMetaWebhookEvents, type MetaInboundDeps } from './meta-inbound'
import { parseMetaWebhook } from './meta-webhook'

// ------------------------------------------------------------------
// Minimal in-memory stand-in for the slice of postgrest-js used by
// meta-inbound, enforcing the unique indexes that matter here.
// ------------------------------------------------------------------
type Row = Record<string, unknown>

const UNIQUE: Record<string, string[][]> = {
  contacts: [['account_id', 'messenger_psid'], ['account_id', 'instagram_igsid']],
  conversations: [['account_id', 'contact_id', 'channel']],
  messages: [['conversation_id', 'message_id']],
}

function fakeDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    channel_connections: [],
    contacts: [],
    conversations: [],
    messages: [],
    ...structuredClone(seed),
  }
  const rpcCalls: { fn: string; args: Row }[] = []
  let seq = 0

  const violates = (table: string, row: Row) =>
    (UNIQUE[table] ?? []).some((cols) =>
      cols.every((c) => row[c] != null) &&
      tables[table].some((r) => cols.every((c) => r[c] === row[c])),
    )

  function from(table: string) {
    tables[table] ??= []
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'upsert' | 'update' = 'select'
    let payload: Row | null = null
    let ignoreDuplicates = false
    let limit = Infinity
    let order: { col: string; asc: boolean } | null = null
    let mode: 'many' | 'single' | 'maybeSingle' = 'many'

    const run = () => {
      if (op === 'insert' || op === 'upsert') {
        const row = { id: `${table}-${++seq}`, created_at: new Date(seq).toISOString(), ...payload }
        if (violates(table, row)) {
          if (op === 'upsert' && ignoreDuplicates) return { data: [], error: null }
          return { data: null, error: { code: '23505', message: 'duplicate key' } }
        }
        tables[table].push(row)
        return { data: mode === 'many' ? [row] : row, error: null }
      }
      let rows = tables[table].filter((r) => filters.every((f) => f(r)))
      if (op === 'update') {
        rows.forEach((r) => Object.assign(r, payload))
        return { data: rows, error: null }
      }
      if (order) {
        const { col, asc } = order
        rows = [...rows].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1))
      }
      rows = rows.slice(0, limit)
      if (mode === 'many') return { data: rows, error: null }
      if (rows.length > 1) return { data: null, error: { message: 'multiple rows' } }
      if (mode === 'single' && rows.length === 0) return { data: null, error: { message: 'no rows' } }
      return { data: rows[0] ?? null, error: null }
    }

    const b = {
      select: () => b,
      insert: (row: Row) => ((op = 'insert'), (payload = row), b),
      upsert: (row: Row, opts?: { ignoreDuplicates?: boolean }) => (
        (op = 'upsert'), (payload = row), (ignoreDuplicates = !!opts?.ignoreDuplicates), b
      ),
      update: (patch: Row) => ((op = 'update'), (payload = patch), b),
      eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), b),
      is: (col: string, val: unknown) => (filters.push((r) => (r[col] ?? null) === val), b),
      in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), b),
      lte: (col: string, val: string) => (filters.push((r) => String(r[col]) <= val), b),
      order: (col: string, o?: { ascending?: boolean }) => ((order = { col, asc: o?.ascending !== false }), b),
      limit: (n: number) => ((limit = n), b),
      single: () => ((mode = 'single'), b),
      maybeSingle: () => ((mode = 'maybeSingle'), b),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    }
    return b
  }

  const db = {
    from,
    rpc: async (fn: string, args: Row) => {
      rpcCalls.push({ fn, args })
      return { data: null, error: null }
    },
  } as unknown as SupabaseClient

  return { db, tables, rpcCalls }
}

const CONNECTIONS: Row[] = [
  {
    id: 'conn-m',
    account_id: 'acc-1',
    user_id: 'owner-1',
    channel: 'messenger',
    page_id: 'PAGE_1',
    instagram_account_id: null,
    access_token: 'enc:page-token',
    status: 'connected',
  },
  {
    id: 'conn-ig',
    account_id: 'acc-1',
    user_id: 'owner-1',
    channel: 'instagram',
    page_id: 'PAGE_1',
    instagram_account_id: 'IG_1',
    access_token: 'enc:page-token',
    status: 'connected',
  },
]

function makeDeps(db: SupabaseClient, overrides: Partial<MetaInboundDeps> = {}) {
  const deps = {
    db,
    decryptToken: vi.fn((s: string) => s.replace(/^enc:/, '')),
    fetchProfile: vi.fn(async () => ({ name: 'Ana Pérez', username: null })),
    dispatchEvent: vi.fn(async () => {}),
    onMessageStored: vi.fn(async () => {}),
    ...overrides,
  }
  return deps
}

function messengerText(mid: string, text: string, psid = 'PSID_1', ts = 1765000000000) {
  return parseMetaWebhook({
    object: 'page',
    entry: [{ id: 'PAGE_1', messaging: [{ sender: { id: psid }, recipient: { id: 'PAGE_1' }, timestamp: ts, message: { mid, text } }] }],
  })
}

describe('processMetaWebhookEvents', () => {
  it('creates contact, conversation and message for a new Messenger sender', async () => {
    const { db, tables, rpcCalls } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db)

    await processMetaWebhookEvents(messengerText('m_1', 'Hola'), deps)

    expect(tables.contacts).toHaveLength(1)
    expect(tables.contacts[0]).toMatchObject({
      account_id: 'acc-1',
      user_id: 'owner-1',
      phone: '',
      name: 'Ana Pérez',
      messenger_psid: 'PSID_1',
    })
    expect(deps.fetchProfile).toHaveBeenCalledWith({
      channel: 'messenger',
      userId: 'PSID_1',
      accessToken: 'page-token',
    })

    expect(tables.conversations).toHaveLength(1)
    expect(tables.conversations[0]).toMatchObject({
      channel: 'messenger',
      contact_id: tables.contacts[0].id,
      channel_connection_id: 'conn-m',
    })

    expect(tables.messages).toHaveLength(1)
    expect(tables.messages[0]).toMatchObject({
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'Hola',
      message_id: 'm_1',
      status: 'delivered',
      created_at: new Date(1765000000000).toISOString(),
    })

    expect(rpcCalls).toEqual([
      {
        fn: 'bump_conversation_on_inbound',
        args: { p_conversation_id: tables.conversations[0].id, p_last_message_text: 'Hola' },
      },
    ])
    expect(tables.conversations[0].first_inbound_at).toBe(new Date(1765000000000).toISOString())

    const events = vi.mocked(deps.dispatchEvent).mock.calls.map((c) => c[2])
    expect(events).toEqual(['conversation.created', 'message.received'])
    expect(deps.onMessageStored).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        channel: 'messenger',
        mid: 'm_1',
        text: 'Hola',
        interactiveReplyId: null,
      }),
    )
  })

  it('treats a replayed delivery as a no-op', async () => {
    const { db, tables, rpcCalls } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db)
    const batch = messengerText('m_1', 'Hola')

    await processMetaWebhookEvents(batch, deps)
    await processMetaWebhookEvents(batch, deps)

    expect(tables.messages).toHaveLength(1)
    expect(rpcCalls).toHaveLength(1)
    expect(deps.onMessageStored).toHaveBeenCalledTimes(1)
    expect(deps.dispatchEvent).toHaveBeenCalledTimes(2)
  })

  it('reuses the contact and conversation for the next message', async () => {
    const { db, tables } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db)

    await processMetaWebhookEvents(messengerText('m_1', 'Hola'), deps)
    await processMetaWebhookEvents(messengerText('m_2', 'Quiero enviar dinero'), deps)

    expect(tables.contacts).toHaveLength(1)
    expect(tables.conversations).toHaveLength(1)
    expect(tables.messages).toHaveLength(2)
    expect(deps.fetchProfile).toHaveBeenCalledTimes(1)
  })

  it('keeps Instagram and Messenger threads apart, with Instagram identities', async () => {
    const { db, tables } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db, {
      fetchProfile: vi.fn(async () => ({ name: null, username: 'ana.p' })),
    })

    await processMetaWebhookEvents(messengerText('m_1', 'Hola'), deps)
    await processMetaWebhookEvents(
      parseMetaWebhook({
        object: 'instagram',
        entry: [{ id: 'IG_1', messaging: [{ sender: { id: 'IGSID_1' }, recipient: { id: 'IG_1' }, timestamp: 1, message: { mid: 'ig_1', text: 'hey' } }] }],
      }),
      deps,
    )

    const ig = tables.contacts.find((c) => c.instagram_igsid === 'IGSID_1')
    expect(ig).toMatchObject({ name: '@ana.p', instagram_username: 'ana.p', phone: '' })
    expect(tables.conversations.map((c) => c.channel).sort()).toEqual(['instagram', 'messenger'])
  })

  it('falls back to a generated name when the profile lookup fails', async () => {
    const { db, tables } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db, {
      fetchProfile: vi.fn(async () => {
        throw new Error('permission denied')
      }),
    })

    await processMetaWebhookEvents(messengerText('m_1', 'Hola', 'PSID_98765'), deps)

    expect(tables.contacts[0].name).toBe('Messenger 8765')
    expect(tables.messages).toHaveLength(1)
  })

  it('skips messages for a page that is not connected', async () => {
    const { db, tables } = fakeDb({
      channel_connections: [{ ...CONNECTIONS[0], status: 'disconnected' }],
    })
    const deps = makeDeps(db)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await processMetaWebhookEvents(messengerText('m_1', 'Hola'), deps)

    expect(tables.contacts).toHaveLength(0)
    expect(tables.messages).toHaveLength(0)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('stores a tapped button as an interactive reply', async () => {
    const { db, tables } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db)

    await processMetaWebhookEvents(
      parseMetaWebhook({
        object: 'page',
        entry: [{ id: 'PAGE_1', messaging: [{ sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_1' }, timestamp: 7, postback: { title: 'Ver tasas', payload: 'TASAS' } }] }],
      }),
      deps,
    )

    expect(tables.messages[0]).toMatchObject({
      content_type: 'interactive',
      content_text: 'Ver tasas',
      interactive_reply_id: 'TASAS',
      message_id: 'postback:PSID_1:7',
    })
    expect(deps.onMessageStored).toHaveBeenCalledWith(
      expect.objectContaining({ interactiveReplyId: 'TASAS' }),
    )
  })

  it('reopens a closed conversation when the customer writes again', async () => {
    const { db, tables } = fakeDb({
      channel_connections: CONNECTIONS,
      contacts: [{ id: 'c-1', account_id: 'acc-1', messenger_psid: 'PSID_1', name: 'Ana', phone: '' }],
      conversations: [
        { id: 'conv-1', account_id: 'acc-1', contact_id: 'c-1', channel: 'messenger', status: 'closed', created_at: '2026-01-01' },
      ],
    })
    const deps = makeDeps(db)

    await processMetaWebhookEvents(messengerText('m_9', 'Sigo esperando'), deps)

    expect(tables.conversations[0].status).toBe('open')
    // Pre-063 thread gets linked to the page it arrived through.
    expect(tables.conversations[0].channel_connection_id).toBe('conn-m')
    expect(tables.messages[0].conversation_id).toBe('conv-1')
    expect(deps.fetchProfile).not.toHaveBeenCalled()
  })

  it('applies Messenger read watermarks and Instagram delivery mids to our messages only', async () => {
    const { db, tables } = fakeDb({
      channel_connections: CONNECTIONS,
      contacts: [
        { id: 'c-1', account_id: 'acc-1', messenger_psid: 'PSID_1', phone: '' },
        { id: 'c-2', account_id: 'acc-1', instagram_igsid: 'IGSID_1', phone: '' },
      ],
      conversations: [
        { id: 'conv-m', account_id: 'acc-1', contact_id: 'c-1', channel: 'messenger', created_at: '1' },
        { id: 'conv-ig', account_id: 'acc-1', contact_id: 'c-2', channel: 'instagram', created_at: '1' },
      ],
      messages: [
        { id: 'a', conversation_id: 'conv-m', sender_type: 'agent', status: 'sent', message_id: 'm_a', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'b', conversation_id: 'conv-m', sender_type: 'bot', status: 'delivered', message_id: 'm_b', created_at: '2026-01-01T00:00:01.000Z' },
        { id: 'late', conversation_id: 'conv-m', sender_type: 'agent', status: 'sent', message_id: 'm_late', created_at: '2026-01-02T00:00:00.000Z' },
        { id: 'cust', conversation_id: 'conv-m', sender_type: 'customer', status: 'delivered', message_id: 'm_c', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'ig', conversation_id: 'conv-ig', sender_type: 'agent', status: 'sent', message_id: 'm_ig', created_at: '2026-01-01T00:00:00.000Z' },
        { id: 'failed', conversation_id: 'conv-ig', sender_type: 'agent', status: 'failed', message_id: 'm_f', created_at: '2026-01-01T00:00:00.000Z' },
      ],
    })
    const deps = makeDeps(db)
    const watermark = Date.parse('2026-01-01T12:00:00.000Z')

    await processMetaWebhookEvents(
      [
        ...parseMetaWebhook({
          object: 'page',
          entry: [{ id: 'PAGE_1', messaging: [{ sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_1' }, timestamp: watermark, read: { watermark } }] }],
        }),
        ...parseMetaWebhook({
          object: 'instagram',
          entry: [{ id: 'IG_1', messaging: [{ sender: { id: 'IGSID_1' }, recipient: { id: 'IG_1' }, timestamp: 1, delivery: { mids: ['m_ig', 'm_f'] } }] }],
        }),
      ],
      deps,
    )

    const status = Object.fromEntries(tables.messages.map((m) => [m.id, m.status]))
    expect(status).toEqual({
      a: 'read',
      b: 'read',
      late: 'sent',
      cust: 'delivered',
      ig: 'delivered',
      failed: 'failed',
    })
    expect(tables.contacts).toHaveLength(2)
    expect(deps.dispatchEvent).not.toHaveBeenCalled()
  })

  it('ignores receipts from unknown senders without creating anything', async () => {
    const { db, tables } = fakeDb({ channel_connections: CONNECTIONS })
    const deps = makeDeps(db)

    await processMetaWebhookEvents(
      parseMetaWebhook({
        object: 'page',
        entry: [{ id: 'PAGE_1', messaging: [{ sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_1' }, timestamp: 1, read: { watermark: 1 } }] }],
      }),
      deps,
    )

    expect(tables.contacts).toHaveLength(0)
    expect(tables.conversations).toHaveLength(0)
  })
})
