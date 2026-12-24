import crypto from 'node:crypto'

/**
 * WAHA signs each webhook body with HMAC-SHA512 (hex) using the key set
 * in the session's webhook config, and sends it as `X-Webhook-Hmac`.
 * No secret configured → every request is rejected (fail closed).
 */
export function verifyWahaSignature(rawBody: string, header: string | null, secret: string | null): boolean {
  if (!secret || !header) return false
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex')
  const a = Buffer.from(header.trim().toLowerCase())
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
