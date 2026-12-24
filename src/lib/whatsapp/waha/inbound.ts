// WAHA webhook events → the webhook bodies Meta would have sent.
//
// The translated body is handed to the regular WhatsApp webhook
// (/api/whatsapp/webhook), so contacts, conversations, the assistant,
// flows and automations run exactly as they do for Meta deliveries.
//
// Pure except for `resolveLidPhone`, which the caller injects.

import {
  bsuidFromLid,
  isIgnoredJid,
  lidFromJid,
  mediaIdFromWaha,
  phoneFromJid,
  wahaPhoneNumberId,
  wamidFromWaha,
} from './ids'

type Json = Record<string, unknown>

/** Messages older than this are history WhatsApp replays on (re)linking: never answered. */
export const MAX_MESSAGE_AGE_S = 24 * 60 * 60

export interface WahaWebhookEvent {
  event?: string
  session?: string
  me?: { id?: string; lid?: string } | null
  payload?: Json
}

export interface MetaWebhookBody {
  object: 'whatsapp_business_account'
  entry: Array<{ id: string; changes: Array<{ field: 'messages'; value: Json }> }>
}

/** Unwraps ephemeral / view-once / captioned-document envelopes. */
const ENVELOPES = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage']

function unwrap(message: unknown): Json | null {
  let m = message && typeof message === 'object' && !Array.isArray(message) ? (message as Json) : null
  for (let i = 0; i < 5 && m; i++) {
    const key = ENVELOPES.find((k) => (m?.[k] as Json | undefined)?.message)
    if (!key) break
    m = (m[key] as Json).message as Json
  }
  return m
}

/** The WhatsApp proto message inside a WAHA payload (GOWS: _data.Message, NOWEB: _data.message). */
function protoOf(p: Json): Json | null {
  const d = p._data as Json | undefined
  if (!d || typeof d !== 'object') return null
  return unwrap(d.Message ?? d.message)
}

/** Field lookup ignoring case (GOWS writes "Caption", others "caption"). */
function field(obj: unknown, name: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined
  const o = obj as Json
  if (name in o) return o[name]
  const key = Object.keys(o).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? o[key] : undefined
}

const PROTO_TYPES: Record<string, string | null> = {
  conversation: 'text',
  extendedTextMessage: 'text',
  audioMessage: 'audio',
  imageMessage: 'image',
  videoMessage: 'video',
  ptvMessage: 'video',
  documentMessage: 'document',
  stickerMessage: 'sticker',
  locationMessage: 'location',
  liveLocationMessage: 'location',
  contactMessage: 'contacts',
  contactsArrayMessage: 'contacts',
  // Control messages, not something the customer wrote.
  reactionMessage: null,
  protocolMessage: null,
  pollUpdateMessage: null,
  editedMessage: null,
  senderKeyDistributionMessage: null,
  messageContextInfo: null,
}

function typeFromWaha(p: Json): string {
  const media = p.media as Json | undefined
  const mime = typeof media?.mimetype === 'string' ? media.mimetype : ''
  if (p.hasMedia) {
    if (mime.startsWith('audio/')) return 'audio'
    if (mime === 'image/webp') return 'sticker'
    if (mime.startsWith('image/')) return 'image'
    if (mime.startsWith('video/')) return 'video'
    return 'document'
  }
  if (p.location) return 'location'
  if (typeof p.body === 'string' && p.body.trim()) return 'text'
  return 'unsupported'
}

function seconds(ts: unknown): number {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return Math.floor(Date.now() / 1000)
  return Math.floor(n > 1e12 ? n / 1000 : n)
}

export function pushNameOf(p: Json): string {
  const d = (p._data ?? {}) as Json
  const info = d.Info as Json | undefined
  const inner = d._data as Json | undefined
  const name = info?.PushName ?? d.pushName ?? d.notifyName ?? inner?.notifyName
  return typeof name === 'string' ? name.trim().slice(0, 80) : ''
}

/** Phone alternatives WAHA engines put next to a @lid sender. */
export function altPhoneOf(p: Json): string | null {
  const d = (p._data ?? {}) as Json
  const info = d.Info as Json | undefined
  const key = d.key as Json | undefined
  const candidates = [info?.SenderAlt, info?.ChatAlt, key?.remoteJidAlt, key?.senderPn, info?.Sender]
  for (const c of candidates) {
    const phone = typeof c === 'string' ? phoneFromJid(c) : null
    if (phone) return phone
  }
  return null
}

/** Path of a WAHA-hosted media file ("/api/files/…"), whatever host WAHA thinks it has. */
function mediaPath(p: Json): string | null {
  const url = (p.media as Json | undefined)?.url
  if (typeof url !== 'string' || !url) return null
  try {
    const path = new URL(url, 'http://waha.local').pathname
    return path.startsWith('/api/files/') && !path.includes('..') ? path : null
  } catch {
    return null
  }
}

export interface InboundSender {
  phone: string | null
  lid: string | null
}

/**
 * The Meta `messages[]` entry for a WAHA message payload, or null when it
 * isn't a customer message the CRM should see.
 */
export function metaMessageFrom(p: Json, sender: InboundSender, nowS: number = Math.floor(Date.now() / 1000)): Json | null {
  if (typeof p.id !== 'string' || !p.id) return null
  if (p.fromMe) return null
  if (!sender.phone && !sender.lid) return null
  const ts = seconds(p.timestamp)
  if (nowS - ts > MAX_MESSAGE_AGE_S) return null

  const proto = protoOf(p)
  const keys = proto ? Object.keys(proto).filter((k) => proto[k] !== null && proto[k] !== undefined) : []
  const useful = keys.find((k) => PROTO_TYPES[k])
  let type: string | null
  if (useful) type = PROTO_TYPES[useful] as string
  else if (keys.some((k) => k in PROTO_TYPES)) type = null
  else type = keys.length > 0 ? 'unsupported' : typeFromWaha(p)
  if (type === null) return null

  const base: Json = {
    id: wamidFromWaha(p.id),
    timestamp: String(ts),
    ...(sender.phone ? { from: sender.phone } : {}),
    ...(sender.lid ? { from_user_id: bsuidFromLid(sender.lid) } : {}),
  }

  if (type === 'text') {
    const text = proto
      ? (proto.conversation ?? (proto.extendedTextMessage as Json | undefined)?.text ?? p.body ?? '')
      : (p.body ?? '')
    if (typeof text !== 'string' || !text.trim()) return null
    return { ...base, type: 'text', text: { body: text } }
  }

  if (type === 'location') {
    const loc = (proto?.locationMessage ?? proto?.liveLocationMessage ?? p.location ?? {}) as Json
    const lat = Number(field(loc, 'degreesLatitude') ?? field(loc, 'latitude'))
    const lng = Number(field(loc, 'degreesLongitude') ?? field(loc, 'longitude'))
    return {
      ...base,
      type: 'location',
      location: Number.isFinite(lat) && Number.isFinite(lng) ? { latitude: lat, longitude: lng } : {},
    }
  }

  if (type === 'unsupported' || type === 'contacts') return { ...base, type: 'unsupported' }

  // Media: image / video / audio / document / sticker.
  const protoMedia = proto ? (proto[useful ?? ''] as Json | undefined) : undefined
  const protoMime = field(protoMedia, 'mimetype')
  const wahaMime = (p.media as Json | undefined)?.mimetype
  const mime =
    typeof protoMime === 'string' && protoMime
      ? protoMime
      : typeof wahaMime === 'string' && wahaMime
        ? wahaMime
        : null
  const path = mediaPath(p)
  const media: Json = { ...(path ? { id: mediaIdFromWaha({ path, mime }) } : {}), ...(mime ? { mime_type: mime } : {}) }
  const caption = field(protoMedia, 'caption') ?? (typeof p.body === 'string' && p.body.trim() ? p.body : undefined)
  if (typeof caption === 'string' && caption.trim() && type !== 'audio' && type !== 'sticker') media.caption = caption
  if (type === 'document') {
    const name = field(protoMedia, 'fileName') ?? (p.media as Json | undefined)?.filename
    if (typeof name === 'string' && name) media.filename = name
  }
  if (type === 'audio') {
    const ptt = field(protoMedia, 'ptt')
    media.voice = ptt === undefined ? /opus/.test(mime ?? '') : !!ptt
  }
  if (!path) {
    // No downloadable file (WAHA didn't fetch it): keep the caption as text if there is one.
    if (typeof media.caption === 'string') return { ...base, type: 'text', text: { body: media.caption } }
    return { ...base, type: 'unsupported' }
  }
  return { ...base, type, [type]: media }
}

/** Who wrote: phone when WhatsApp shows it, plus the @lid when that's how the chat is addressed. */
export async function senderOf(
  p: Json,
  resolveLidPhone: (lid: string) => Promise<string | null>,
): Promise<InboundSender | null> {
  const from = typeof p.from === 'string' ? p.from : ''
  if (isIgnoredJid(from)) return null
  const phone = phoneFromJid(from)
  if (phone) return { phone, lid: null }
  const lid = lidFromJid(from)
  if (!lid) return null
  const alt = altPhoneOf(p) ?? (await resolveLidPhone(lid).catch(() => null))
  return { phone: alt, lid }
}

function envelope(session: string, value: Json): MetaWebhookBody {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: `waha-${session}`,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '', phone_number_id: wahaPhoneNumberId(session) },
              ...value,
            },
          },
        ],
      },
    ],
  }
}

/** A Meta webhook body for one inbound WAHA message, or null to drop it. */
export function metaBodyForMessage(session: string, p: Json, sender: InboundSender, nowS?: number): MetaWebhookBody | null {
  const message = metaMessageFrom(p, sender, nowS)
  if (!message) return null
  const name = pushNameOf(p)
  const contact: Json = {
    ...(sender.phone ? { wa_id: sender.phone } : {}),
    ...(sender.lid ? { user_id: bsuidFromLid(sender.lid) } : {}),
    profile: { name },
  }
  return envelope(session, { contacts: [contact], messages: [message] })
}

/** WAHA ack levels → Meta delivery statuses. */
export function statusFromAck(ack: unknown): 'sent' | 'delivered' | 'read' | 'failed' | null {
  const n = Number(ack)
  if (n === -1) return 'failed'
  if (n === 1) return 'sent'
  if (n === 2) return 'delivered'
  if (n === 3 || n === 4) return 'read'
  return null
}

/** A Meta status webhook body for a WAHA message.ack on one of our sends, or null. */
export function metaBodyForAck(session: string, p: Json): MetaWebhookBody | null {
  if (typeof p.id !== 'string' || !p.id || !p.fromMe) return null
  const status = statusFromAck(p.ack)
  if (!status) return null
  const to = typeof p.to === 'string' ? p.to : typeof p.from === 'string' ? p.from : ''
  const recipient = phoneFromJid(to) ?? (lidFromJid(to) ? bsuidFromLid(lidFromJid(to) as string) : '')
  return envelope(session, {
    statuses: [
      {
        id: wamidFromWaha(p.id),
        status,
        timestamp: String(seconds(p.timestamp)),
        recipient_id: recipient,
      },
    ],
  })
}

/** connected / disconnected for a WAHA session.status, or null for transitional states. */
export function connectionFromSessionStatus(status: unknown): 'connected' | 'disconnected' | null {
  if (status === 'WORKING') return 'connected'
  if (status === 'FAILED' || status === 'STOPPED' || status === 'SCAN_QR_CODE') return 'disconnected'
  return null
}
