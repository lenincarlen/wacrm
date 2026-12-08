// ============================================================
// "Connect with Facebook" — the server half of Meta's Facebook Login
// for Business (used by WhatsApp Embedded Signup and, later, the
// Messenger / Instagram page picker).
//
// The browser runs the JS SDK popup and hands us a short-lived `code`;
// only the server knows META_APP_SECRET, so only the server can turn
// that code into an access token.
//
// Configuration (env, read at request time so a self-hosted deploy
// needs no rebuild):
//   META_APP_ID                — the Meta app (already used elsewhere)
//   META_APP_SECRET            — first entry when it's a list
//   META_WA_SIGNUP_CONFIG_ID   — Login configuration for WhatsApp
//   META_PAGES_LOGIN_CONFIG_ID — Login configuration for pages / IG
// ============================================================

import { randomInt } from 'node:crypto'

export const META_GRAPH_VERSION = 'v21.0'
const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`

export type FacebookLoginPurpose = 'whatsapp' | 'pages'

const CONFIG_ENV: Record<FacebookLoginPurpose, string> = {
  whatsapp: 'META_WA_SIGNUP_CONFIG_ID',
  pages: 'META_PAGES_LOGIN_CONFIG_ID',
}

export interface FacebookLoginClientConfig {
  appId: string
  configId: string
  graphVersion: string
}

function envValue(name: string): string | null {
  const v = process.env[name]?.trim()
  return v ? v : null
}

/** The app secret used for the code exchange (first of a comma list). */
function appSecret(): string | null {
  const raw = envValue('META_APP_SECRET')
  const first = raw?.split(',')[0]?.trim()
  return first ? first : null
}

/**
 * What the browser needs to open the popup, or null when this deploy
 * isn't set up for it (the UI then lists what is missing). Never
 * includes the secret.
 */
export function facebookLoginClientConfig(
  purpose: FacebookLoginPurpose,
): FacebookLoginClientConfig | null {
  const appId = envValue('META_APP_ID')
  const configId = envValue(CONFIG_ENV[purpose])
  if (!appId || !configId || !appSecret()) return null
  if (!/^\d+$/.test(appId) || !/^\d+$/.test(configId)) return null
  return { appId, configId, graphVersion: META_GRAPH_VERSION }
}

/**
 * Names of the settings this deploy still lacks for "Connect with
 * Facebook" (empty when ready). Names only — never values — so the
 * admin screen can say what to add in the hosting panel.
 */
export function facebookLoginMissing(purpose: FacebookLoginPurpose): string[] {
  const missing: string[] = []
  const appId = envValue('META_APP_ID')
  if (!appId || !/^\d+$/.test(appId)) missing.push('META_APP_ID')
  if (!appSecret()) missing.push('META_APP_SECRET')
  const configId = envValue(CONFIG_ENV[purpose])
  if (!configId || !/^\d+$/.test(configId)) missing.push(CONFIG_ENV[purpose])
  return missing
}

export class FacebookLoginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FacebookLoginError'
  }
}

async function requestOAuthToken(
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<string> {
  const appId = envValue('META_APP_ID')
  const secret = appSecret()
  if (!appId || !secret) throw new FacebookLoginError('Facebook login is not configured')

  // POST keeps the secret and code out of URLs (and access logs).
  const res = await fetchImpl(`${GRAPH}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: appId, client_secret: secret, ...params }).toString(),
    signal: AbortSignal.timeout(10000),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || typeof json.access_token !== 'string') {
    const err = (json.error ?? {}) as Record<string, unknown>
    throw new FacebookLoginError(
      typeof err.message === 'string' ? err.message : `Token request failed (HTTP ${res.status})`,
    )
  }
  return json.access_token
}

/**
 * Exchange the popup's `code` for an access token. For WhatsApp
 * Embedded Signup this is a long-lived business integration token; for
 * the page login it is a short-lived user token (see extendUserToken).
 */
export function exchangeLoginCode(code: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  return requestOAuthToken({ code }, fetchImpl)
}

/**
 * Trade a short-lived user token for a ~60-day one. Page tokens read
 * with a long-lived user token don't expire.
 */
export function extendUserToken(
  userToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  return requestOAuthToken(
    { grant_type: 'fb_exchange_token', fb_exchange_token: userToken },
    fetchImpl,
  )
}

/** Fresh 6-digit two-step verification PIN for /register. */
export function generateRegistrationPin(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0')
}

/** A popup `code` looks like an opaque URL-safe string. */
export function isPlausibleLoginCode(code: unknown): code is string {
  return typeof code === 'string' && code.length >= 10 && code.length <= 2048 && /^[\x21-\x7e]+$/.test(code)
}
