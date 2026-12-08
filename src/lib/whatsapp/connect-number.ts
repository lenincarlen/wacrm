// ============================================================
// Save (connect) the account's WhatsApp number: validate the ids and
// token with Meta, register the number, subscribe the WABA to this
// app's webhooks, and store the credentials encrypted.
//
// Shared by the manual settings form (POST /api/whatsapp/config) and
// Meta's Embedded Signup (POST /api/whatsapp/embedded-signup), so both
// paths get the same checks and the same row shape.
// ============================================================

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient as createAdminClient } from '@supabase/supabase-js'

import {
  listWabaPhoneNumbers,
  registerPhoneNumber,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import {
  explainMetaError,
  metaErrorPayload,
  type MetaConnectStep,
  type MetaErrorContext,
} from '@/lib/whatsapp/meta-error-explain'
import {
  describeWabaPhoneMismatch,
  isNumericMetaId,
  phoneNumberBelongsToWaba,
} from '@/lib/whatsapp/waba-pairing'
import { encrypt } from '@/lib/whatsapp/encryption'
import { resolveVerifyTokenForSave } from '@/lib/whatsapp/verify-token'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

export interface WhatsAppConnectInput {
  phone_number_id?: string
  waba_id?: string | null
  access_token?: string
  verify_token?: string | null
  pin?: string | null
}

// Lazy-initialised service-role client. We need it to detect a
// phone_number_id already claimed by a *different* user — under RLS,
// the user's own session can't see other users' rows, so the conflict
// would be invisible without the service role.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

/**
 * Shape every failed Meta call into `{ error, meta }` — the actionable
 * text plus the code / subcode / fbtrace_id / step a user can quote to
 * Meta support. Status is 400 when the fix is on the user's side (token,
 * ids, PIN) and 502 when Meta has to change something (issue #505).
 */
function metaFailure(err: unknown, step: MetaConnectStep, ctx: MetaErrorContext) {
  const explained = explainMetaError(err, step, ctx)
  console.error(`[whatsapp/config] Meta ${step} failed:`, explained.metaMessage, {
    code: explained.code,
    subcode: explained.subcode,
    fbtrace_id: explained.fbtraceId,
  })
  return NextResponse.json(
    { error: explained.summary, meta: metaErrorPayload(explained) },
    { status: explained.httpStatus },
  )
}

/**
 * Validate, register, subscribe and persist. Returns the HTTP response
 * the caller should send (errors included).
 */
export async function saveWhatsAppConnection(
  ctx: { supabase: SupabaseClient; accountId: string; userId: string },
  input: WhatsAppConnectInput,
): Promise<NextResponse> {
  const { supabase, accountId, userId } = ctx
  const { phone_number_id, waba_id, access_token, verify_token, pin } = input

  if (!access_token || !phone_number_id) {
    return NextResponse.json(
      { error: t('whatsappConfig.credentialsRequired') },
      { status: 400 }
    )
  }

  // Meta ids are decimal digit strings. Catch the classic paste
  // mistakes (the +phone number, a display name, a URL) here with a
  // named field, instead of letting Meta answer "(#100) Unsupported
  // get request" for a value we could have rejected up front.
  if (!isNumericMetaId(phone_number_id)) {
    return NextResponse.json(
      {
        error:
          t('whatsappConfig.phoneIdDigits'),
        field: 'phone_number_id',
      },
      { status: 400 }
    )
  }
  if (waba_id !== undefined && waba_id !== null && waba_id !== '' && !isNumericMetaId(waba_id)) {
    return NextResponse.json(
      {
        error:
          t('whatsappConfig.wabaIdDigits'),
        field: 'waba_id',
      },
      { status: 400 }
    )
  }
  const metaCtx: MetaErrorContext = { phoneNumberId: phone_number_id, wabaId: waba_id || null }

  if (pin !== undefined && pin !== null && pin !== '') {
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
      return NextResponse.json(
        { error: t('whatsappConfig.pinDigits') },
        { status: 400 }
      )
    }
  }

  // Reject if another account has already claimed this phone_number_id.
  // wacrm is single-tenant-per-WhatsApp-number — letting two accounts
  // bind the same number causes the webhook's `.single()` lookup to
  // throw PGRST116 ("multiple rows"), silently dropping every
  // inbound message. See issue #136. Post-multi-user we key on
  // account_id (not user_id) since teammates inside the same account
  // all share one config; the conflict is between accounts.
  const { data: claimed, error: claimedError } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phone_number_id)
    .neq('account_id', accountId)
    .maybeSingle()

  if (claimedError) {
    console.error('Error checking phone_number_id ownership:', claimedError)
    return NextResponse.json(
      { error: t('whatsappConfig.validateFailed') },
      { status: 500 }
    )
  }

  if (claimed) {
    return NextResponse.json(
      {
        error:
          t('whatsappConfig.numberLinkedElsewhere'),
      },
      { status: 409 }
    )
  }

  // Verify credentials with Meta BEFORE saving
  let phoneInfo
  try {
    phoneInfo = await verifyPhoneNumber({
      phoneNumberId: phone_number_id,
      accessToken: access_token,
    })
  } catch (err) {
    return metaFailure(err, 'verify_number', metaCtx)
  }

  // The number resolves — now make sure it lives under the WABA the
  // user typed. A foreign-but-valid WABA ID used to save fine and
  // subscribe the *wrong* account, surfacing days later as a webhook
  // that never fires. Failing here names the mismatch instead.
  if (waba_id) {
    let wabaNumbers
    try {
      wabaNumbers = await listWabaPhoneNumbers({
        wabaId: waba_id,
        accessToken: access_token,
      })
    } catch (err) {
      return metaFailure(err, 'waba_phone_numbers', metaCtx)
    }
    if (!phoneNumberBelongsToWaba(wabaNumbers, phone_number_id)) {
      return NextResponse.json(
        {
          error: describeWabaPhoneMismatch(wabaNumbers, phone_number_id, waba_id),
          field: 'waba_id',
          meta: {
            code: null,
            subcode: null,
            fbtrace_id: null,
            step: 'waba_phone_numbers',
            field: 'waba_id',
            message: 'phone_number_id is not listed under waba_id',
          },
        },
        { status: 400 }
      )
    }
  }

  // Look up any pre-existing row for this account. Two reasons: we need
  // to know whether this number is already registered with Meta (so we
  // can skip /register when the user didn't provide a PIN this time
  // around), and we need the stored verify_token — the settings form
  // never shows it, so a save that leaves the field blank must keep it
  // rather than null it out.
  const { data: existing } = await supabase
    .from('whatsapp_config')
    .select('id, registered_at, phone_number_id, verify_token')
    .eq('account_id', accountId)
    .maybeSingle()

  // Encrypt sensitive tokens before storing
  let encryptedAccessToken: string
  let encryptedVerifyToken: string | null
  try {
    encryptedAccessToken = encrypt(access_token)
    encryptedVerifyToken = resolveVerifyTokenForSave(
      verify_token,
      existing?.verify_token ?? null
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown encryption error'
    console.error('Encryption failed:', message)
    return NextResponse.json(
      {
        error:
          t('whatsappConfig.encryptFailed'),
      },
      { status: 500 }
    )
  }

  const sameNumber =
    existing?.phone_number_id === phone_number_id &&
    existing?.registered_at != null

  // Step 1: register the phone number for inbound webhooks.
  //
  // Attempted on first save AND whenever the user supplies a fresh
  // PIN (e.g. they rotated the 2FA PIN in Meta Manager). Skipped
  // when the same number is already registered and no PIN was
  // supplied — re-registering an already-active number with a
  // stale PIN would actually fail and undo the active subscription.
  let registeredAt: string | null = sameNumber ? existing.registered_at : null
  let registrationError: string | null = null
  let registrationMeta: ReturnType<typeof metaErrorPayload> | null = null
  // True when registration was deliberately skipped because no PIN
  // was supplied (see below). Distinct from registrationError — this
  // is not a failure, just an incomplete-but-valid save.
  let registrationSkipped = false

  const needsRegistration = !sameNumber || (typeof pin === 'string' && pin.length > 0)
  if (needsRegistration) {
    if (!pin) {
      // No PIN provided. Meta TEST numbers (Developer Console) are
      // pre-registered by Meta and expose no two-step verification
      // PIN to set, so requiring one made them impossible to connect
      // (issue #242). The /register + PIN step only matters for
      // production numbers under a shared WABA (issue #136), so treat
      // it as best-effort: skip it, save the (already Meta-verified)
      // credentials as connected, and leave registered_at null. The
      // UI surfaces a separate "Not registered" banner with a path to
      // add a PIN later for users who do need inbound webhook routing.
      registrationSkipped = true
    } else {
      try {
        await registerPhoneNumber({
          phoneNumberId: phone_number_id,
          accessToken: access_token,
          pin,
        })
        registeredAt = new Date().toISOString()
      } catch (err) {
        const explained = explainMetaError(err, 'register', metaCtx)
        registrationError = explained.summary
        registrationMeta = metaErrorPayload(explained)
        console.error('Phone number /register failed:', explained.metaMessage, registrationMeta)
        // We deliberately fall through and still save the row so the
        // user can retry without re-entering everything. The UI
        // surfaces `last_registration_error` so they see WHY it's
        // not actually live yet.
      }
    }
  }

  // Step 2: subscribe the WABA to this app. Idempotent on Meta's
  // side, so we call on every save and persist the timestamp.
  // Skipped only when there's no waba_id (legacy rows from before
  // we required it).
  //
  // A failure here used to be swallowed with a console.warn, which
  // left the user with a green "connected" banner and a webhook that
  // never fired. Without this subscription Meta delivers nothing, so
  // treat it as a failed connect and say why (issue #505). Nothing
  // has been written yet, so the user just fixes the cause and saves
  // again.
  let subscribedAppsAt: string | null = null
  if (waba_id) {
    try {
      await subscribeWabaToApp({
        wabaId: waba_id,
        accessToken: access_token,
      })
      subscribedAppsAt = new Date().toISOString()
    } catch (err) {
      return metaFailure(err, 'subscribe_waba', metaCtx)
    }
  }

  // Persist everything in one shot. If /register failed we still
  // store the credentials and the error so the UI can guide the
  // user through a retry.
  const baseRow = {
    phone_number_id,
    waba_id: waba_id || null,
    access_token: encryptedAccessToken,
    verify_token: encryptedVerifyToken,
    status: registrationError ? 'disconnected' : 'connected',
    connected_at: registrationError ? null : new Date().toISOString(),
    registered_at: registrationError ? null : registeredAt,
    subscribed_apps_at: subscribedAppsAt ?? null,
    last_registration_error: registrationError,
    updated_at: new Date().toISOString(),
  }

  if (existing) {
    const { error: updateError } = await supabase
      .from('whatsapp_config')
      .update(baseRow)
      .eq('account_id', accountId)

    if (updateError) {
      console.error('Error updating whatsapp_config:', updateError)
      return NextResponse.json(
        { error: t('whatsappConfig.updateFailed') },
        { status: 500 }
      )
    }
  } else {
    // Insert with both columns: `account_id` is the tenancy key
    // (NOT NULL post-017, UNIQUE so duplicates trip the constraint
    // up-front), `user_id` is the audit column identifying which
    // member of the account saved the config.
    const { error: insertError } = await supabase
      .from('whatsapp_config')
      .insert({
        account_id: accountId,
        user_id: userId,
        ...baseRow,
      })

    if (insertError) {
      console.error('Error inserting whatsapp_config:', insertError)
      return NextResponse.json(
        { error: t('whatsappConfig.saveFailed') },
        { status: 500 }
      )
    }
  }

  if (registrationError) {
    // Save succeeded but the number isn't actually live. Return
    // 200 with a structured error so the UI can show the specific
    // remediation step instead of a generic toast.
    return NextResponse.json({
      success: false,
      saved: true,
      registered: false,
      registration_error: registrationError,
      error: registrationError,
      meta: registrationMeta,
      phone_info: phoneInfo,
    })
  }

  return NextResponse.json({
    success: true,
    saved: true,
    registered: registeredAt != null,
    // Credentials are valid and saved, but inbound webhook
    // registration was skipped because no PIN was supplied (e.g. a
    // Meta test number). The UI shows the "Not registered" banner
    // rather than claiming the number is fully live.
    registration_skipped: registrationSkipped,
    phone_info: phoneInfo,
  })
}
