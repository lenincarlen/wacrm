// ============================================================
// /api/meta/webhook — Facebook Messenger + Instagram Direct.
//
// Callback URL for the Meta app's `page` and `instagram` webhook
// subscriptions. WhatsApp keeps its own route (/api/whatsapp/webhook).
//
//   GET  — Meta's subscription handshake. The verify token is the app
//          operator's META_WEBHOOK_VERIFY_TOKEN (or the token derived
//          from META_APP_SECRET, see lib/meta/verify-token): Meta configures one
//          callback per app, not per page.
//   POST — X-Hub-Signature-256 checked against META_APP_SECRET (same
//          helper as WhatsApp), acknowledged immediately, processed in
//          `after()` so Meta's ~20 s timeout never triggers retries.
// ============================================================

import { NextResponse, after } from 'next/server'

import { supabaseAdmin } from '@/lib/channels/admin-client'
import { fetchMetaUserProfile } from '@/lib/channels/meta-graph'
import { processMetaWebhookEvents } from '@/lib/channels/meta-inbound'
import { dispatchInboundToBot } from '@/lib/assistant/engine'
import { parseMetaWebhook } from '@/lib/channels/meta-webhook'
import { webhookVerifyToken } from '@/lib/meta/verify-token'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { decrypt } from '@/lib/whatsapp/encryption'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'

// The `after()` work runs within this route's max duration.
export const maxDuration = 60

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const challenge = searchParams.get('hub.challenge')
  const presented = searchParams.get('hub.verify_token')

  if (mode !== 'subscribe' || !challenge || !presented) {
    return NextResponse.json({ error: 'Missing verification parameters' }, { status: 400 })
  }

  const expected = webhookVerifyToken()
  if (!expected) {
    console.error('[meta-webhook] no verify token (META_WEBHOOK_VERIFY_TOKEN or META_APP_SECRET) — cannot verify subscription')
    return NextResponse.json({ error: 'Verification not configured' }, { status: 403 })
  }
  if (!verifyTokenMatches(expected, presented)) {
    return NextResponse.json({ error: 'Verification token mismatch' }, { status: 403 })
  }

  return new Response(challenge, {
    status: 200,
    headers: { 'Content-Type': 'text/plain' },
  })
}

export async function POST(request: Request) {
  // Raw bytes first: the HMAC covers exactly what Meta sent.
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  if (!verifyMetaWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))) {
    console.warn('[meta-webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const events = parseMetaWebhook(body)
  if (events.length > 0) {
    after(async () => {
      // AI replies wait out the batching debounce, so run them side by
      // side instead of holding up the rest of this delivery's events.
      const aiReplies: Promise<void>[] = []
      await processMetaWebhookEvents(events, {
        db: supabaseAdmin(),
        decryptToken: decrypt,
        fetchProfile: fetchMetaUserProfile,
        dispatchEvent: dispatchWebhookEvent,
        onMessageStored: async (message) => {
          aiReplies.push(
            dispatchInboundToBot({
              accountId: message.accountId,
              conversationId: message.conversationId,
              contactId: message.contactId,
              configOwnerUserId: message.connection.user_id,
              inboundMessageId: message.mid,
              channel: message.channel,
              text: message.text,
              interactiveReplyId: message.interactiveReplyId,
              contentType: message.contentType,
            }),
          )
        },
      })
      await Promise.all(aiReplies)
    })
  }

  return NextResponse.json({ status: 'received' }, { status: 200 })
}
