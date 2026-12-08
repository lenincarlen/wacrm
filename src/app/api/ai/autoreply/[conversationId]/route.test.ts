import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  updates: [] as Record<string, unknown>[],
  pauseHours: 12 as number | null,
}))

function fakeSupabase() {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        update: (patch: Record<string, unknown>) => (h.updates.push(patch), b),
        maybeSingle: async () =>
          table === 'assistant_configs'
            ? { data: h.pauseHours === null ? null : { human_pause_hours: h.pauseHours }, error: null }
            : { data: { id: 'conv-1' }, error: null },
        then: (resolve: (v: { error: null }) => unknown) => resolve({ error: null }),
      }
      return b
    },
  }
}

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ supabase: fakeSupabase(), accountId: 'acc-1', userId: 'user-1' })),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth' }, { status: 403 })),
}))

import { POST } from './route'

const params = { params: Promise.resolve({ conversationId: 'conv-1' }) }
const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/ai/autoreply/conv-1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params,
  )

beforeEach(() => {
  h.updates = []
  h.pauseHours = 12
})

describe('POST /api/ai/autoreply/[conversationId]', () => {
  it('pauses for the configured hours in human mode', async () => {
    h.pauseHours = 3
    const before = Date.now()
    const res = await post({ mode: 'human', assign_to_me: true })
    expect(res.status).toBe(200)
    const patch = h.updates[0]
    expect(patch).toMatchObject({ ai_autoreply_disabled: false, assigned_agent_id: 'user-1' })
    const until = Date.parse(String(patch.bot_paused_until))
    expect(until - before).toBeGreaterThanOrEqual(3 * 3_600_000 - 1000)
    expect(until - before).toBeLessThan(3 * 3_600_000 + 5000)
  })

  it('fixed human mode disables the bot until resumed', async () => {
    await post({ mode: 'human_fixed' })
    expect(h.updates[0]).toEqual({ ai_autoreply_disabled: true, bot_paused_until: null })
  })

  it('resuming clears both pauses, the assignee and the reply budget', async () => {
    await post({ mode: 'bot' })
    expect(h.updates[0]).toEqual({
      ai_autoreply_disabled: false,
      bot_paused_until: null,
      assigned_agent_id: null,
      ai_reply_count: 0,
      ai_handoff_summary: null,
    })
  })

  it('keeps the old paused boolean working', async () => {
    await post({ paused: true })
    expect(h.updates[0]).toMatchObject({ ai_autoreply_disabled: true })
    await post({ paused: false })
    expect(h.updates[1]).toMatchObject({ ai_autoreply_disabled: false, bot_paused_until: null })
  })

  it('rejects a body without mode or paused', async () => {
    expect((await post({ mode: 'robot' })).status).toBe(400)
    expect(h.updates).toHaveLength(0)
  })
})
