// ============================================================
// Manual Messenger / Instagram connection (Settings → Channels):
// validate the pasted page id + page access token against the Graph
// API, then subscribe the page to this app's webhooks.
//
// The guided "Connect with Facebook" flow (phase 3) will produce the
// same inputs from Meta's login dialog and reuse these helpers.
// ============================================================

import { META_GRAPH_BASE } from './meta-graph'
import { isChannel, type MetaSocialChannel } from './types'

export interface ConnectInput {
  channel: MetaSocialChannel
  pageId: string
  accessToken: string
}

export type ConnectErrorCode =
  | 'invalid_channel'
  | 'invalid_page_id'
  | 'missing_token'
  | 'invalid_token'
  | 'no_instagram_account'
  | 'already_connected_elsewhere'

export function parseConnectInput(
  body: unknown,
): { ok: true; value: ConnectInput } | { ok: false; error: ConnectErrorCode } {
  const b = (body ?? {}) as Record<string, unknown>
  const channel = b.channel
  if (typeof channel !== 'string' || !isChannel(channel) || channel === 'whatsapp') {
    return { ok: false, error: 'invalid_channel' }
  }
  const pageId = typeof b.page_id === 'string' ? b.page_id.trim() : ''
  if (!/^\d{5,25}$/.test(pageId)) return { ok: false, error: 'invalid_page_id' }
  const accessToken = typeof b.access_token === 'string' ? b.access_token.trim() : ''
  if (accessToken.length < 20 || /\s/.test(accessToken)) {
    return { ok: false, error: 'missing_token' }
  }
  return { ok: true, value: { channel, pageId, accessToken } }
}

export interface PageInfo {
  id: string
  name: string | null
  instagram: { id: string; username: string | null } | null
}

/**
 * Read the page (and its linked Instagram professional account) with
 * the given token. Null when Meta rejects the token or page id.
 */
export async function inspectPage(args: {
  pageId: string
  accessToken: string
  fetchImpl?: typeof fetch
}): Promise<PageInfo | null> {
  const fetchImpl = args.fetchImpl ?? fetch
  const url =
    `${META_GRAPH_BASE}/${encodeURIComponent(args.pageId)}` +
    `?fields=${encodeURIComponent('id,name,instagram_business_account{id,username}')}`
  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${args.accessToken}` },
      signal: AbortSignal.timeout(10000),
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || json.error || typeof json.id !== 'string') return null
    const ig = json.instagram_business_account as Record<string, unknown> | undefined
    return {
      id: json.id,
      name: typeof json.name === 'string' ? json.name : null,
      instagram:
        ig && typeof ig.id === 'string'
          ? { id: ig.id, username: typeof ig.username === 'string' ? ig.username : null }
          : null,
    }
  } catch {
    return null
  }
}

export const PAGE_WEBHOOK_FIELDS = [
  'messages',
  'messaging_postbacks',
  'message_reads',
  'message_deliveries',
] as const

/**
 * Subscribe the page to this app's webhooks (needed for both Messenger
 * and Instagram DMs). Returns false instead of throwing: the
 * connection is still saved and the UI tells the admin to retry.
 */
export async function subscribePageToApp(args: {
  pageId: string
  accessToken: string
  fetchImpl?: typeof fetch
}): Promise<boolean> {
  const fetchImpl = args.fetchImpl ?? fetch
  try {
    const res = await fetchImpl(
      `${META_GRAPH_BASE}/${encodeURIComponent(args.pageId)}/subscribed_apps`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ subscribed_fields: PAGE_WEBHOOK_FIELDS.join(',') }),
        signal: AbortSignal.timeout(10000),
      },
    )
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return res.ok && json.success === true
  } catch {
    return false
  }
}
