import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/channels/admin-client'
import { inspectPage, parseConnectInput, type ConnectErrorCode } from '@/lib/channels/connect'
import {
  PUBLIC_CONNECTION_COLUMNS,
  saveChannelConnection,
} from '@/lib/channels/save-connection'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// Settings → Channels: list and connect Messenger pages / Instagram
// accounts. Page tokens are encrypted before they're stored and are
// never returned. Reads need agent+, changes admin+ (RLS mirrors this;
// the service-role client is used so a page already claimed by another
// account can be detected).

function fail(code: ConnectErrorCode | 'save_failed', status: number) {
  return NextResponse.json({ error: code }, { status })
}

export async function GET() {
  let ctx
  try {
    ctx = await requireRole('agent')
  } catch (err) {
    return toErrorResponse(err)
  }

  const { data, error } = await supabaseAdmin()
    .from('channel_connections')
    .select(PUBLIC_CONNECTION_COLUMNS)
    .eq('account_id', ctx.accountId)
    .order('connected_at', { ascending: true })
  if (error) return fail('save_failed', 500)
  return NextResponse.json({ connections: data ?? [] })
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

  const parsed = parseConnectInput(await request.json().catch(() => null))
  if (!parsed.ok) return fail(parsed.error, 400)
  const { channel, pageId, accessToken } = parsed.value

  const page = await inspectPage({ pageId, accessToken })
  if (!page) return fail('invalid_token', 400)

  const result = await saveChannelConnection(
    supabaseAdmin(),
    { accountId: ctx.accountId, userId: ctx.userId },
    { channel, page, accessToken },
  )
  if (!result.ok) return fail(result.error, result.status)
  return NextResponse.json(
    { connection: result.connection, subscribed: result.subscribed },
    { status: result.created ? 201 : 200 },
  )
}
