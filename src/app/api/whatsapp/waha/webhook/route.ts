import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { wahaRequest, wahaWebhookSecret } from '@/lib/whatsapp/waha/client'
import { verifyWahaSignature } from '@/lib/whatsapp/waha/signature'
import { phoneFromJid, wahaPhoneNumberId } from '@/lib/whatsapp/waha/ids'
import {
  connectionFromSessionStatus,
  metaBodyForAck,
  metaBodyForMessage,
  senderOf,
  type MetaWebhookBody,
  type WahaWebhookEvent,
} from '@/lib/whatsapp/waha/inbound'
import { POST as metaWebhookPost } from '../../webhook/route'

export const maxDuration = 60

/**
 * POST /api/whatsapp/waha/webhook
 *
 * Events from WAHA (WhatsApp linked by QR). Each one is checked against
 * WAHA's HMAC (X-Webhook-Hmac, SHA-512 with WAHA_WEBHOOK_SECRET), turned
 * into the body Meta would have sent, signed like Meta signs it and
 * handed to the regular WhatsApp webhook, so everything downstream
 * (contacts, inbox, assistant, flows) is shared with the Meta path.
 *
 * session.status events keep whatsapp_config.status in step, which is
 * what the inbox banner and the health chip read.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _adminClient
}

async function forwardToMetaWebhook(body: MetaWebhookBody): Promise<void> {
  const secret = parseAppSecrets(process.env.META_APP_SECRET)[0]
  if (!secret) {
    console.error('[waha] META_APP_SECRET is not set: the WhatsApp webhook would reject the message')
    return
  }
  const raw = JSON.stringify(body)
  const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')
  const res = await metaWebhookPost(
    new Request('http://localhost/api/whatsapp/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body: raw,
    }),
  )
  if (!res.ok) console.error('[waha] WhatsApp webhook refused the translated event:', res.status)
}

async function resolveLidPhone(session: string, lid: string): Promise<string | null> {
  const r = await wahaRequest<{ pn?: string }>('GET', `/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`)
  return r.status === 200 && typeof r.data?.pn === 'string' ? phoneFromJid(r.data.pn) : null
}

async function updateConnection(session: string, status: 'connected' | 'disconnected') {
  const patch: Record<string, unknown> = { status, updated_at: new Date().toISOString() }
  if (status === 'connected') {
    patch.connected_at = new Date().toISOString()
    patch.last_registration_error = null
  }
  const { error } = await supabaseAdmin()
    .from('whatsapp_config')
    .update(patch)
    .eq('phone_number_id', wahaPhoneNumberId(session))
  if (error) console.error('[waha] could not update the connection status:', error.message)
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  if (!verifyWahaSignature(rawBody, request.headers.get('x-webhook-hmac'), wahaWebhookSecret())) {
    console.warn('[waha] rejected webhook with an invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let event: WahaWebhookEvent
  try {
    event = JSON.parse(rawBody) as WahaWebhookEvent
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const session = typeof event.session === 'string' && event.session ? event.session : 'default'
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : null

  try {
    if (event.event === 'session.status') {
      const status = connectionFromSessionStatus(payload?.status)
      if (status) await updateConnection(session, status)
    } else if (event.event === 'message' && payload) {
      const sender = await senderOf(payload, (lid) => resolveLidPhone(session, lid))
      const body = sender ? metaBodyForMessage(session, payload, sender) : null
      if (body) await forwardToMetaWebhook(body)
    } else if (event.event === 'message.ack' && payload) {
      const body = metaBodyForAck(session, payload)
      if (body) await forwardToMetaWebhook(body)
    }
  } catch (err) {
    // 200 anyway: a retry would replay the same failure.
    console.error('[waha] webhook handling failed:', err instanceof Error ? err.message : err)
  }
  return NextResponse.json({ ok: true })
}
