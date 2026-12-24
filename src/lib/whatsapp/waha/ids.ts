// Identifiers that let WAHA (WhatsApp HTTP API, a linked device of the
// phone's WhatsApp app) travel through code written for Meta's Cloud API.
//
// The rest of the CRM keeps speaking Meta's shapes: a phone_number_id, a
// "wamid…" message id, a media id, a BSUID for customers without a
// visible phone. Each of those gets a WAHA flavour here that no real
// Meta id can collide with (Meta's ids are digits or `wamid.HB…`), and
// that carries enough to go back to WAHA without a lookup table.
//
// Pure: no network, no env.

/** Prefix of the phone_number_id saved in whatsapp_config for a WAHA connection. */
export const WAHA_PHONE_PREFIX = 'waha:'

/** WAHA Core runs a single session, always called "default". */
export const WAHA_DEFAULT_SESSION = 'default'

const WAMID_PREFIX = 'wamid.waha.'
const MEDIA_PREFIX = 'waha.'
/**
 * Pseudo-BSUID for a customer WhatsApp only shows as `…@lid` (no phone).
 * Shaped like Meta's BSUIDs (`CC.digits`) so the contact code keys the
 * contact on it and sends back to it, exactly as it does for usernames.
 */
const LID_BSUID_PREFIX = 'LD.'

export function wahaPhoneNumberId(session: string = WAHA_DEFAULT_SESSION): string {
  return `${WAHA_PHONE_PREFIX}${session}`
}

export function isWahaPhoneNumberId(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(WAHA_PHONE_PREFIX) && value.length > WAHA_PHONE_PREFIX.length
}

/** "waha:default" → "default"; null for anything else. */
export function sessionFromPhoneNumberId(value: string | null | undefined): string | null {
  return isWahaPhoneNumberId(value) ? (value as string).slice(WAHA_PHONE_PREFIX.length) : null
}

function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url')
}

function unb64url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  try {
    return Buffer.from(text, 'base64url').toString('utf8')
  } catch {
    return null
  }
}

/**
 * WAHA's serialized message id ("false_34600111222@c.us_3EB0A1…") as a
 * Meta-style wamid. The serialized id holds the chat, so read receipts,
 * "typing…", replies and reactions can go back to the right chat.
 */
export function wamidFromWaha(serialized: string): string {
  return `${WAMID_PREFIX}${b64url(serialized)}`
}

export function wahaFromWamid(wamid: string | null | undefined): string | null {
  if (typeof wamid !== 'string' || !wamid.startsWith(WAMID_PREFIX)) return null
  return unb64url(wamid.slice(WAMID_PREFIX.length))
}

/** "false_34600111222@c.us_3EB0A1" → "34600111222@c.us". */
export function chatFromSerialized(serialized: string): string | null {
  const parts = serialized.split('_')
  if (parts.length < 3) return null
  const chat = parts[1]
  return chat && chat.includes('@') ? chat : null
}

export interface WahaMediaRef {
  /** Path on the WAHA server, always under /api/files/. */
  path: string
  mime: string | null
}

/** A downloadable WAHA file as a Meta-style media id. */
export function mediaIdFromWaha(ref: WahaMediaRef): string {
  return `${MEDIA_PREFIX}${b64url(JSON.stringify({ p: ref.path, m: ref.mime }))}`
}

export function wahaFromMediaId(mediaId: string | null | undefined): WahaMediaRef | null {
  if (typeof mediaId !== 'string' || !mediaId.startsWith(MEDIA_PREFIX)) return null
  const raw = unb64url(mediaId.slice(MEDIA_PREFIX.length))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { p?: unknown; m?: unknown }
    if (typeof parsed.p !== 'string' || !parsed.p.startsWith('/api/files/') || parsed.p.includes('..')) return null
    return { path: parsed.p, mime: typeof parsed.m === 'string' && parsed.m ? parsed.m : null }
  } catch {
    return null
  }
}

/** Phone of a WhatsApp chat id: "34600111222@c.us" / "34600111222:5@s.whatsapp.net" → "34600111222". */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (typeof jid !== 'string') return null
  const m = jid.match(/^(\d{6,15})(?::\d+)?@(s\.whatsapp\.net|c\.us)$/)
  return m ? m[1] : null
}

/** "123456789@lid" (optionally with ":device") → "123456789". */
export function lidFromJid(jid: string | null | undefined): string | null {
  if (typeof jid !== 'string') return null
  const m = jid.match(/^(\d+)(?::\d+)?@lid$/)
  return m ? m[1] : null
}

/** Groups, broadcasts, status updates and channels are never the CRM's. */
export function isIgnoredJid(jid: string | null | undefined): boolean {
  return typeof jid !== 'string' || !jid || /@(g\.us|broadcast|newsletter)$/.test(jid) || jid === 'status@broadcast'
}

export function bsuidFromLid(lid: string): string {
  return `${LID_BSUID_PREFIX}${lid}`
}

export function lidFromBsuid(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.startsWith(LID_BSUID_PREFIX)) return null
  const lid = value.slice(LID_BSUID_PREFIX.length)
  return /^\d+$/.test(lid) ? lid : null
}

/**
 * The WAHA chat id for a Meta-style recipient: a phone ("34600111222")
 * or one of our lid pseudo-BSUIDs. null when it is neither.
 */
export function chatIdForRecipient(recipient: string | null | undefined): string | null {
  const lid = lidFromBsuid(recipient)
  if (lid) return `${lid}@lid`
  const raw = String(recipient ?? '').trim()
  // A Meta BSUID ("ES.123…") has no WAHA chat: only phones and our lid ids do.
  if (/[A-Za-z]/.test(raw)) return null
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 15 ? `${digits}@c.us` : null
}
