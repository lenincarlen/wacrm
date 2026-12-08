// ============================================================
// "Connect with Facebook" for Messenger / Instagram: list the pages the
// customer authorised in Meta's login popup, then let them pick which
// to connect.
//
// Page tokens never reach the browser. Between "list" and "connect"
// they travel inside a sealed selection: AES-256-GCM with the app's
// ENCRYPTION_KEY (tamper-proof), bound to the CRM account and valid
// for 10 minutes.
// ============================================================

import { META_GRAPH_VERSION } from '@/lib/meta/facebook-login'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'

import type { PageInfo } from './connect'

const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`
export const SELECTION_TTL_MS = 10 * 60 * 1000
const MAX_PAGES = 100

export interface ManagedPage extends PageInfo {
  /** Page access token (plaintext — server side only). */
  accessToken: string
}

/** The browser-safe view of a page: no token. */
export type PublicPage = PageInfo

/**
 * Pages the user granted, with their page tokens and linked Instagram
 * professional accounts. Follows Graph paging up to 100 pages.
 */
export async function listManagedPages(
  userToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ManagedPage[]> {
  const pages: ManagedPage[] = []
  let url: string | null =
    `${GRAPH}/me/accounts?limit=50&fields=` +
    encodeURIComponent('id,name,access_token,instagram_business_account{id,username}')

  while (url && pages.length < MAX_PAGES) {
    const res: Response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${userToken}` },
      signal: AbortSignal.timeout(10000),
    })
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || json.error) {
      const err = (json.error ?? {}) as Record<string, unknown>
      throw new Error(typeof err.message === 'string' ? err.message : `HTTP ${res.status}`)
    }
    for (const item of (json.data as Record<string, unknown>[] | undefined) ?? []) {
      if (typeof item.id !== 'string' || typeof item.access_token !== 'string') continue
      const ig = item.instagram_business_account as Record<string, unknown> | undefined
      pages.push({
        id: item.id,
        name: typeof item.name === 'string' ? item.name : null,
        accessToken: item.access_token,
        instagram:
          ig && typeof ig.id === 'string'
            ? { id: ig.id, username: typeof ig.username === 'string' ? ig.username : null }
            : null,
      })
    }
    const next = (json.paging as Record<string, unknown> | undefined)?.next
    // Only follow Graph's own paging links.
    url = typeof next === 'string' && next.startsWith(`${GRAPH}/`) ? next : null
  }
  return pages.slice(0, MAX_PAGES)
}

export function toPublicPages(pages: ManagedPage[]): PublicPage[] {
  return pages.map(({ id, name, instagram }) => ({ id, name, instagram }))
}

interface SealedSelection {
  v: 1
  accountId: string
  exp: number
  pages: ManagedPage[]
}

export function sealPageSelection(
  accountId: string,
  pages: ManagedPage[],
  now: number = Date.now(),
): string {
  const payload: SealedSelection = { v: 1, accountId, exp: now + SELECTION_TTL_MS, pages }
  return encrypt(JSON.stringify(payload))
}

/** Null when tampered with, expired, or sealed for another account. */
export function openPageSelection(
  sealed: unknown,
  accountId: string,
  now: number = Date.now(),
): ManagedPage[] | null {
  if (typeof sealed !== 'string' || sealed.length > 200_000) return null
  let payload: SealedSelection
  try {
    payload = JSON.parse(decrypt(sealed)) as SealedSelection
  } catch {
    return null
  }
  if (payload?.v !== 1 || payload.accountId !== accountId) return null
  if (typeof payload.exp !== 'number' || payload.exp < now) return null
  return Array.isArray(payload.pages) ? payload.pages : null
}
