import { createHmac } from 'node:crypto'

// Token Meta presents in the webhook subscription handshake
// (hub.verify_token). META_WEBHOOK_VERIFY_TOKEN wins when set; otherwise
// it is derived from the app secret, so a deploy that registers its
// webhooks automatically needs no extra hand-typed value. The derived
// token never leaves the server except in the subscription request to
// Meta, and changes whenever the app secret does.

const DERIVATION_LABEL = 'wacrm:meta-webhook-verify-token:v1'

export function webhookVerifyToken(): string | null {
  const explicit = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim()
  if (explicit) return explicit
  const secret = process.env.META_APP_SECRET?.split(',')[0]?.trim()
  if (!secret) return null
  return createHmac('sha256', secret).update(DERIVATION_LABEL).digest('hex')
}
