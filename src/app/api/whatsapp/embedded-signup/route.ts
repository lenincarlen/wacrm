import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  exchangeLoginCode,
  facebookLoginClientConfig,
  facebookLoginMissing,
  FacebookLoginError,
  generateRegistrationPin,
  isPlausibleLoginCode,
} from '@/lib/meta/facebook-login'
import { ensureAppWebhooks } from '@/lib/meta/app-webhooks'
import { saveWhatsAppConnection } from '@/lib/whatsapp/connect-number'
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// WhatsApp Embedded Signup ("Connect with Facebook").
//
// GET  → whether this deploy is configured for it, plus the public ids
//        the browser needs to open Meta's popup.
// POST → { code, phone_number_id, waba_id } from the popup: exchange
//        the code for a business token, then connect exactly like the
//        manual form (validate, register with a fresh PIN, subscribe
//        the WABA, store encrypted).

export async function GET() {
  try {
    await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const config = facebookLoginClientConfig('whatsapp')
  return NextResponse.json(
    config ? { enabled: true, ...config } : { enabled: false, missing: facebookLoginMissing('whatsapp') },
  )
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }

  const limit = checkRateLimit(`whatsapp-admin:${ctx.userId}`, RATE_LIMITS.whatsappAdmin)
  if (!limit.success) return rateLimitResponse(limit)

  if (!facebookLoginClientConfig('whatsapp')) {
    return NextResponse.json({ error: 'not_configured' }, { status: 400 })
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const code = body?.code
  const phoneNumberId = body?.phone_number_id
  const wabaId = body?.waba_id
  if (
    !isPlausibleLoginCode(code) ||
    typeof phoneNumberId !== 'string' ||
    typeof wabaId !== 'string' ||
    !isNumericMetaId(phoneNumberId) ||
    !isNumericMetaId(wabaId)
  ) {
    return NextResponse.json({ error: 'invalid_signup_payload' }, { status: 400 })
  }

  let accessToken: string
  try {
    accessToken = await exchangeLoginCode(code)
  } catch (err) {
    const message = err instanceof FacebookLoginError ? err.message : 'Code exchange failed'
    console.error('[embedded-signup] code exchange failed:', message)
    return NextResponse.json({ error: 'code_exchange_failed' }, { status: 400 })
  }

  // Point the app's WhatsApp webhook at this deploy before the WABA is
  // subscribed to the app, so inbound messages start arriving at once.
  const webhooks = await ensureAppWebhooks(['whatsapp'])

  const pin = generateRegistrationPin()
  const res = await saveWhatsAppConnection(
    { supabase: ctx.supabase, accountId: ctx.accountId, userId: ctx.userId },
    { phone_number_id: phoneNumberId, waba_id: wabaId, access_token: accessToken, pin },
  )

  // Hand the PIN back once, only when it actually became the number's
  // two-step verification PIN — the admin needs it to move the number
  // later. It is not stored anywhere.
  const json = (await res.json()) as Record<string, unknown>
  const withWebhook = { ...json, app_webhook: webhooks.whatsapp }
  return NextResponse.json(
    json.registered === true ? { ...withWebhook, registration_pin: pin } : withWebhook,
    { status: res.status },
  )
}
