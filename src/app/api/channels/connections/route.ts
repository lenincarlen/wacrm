import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/channels/admin-client'
import {
  inspectPage,
  parseConnectInput,
  subscribePageToApp,
  type ConnectErrorCode,
} from '@/lib/channels/connect'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// Settings → Channels: list and connect Messenger pages / Instagram
// accounts. Page tokens are encrypted before they're stored and are
// never returned. Reads need agent+, changes admin+ (RLS mirrors this;
// the service-role client is used so a page already claimed by another
// account can be detected).

const PUBLIC_COLUMNS =
  'id, channel, page_id, page_name, instagram_account_id, instagram_username, status, connected_at'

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
    .select(PUBLIC_COLUMNS)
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
  if (channel === 'instagram' && !page.instagram) return fail('no_instagram_account', 400)

  const routing =
    channel === 'messenger'
      ? { column: 'page_id', value: page.id }
      : { column: 'instagram_account_id', value: page.instagram!.id }

  const db = supabaseAdmin()
  const { data: existing, error: lookupError } = await db
    .from('channel_connections')
    .select('id, account_id')
    .eq('channel', channel)
    .eq(routing.column, routing.value)
    .maybeSingle()
  if (lookupError) return fail('save_failed', 500)
  if (existing && existing.account_id !== ctx.accountId) {
    return fail('already_connected_elsewhere', 409)
  }

  const row = {
    page_id: page.id,
    page_name: page.name,
    instagram_account_id: channel === 'instagram' ? page.instagram!.id : null,
    instagram_username: channel === 'instagram' ? page.instagram!.username : null,
    access_token: encrypt(accessToken),
    status: 'connected',
    connected_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }

  const { data: saved, error: saveError } = existing
    ? await db
        .from('channel_connections')
        .update(row)
        .eq('id', existing.id)
        .eq('account_id', ctx.accountId)
        .select(PUBLIC_COLUMNS)
        .single()
    : await db
        .from('channel_connections')
        .insert({ ...row, account_id: ctx.accountId, user_id: ctx.userId, channel })
        .select(PUBLIC_COLUMNS)
        .single()

  if (saveError) {
    if (isUniqueViolation(saveError)) return fail('already_connected_elsewhere', 409)
    console.error('[channels] save failed:', saveError.message)
    return fail('save_failed', 500)
  }

  const subscribed = await subscribePageToApp({ pageId: page.id, accessToken })
  return NextResponse.json({ connection: saved, subscribed }, { status: existing ? 200 : 201 })
}
