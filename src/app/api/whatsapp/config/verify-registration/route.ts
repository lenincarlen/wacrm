import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  getSubscribedApps,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { ensureAppWebhooks } from '@/lib/meta/app-webhooks'

const t = getT('Api')

/**
 * GET /api/whatsapp/config/verify-registration
 *
 * Diagnostic endpoint — confirms the user's saved phone number is
 * actually reachable on Meta's side. Solves the failure mode that
 * surfaced the multi-number bug originally: "UI says Connected but
 * Meta isn't delivering events."
 *
 * Three checks run independently so the UI can show which step
 * passes and which fails:
 *
 *   1. phone_info  — GET /{phone_number_id} succeeds
 *   2. waba_subscription — our app appears in
 *                    GET /{waba_id}/subscribed_apps
 *   3. registered_at — local timestamp set by POST /config when
 *                    /register last succeeded; NULL means the
 *                    number was saved but never actually subscribed
 *
 * Returns 200 in every case so the UI can render diagnostic detail
 * rather than a generic error toast. The combined `live` flag is
 * what the UI badges on.
 */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: t('common.unauthorized') }, { status: 401 })
  }

  const limit = checkRateLimit(`whatsapp-admin:${user.id}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return rateLimitResponse(limit)

  // whatsapp_config is one-row-per-account post-017. Resolve the
  // caller's account_id so a teammate who joined an existing account
  // sees the same registration state as the admin who set it up.
  const { data: profile } = await supabase
    .from('profiles')
    .select('account_id')
    .eq('user_id', user.id)
    .maybeSingle()
  const accountId = profile?.account_id as string | undefined
  if (!accountId) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: t('common.profileNotLinked'),
    })
  }

  const { data: config } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()

  if (!config) {
    return NextResponse.json({
      live: false,
      checks: { config_exists: false },
      message: t('whatsappConfig.noConfigShort'),
    })
  }

  let accessToken: string
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    return NextResponse.json({
      live: false,
      checks: {
        config_exists: true,
        token_decryptable: false,
      },
      message:
        t('whatsappConfig.tokenUndecryptable'),
    })
  }

  const checks: {
    config_exists: boolean
    token_decryptable: boolean
    phone_metadata_ok: boolean
    waba_subscribed_to_app: boolean | null
    locally_marked_registered: boolean
    app_webhook: 'ok' | 'failed' | 'skipped'
  } = {
    config_exists: true,
    token_decryptable: true,
    phone_metadata_ok: false,
    waba_subscribed_to_app: null,
    locally_marked_registered: config.registered_at != null,
    app_webhook: 'skipped',
  }
  const errors: string[] = []
  let platformType: string | null = null

  // 0. App-level webhook (callback URL + "messages" field). Idempotent,
  // so re-checking also repairs it without re-entering the token.
  checks.app_webhook = (await ensureAppWebhooks(['whatsapp'])).whatsapp ?? 'skipped'
  if (checks.app_webhook === 'failed') {
    errors.push(t('whatsappConfig.appWebhookFailed'))
  }

  // 1. Phone metadata
  try {
    const phone = await verifyPhoneNumber({
      phoneNumberId: config.phone_number_id,
      accessToken,
    })
    checks.phone_metadata_ok = true
    platformType = phone.platform_type ?? null
    // A number already on the Cloud API (e.g. moved over from another
    // provider) needs no /register call: record it instead of asking
    // for a PIN the admin may not have.
    if (!checks.locally_marked_registered && phone.platform_type === 'CLOUD_API') {
      const registeredAt = new Date().toISOString()
      const { error } = await supabase
        .from('whatsapp_config')
        .update({ registered_at: registeredAt, last_registration_error: null })
        .eq('account_id', accountId)
      if (!error) {
        checks.locally_marked_registered = true
        config.registered_at = registeredAt
      }
    }
  } catch (err) {
    errors.push(
      t('whatsappConfig.phoneCheckFailed', { message: err instanceof Error ? err.message : String(err) }),
    )
  }

  // 2. WABA subscription — only meaningful if we have a waba_id
  if (config.waba_id) {
    try {
      const subs = await getSubscribedApps({
        wabaId: config.waba_id,
        accessToken,
      })
      // Meta returns the apps subscribed to this WABA. If the list
      // is non-empty, OUR app is in there (the access_token we used
      // belongs to our app — Meta wouldn't return data for an app
      // the token can't see). Treat any entry as success.
      checks.waba_subscribed_to_app = subs.length > 0
      if (!checks.waba_subscribed_to_app) {
        errors.push(
          t('whatsappConfig.wabaNoApps'),
        )
      }
    } catch (err) {
      errors.push(
        t('whatsappConfig.wabaCheckFailed', { message: err instanceof Error ? err.message : String(err) }),
      )
    }
  } else {
    errors.push(
      t('whatsappConfig.noWabaId'),
    )
  }

  const live =
    checks.phone_metadata_ok &&
    (checks.waba_subscribed_to_app ?? false) &&
    checks.locally_marked_registered

  // A failed save leaves status 'disconnected' (the inbox banner reads
  // it); once every check passes the connection is live again.
  if (live && config.status !== 'connected') {
    const { error } = await supabase
      .from('whatsapp_config')
      .update({ status: 'connected', last_registration_error: null })
      .eq('account_id', accountId)
    if (!error) config.last_registration_error = null
  }

  return NextResponse.json({
    live,
    checks,
    errors,
    last_registration_error: config.last_registration_error ?? null,
    registered_at: config.registered_at ?? null,
    platform_type: platformType,
    subscribed_apps_at: config.subscribed_apps_at ?? null,
  })
}
