import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/channels/admin-client'
import { openPageSelection } from '@/lib/channels/facebook-pages'
import { saveChannelConnection } from '@/lib/channels/save-connection'
import { ensureAppWebhooks } from '@/lib/meta/app-webhooks'
import type { MetaSocialChannel } from '@/lib/channels/types'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// Connect the pages / Instagram accounts the admin picked from the
// list returned by POST /api/channels/facebook-login. Tokens come from
// the sealed selection, never from the browser.

const MAX_CHOICES = 50

interface Choice {
  page_id: string
  channel: MetaSocialChannel
}

function parseChoices(raw: unknown): Choice[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHOICES) return null
  const seen = new Set<string>()
  const choices: Choice[] = []
  for (const item of raw) {
    const c = (item ?? {}) as Record<string, unknown>
    if (typeof c.page_id !== 'string') return null
    if (c.channel !== 'messenger' && c.channel !== 'instagram') return null
    const key = `${c.channel}:${c.page_id}`
    if (seen.has(key)) continue
    seen.add(key)
    choices.push({ page_id: c.page_id, channel: c.channel })
  }
  return choices
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }

  const limit = checkRateLimit(`channel-connect:${ctx.userId}`, RATE_LIMITS.adminAction)
  if (!limit.success) return rateLimitResponse(limit)

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const pages = openPageSelection(body?.selection, ctx.accountId)
  if (!pages) return NextResponse.json({ error: 'selection_expired' }, { status: 400 })

  const choices = parseChoices(body?.choices)
  if (!choices) return NextResponse.json({ error: 'invalid_choices' }, { status: 400 })

  // Point the app's page / Instagram webhooks at this deploy first.
  const webhooks = await ensureAppWebhooks(
    choices.map((c) => (c.channel === 'messenger' ? 'page' : 'instagram')),
  )

  const db = supabaseAdmin()
  const results = []
  for (const choice of choices) {
    const page = pages.find((p) => p.id === choice.page_id)
    if (!page) {
      results.push({ ...choice, ok: false, error: 'unknown_page' })
      continue
    }
    const saved = await saveChannelConnection(
      db,
      { accountId: ctx.accountId, userId: ctx.userId },
      { channel: choice.channel, page, accessToken: page.accessToken },
    )
    results.push(
      saved.ok
        ? { ...choice, ok: true, subscribed: saved.subscribed }
        : { ...choice, ok: false, error: saved.error },
    )
  }

  return NextResponse.json({ results, app_webhooks: webhooks })
}
