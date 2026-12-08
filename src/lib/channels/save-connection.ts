// ============================================================
// Persist a Messenger page / Instagram account connection. Shared by
// the manual form and the "Connect with Facebook" page picker so both
// enforce the same rules:
//   - a page / IG account belongs to one CRM account at a time
//   - reconnecting refreshes the stored (encrypted) token
//   - the page is subscribed to this app's webhooks
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { encrypt } from '@/lib/whatsapp/encryption'

import { subscribePageToApp, type PageInfo } from './connect'
import type { MetaSocialChannel } from './types'

export const PUBLIC_CONNECTION_COLUMNS =
  'id, channel, page_id, page_name, instagram_account_id, instagram_username, status, connected_at'

export type SaveConnectionResult =
  | { ok: true; created: boolean; connection: Record<string, unknown>; subscribed: boolean }
  | {
      ok: false
      error: 'no_instagram_account' | 'already_connected_elsewhere' | 'save_failed'
      status: number
    }

export async function saveChannelConnection(
  db: SupabaseClient,
  ctx: { accountId: string; userId: string },
  args: {
    channel: MetaSocialChannel
    page: PageInfo
    /** Page access token, plaintext; encrypted here. */
    accessToken: string
    subscribe?: typeof subscribePageToApp
  },
): Promise<SaveConnectionResult> {
  const { channel, page, accessToken } = args
  if (channel === 'instagram' && !page.instagram) {
    return { ok: false, error: 'no_instagram_account', status: 400 }
  }

  const routing =
    channel === 'messenger'
      ? { column: 'page_id', value: page.id }
      : { column: 'instagram_account_id', value: page.instagram!.id }

  const { data: existing, error: lookupError } = await db
    .from('channel_connections')
    .select('id, account_id')
    .eq('channel', channel)
    .eq(routing.column, routing.value)
    .maybeSingle()
  if (lookupError) return { ok: false, error: 'save_failed', status: 500 }
  if (existing && existing.account_id !== ctx.accountId) {
    return { ok: false, error: 'already_connected_elsewhere', status: 409 }
  }

  const now = new Date().toISOString()
  const row = {
    page_id: page.id,
    page_name: page.name,
    instagram_account_id: channel === 'instagram' ? page.instagram!.id : null,
    instagram_username: channel === 'instagram' ? page.instagram!.username : null,
    access_token: encrypt(accessToken),
    status: 'connected',
    connected_at: now,
    updated_at: now,
  }

  const { data: saved, error: saveError } = existing
    ? await db
        .from('channel_connections')
        .update(row)
        .eq('id', existing.id)
        .eq('account_id', ctx.accountId)
        .select(PUBLIC_CONNECTION_COLUMNS)
        .single()
    : await db
        .from('channel_connections')
        .insert({ ...row, account_id: ctx.accountId, user_id: ctx.userId, channel })
        .select(PUBLIC_CONNECTION_COLUMNS)
        .single()

  if (saveError) {
    if (isUniqueViolation(saveError)) {
      return { ok: false, error: 'already_connected_elsewhere', status: 409 }
    }
    console.error('[channels] save failed:', saveError.message)
    return { ok: false, error: 'save_failed', status: 500 }
  }

  const subscribed = await (args.subscribe ?? subscribePageToApp)({ pageId: page.id, accessToken })
  return {
    ok: true,
    created: !existing,
    connection: saved as Record<string, unknown>,
    subscribed,
  }
}
