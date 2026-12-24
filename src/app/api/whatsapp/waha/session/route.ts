import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isWahaPhoneNumberId, wahaPhoneNumberId } from '@/lib/whatsapp/waha/ids'
import {
  getWahaQr,
  getWahaSessionState,
  logoutWahaSession,
  missingWahaEnv,
  startWahaSession,
} from '@/lib/whatsapp/waha/session'

/**
 * WhatsApp linked by QR through WAHA.
 *
 * GET  → { missing_env, active, state, qr }
 *        `active` = this account's whatsapp_config points at WAHA.
 *        `qr` (PNG data URL) only while WhatsApp is asking for a scan.
 * POST { action: 'start' }  → points whatsapp_config at WAHA (replacing a
 *        Meta number, if any) and starts the session with our webhook.
 * POST { action: 'logout' } → unlinks the phone and deletes the session.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data: config } = await supabase
      .from('whatsapp_config')
      .select('phone_number_id, status')
      .eq('account_id', accountId)
      .maybeSingle()
    const missing = missingWahaEnv()
    const active = isWahaPhoneNumberId(config?.phone_number_id)
    const state = await getWahaSessionState()
    const qr = active && state.phase === 'qr' ? await getWahaQr() : null

    // Keep the stored status (inbox banner) honest if a webhook was missed.
    const desired =
      state.phase === 'connected'
        ? 'connected'
        : state.phase === 'qr' || state.phase === 'failed' || state.phase === 'stopped'
          ? 'disconnected'
          : null
    if (active && desired && desired !== config?.status) {
      await supabase.from('whatsapp_config').update({ status: desired }).eq('account_id', accountId)
    }
    return NextResponse.json({ missing_env: missing, active, state, qr })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => ({}))) as { action?: string }

    if (body.action === 'start') {
      const missing = missingWahaEnv()
      if (missing.length) {
        return NextResponse.json({ error: 'missing_env', missing_env: missing }, { status: 400 })
      }
      const now = new Date().toISOString()
      const { error } = await supabase.from('whatsapp_config').upsert(
        {
          account_id: accountId,
          user_id: userId,
          phone_number_id: wahaPhoneNumberId(),
          waba_id: null,
          // WAHA's key lives in the environment; this column is NOT NULL.
          access_token: encrypt('waha'),
          verify_token: null,
          status: 'disconnected',
          registered_at: now,
          last_registration_error: null,
          updated_at: now,
        },
        { onConflict: 'account_id' },
      )
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      try {
        await startWahaSession()
      } catch (err) {
        return NextResponse.json(
          { error: 'waha_unreachable', message: err instanceof Error ? err.message : String(err) },
          { status: 502 },
        )
      }
      return NextResponse.json({ ok: true, state: await getWahaSessionState() })
    }

    if (body.action === 'logout') {
      await logoutWahaSession()
      await supabase
        .from('whatsapp_config')
        .update({ status: 'disconnected' })
        .eq('account_id', accountId)
        .like('phone_number_id', 'waha:%')
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ error: 'unknown_action' }, { status: 400 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
