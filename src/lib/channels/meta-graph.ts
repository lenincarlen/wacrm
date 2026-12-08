// Graph API helpers for the Messenger Platform (Messenger + Instagram).
// Same API version as the WhatsApp client (src/lib/whatsapp/meta-api.ts).

import type { MetaSocialChannel } from './types'

export const META_GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export interface MetaUserProfile {
  name: string | null
  /** Instagram only. */
  username: string | null
}

const EMPTY_PROFILE: MetaUserProfile = { name: null, username: null }

/**
 * Best-effort lookup of a customer's display name, used once when the
 * contact is created. Any failure (missing permission, timeout, user
 * privacy settings) returns an empty profile; the caller falls back to
 * a generated name. The token goes in the Authorization header so it
 * never lands in a URL or a log line.
 */
export async function fetchMetaUserProfile(args: {
  channel: MetaSocialChannel
  userId: string
  accessToken: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<MetaUserProfile> {
  const { channel, userId, accessToken, fetchImpl = fetch, timeoutMs = 3000 } = args
  const fields = channel === 'messenger' ? 'first_name,last_name' : 'name,username'
  const url = `${META_GRAPH_BASE}/${encodeURIComponent(userId)}?fields=${fields}`

  try {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return EMPTY_PROFILE
    const data = (await res.json()) as Record<string, unknown>
    const s = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

    if (channel === 'messenger') {
      const name = [s(data.first_name), s(data.last_name)].filter(Boolean).join(' ')
      return { name: name || null, username: null }
    }
    return { name: s(data.name), username: s(data.username) }
  } catch {
    return EMPTY_PROFILE
  }
}

/** Name for a new contact when Meta gave us no profile name. */
export function fallbackContactName(
  channel: MetaSocialChannel,
  userId: string,
  username: string | null,
): string {
  if (username) return `@${username}`
  const tail = userId.slice(-4)
  return channel === 'messenger' ? `Messenger ${tail}` : `Instagram ${tail}`
}
