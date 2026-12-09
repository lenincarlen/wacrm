// ============================================================
// App-level webhook subscriptions, registered by the CRM itself.
//
// Meta delivers WhatsApp / Messenger / Instagram events to the
// callback URL configured on the *app* (one per object type). Instead
// of asking the admin to fill those forms in the Meta dashboard, the
// connect flows call ensureAppWebhooks() first: it POSTs
// /{app-id}/subscriptions with the app access token
// (`{app-id}|{app-secret}`, only known to the server). Meta answers by
// calling our GET handshake with webhookVerifyToken(), so the
// callback must already be reachable over HTTPS.
//
// Idempotent on Meta's side; never throws — a failure is logged and
// reported so the connection itself still goes through.
// ============================================================

import { PAGE_WEBHOOK_FIELDS } from '@/lib/channels/connect'
import { META_GRAPH_VERSION } from '@/lib/meta/facebook-login'
import { webhookVerifyToken } from '@/lib/meta/verify-token'

export type AppWebhookKind = 'whatsapp' | 'page' | 'instagram'

export const APP_WEBHOOKS: Record<
  AppWebhookKind,
  { object: string; path: string; fields: readonly string[] }
> = {
  whatsapp: {
    object: 'whatsapp_business_account',
    path: '/api/whatsapp/webhook',
    fields: ['messages'],
  },
  page: { object: 'page', path: '/api/meta/webhook', fields: PAGE_WEBHOOK_FIELDS },
  instagram: {
    object: 'instagram',
    path: '/api/meta/webhook',
    fields: ['messages', 'messaging_postbacks'],
  },
}

/** 'ok' | 'failed', or 'skipped' when this deploy can't register them. */
export type AppWebhookResult = 'ok' | 'failed' | 'skipped'

function env(name: string): string | null {
  const v = process.env[name]?.trim()
  return v ? v : null
}

/**
 * Public HTTPS origin Meta can call back, or null (localhost / plain
 * HTTP / unset): Meta rejects those, so there is nothing to register.
 */
export function webhookOrigin(siteUrl: string | null | undefined): string | null {
  if (!siteUrl) return null
  let url: URL
  try {
    url = new URL(siteUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) return null
  return url.origin
}

interface Credentials {
  appId: string
  appToken: string
  verifyToken: string
  origin: string
}

function credentials(): Credentials | null {
  const appId = env('META_APP_ID')
  const secret = env('META_APP_SECRET')?.split(',')[0]?.trim()
  const verifyToken = webhookVerifyToken()
  const origin = webhookOrigin(env('NEXT_PUBLIC_SITE_URL'))
  if (!appId || !/^\d+$/.test(appId) || !secret || !verifyToken || !origin) return null
  return { appId, appToken: `${appId}|${secret}`, verifyToken, origin }
}

async function subscribe(
  kind: AppWebhookKind,
  creds: Credentials,
  fetchImpl: typeof fetch,
): Promise<AppWebhookResult> {
  const spec = APP_WEBHOOKS[kind]
  try {
    // POST body, not query string: the app token embeds the secret.
    const res = await fetchImpl(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${creds.appId}/subscriptions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          object: spec.object,
          callback_url: `${creds.origin}${spec.path}`,
          fields: spec.fields.join(','),
          verify_token: creds.verifyToken,
          include_values: 'true',
          access_token: creds.appToken,
        }).toString(),
        signal: AbortSignal.timeout(15000),
      },
    )
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok && json.success === true) return 'ok'
    const err = (json.error ?? {}) as Record<string, unknown>
    console.error(
      `[app-webhooks] ${spec.object} subscription failed:`,
      typeof err.message === 'string' ? err.message : `HTTP ${res.status}`,
    )
    return 'failed'
  } catch (e) {
    console.error(`[app-webhooks] ${spec.object} subscription error:`, (e as Error).message)
    return 'failed'
  }
}

/** Register the app webhooks for the given kinds (deduplicated). */
export async function ensureAppWebhooks(
  kinds: readonly AppWebhookKind[],
  fetchImpl: typeof fetch = fetch,
): Promise<Partial<Record<AppWebhookKind, AppWebhookResult>>> {
  const unique = [...new Set(kinds)]
  const out: Partial<Record<AppWebhookKind, AppWebhookResult>> = {}
  const creds = credentials()
  if (!creds && unique.length > 0) {
    console.warn(
      '[app-webhooks] skipped: needs META_APP_ID, META_APP_SECRET and an HTTPS NEXT_PUBLIC_SITE_URL',
    )
  }
  for (const kind of unique) {
    out[kind] = creds ? await subscribe(kind, creds, fetchImpl) : 'skipped'
  }
  return out
}
