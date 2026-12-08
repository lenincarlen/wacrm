import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { isUuid } from '@/lib/api/v1/pagination'
import { supabaseAdmin } from '@/lib/channels/admin-client'

// Disconnect a Messenger page / Instagram account. Its conversations
// stay; they just can't be answered until it's connected again
// (conversations.channel_connection_id is set to NULL by the FK).
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const { data, error } = await supabaseAdmin()
    .from('channel_connections')
    .delete()
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .select('id')
  if (error) return NextResponse.json({ error: 'save_failed' }, { status: 500 })
  if (!data || data.length === 0) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }
  return NextResponse.json({ ok: true })
}
