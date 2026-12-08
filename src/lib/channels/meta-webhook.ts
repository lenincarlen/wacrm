// ============================================================
// Messenger Platform webhook parser (Facebook Messenger + Instagram).
//
// Pure: turns Meta's `{ object, entry[].messaging[] }` payload into a
// flat list of normalised events, so the route and the DB code never
// read Meta's shapes directly. Unknown or irrelevant entries (echoes of
// our own sends, opt-ins, handover/standby, reactions) are dropped.
//
// Both objects share the `messaging[]` shape:
//   object: 'page'      → entry.id = Page ID,       sender.id = PSID
//   object: 'instagram' → entry.id = IG account ID, sender.id = IGSID
// Timestamps are milliseconds for both.
// ============================================================

import type { MetaSocialChannel } from './types'

export type MetaAttachmentType = 'image' | 'video' | 'audio' | 'file' | 'other'

export interface MetaAttachment {
  type: MetaAttachmentType
  /** Meta's original type string (e.g. 'story_mention'), for display. */
  rawType: string
  url: string | null
}

interface MetaEventBase {
  channel: MetaSocialChannel
  /** Page ID (Messenger) or Instagram account ID — routes to a connection. */
  recipientId: string
  /** PSID (Messenger) or IGSID (Instagram) of the customer. */
  senderId: string
}

export interface MetaMessageEvent extends MetaEventBase {
  kind: 'message'
  /** Meta message ID. Synthesised for postbacks that arrive without one. */
  mid: string
  timestampMs: number
  text: string | null
  attachments: MetaAttachment[]
  /** Payload of a tapped quick reply. */
  quickReplyPayload: string | null
  /** Tapped button (postback). */
  postback: { payload: string; title: string } | null
  /** Meta ID of the message this one replies to. */
  replyToMid: string | null
  /** Instagram: content Meta can't deliver through the API. */
  unsupported: boolean
}

export interface MetaReadEvent extends MetaEventBase {
  kind: 'read'
  /** Messenger: everything sent up to this time was read. */
  watermarkMs: number | null
  /** Instagram: the specific message that was read. */
  mid: string | null
}

export interface MetaDeliveryEvent extends MetaEventBase {
  kind: 'delivery'
  mids: string[]
  watermarkMs: number | null
}

export type MetaWebhookEvent = MetaMessageEvent | MetaReadEvent | MetaDeliveryEvent

type Json = Record<string, unknown>

function obj(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

function channelForObject(object: unknown): MetaSocialChannel | null {
  if (object === 'page') return 'messenger'
  if (object === 'instagram') return 'instagram'
  return null
}

function attachmentType(raw: string): MetaAttachmentType {
  switch (raw) {
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
      return raw
    default:
      return 'other'
  }
}

function parseAttachments(value: unknown): MetaAttachment[] {
  if (!Array.isArray(value)) return []
  const out: MetaAttachment[] = []
  for (const item of value) {
    const a = obj(item)
    const rawType = str(a?.type)
    if (!a || !rawType) continue
    out.push({
      type: attachmentType(rawType),
      rawType,
      url: str(obj(a.payload)?.url),
    })
  }
  return out
}

function parseMessaging(
  channel: MetaSocialChannel,
  entryId: string,
  item: Json,
): MetaWebhookEvent | null {
  const senderId = str(obj(item.sender)?.id)
  // The routing key is the business side. entry.id is always it; recipient
  // is the same value on customer → business events.
  const recipientId = str(obj(item.recipient)?.id) ?? entryId
  if (!senderId) return null
  const base = { channel, recipientId, senderId }
  const timestampMs = num(item.timestamp) ?? Date.now()

  const message = obj(item.message)
  if (message) {
    // Echo of something the business sent (from this app or Meta's own
    // inbox). Our own sends are recorded when we send them.
    if (message.is_echo === true) return null
    if (message.is_deleted === true) return null
    const mid = str(message.mid)
    if (!mid) return null
    return {
      kind: 'message',
      ...base,
      mid,
      timestampMs,
      text: str(message.text),
      attachments: parseAttachments(message.attachments),
      quickReplyPayload: str(obj(message.quick_reply)?.payload),
      postback: null,
      replyToMid: str(obj(message.reply_to)?.mid),
      unsupported: message.is_unsupported === true,
    }
  }

  const postback = obj(item.postback)
  if (postback) {
    const payload = str(postback.payload)
    if (!payload) return null
    const title = str(postback.title) ?? payload
    return {
      kind: 'message',
      ...base,
      // Postbacks may lack a mid; a deterministic stand-in keeps Meta's
      // retries idempotent against the (conversation, message_id) index.
      mid: str(postback.mid) ?? `postback:${senderId}:${timestampMs}`,
      timestampMs,
      text: title,
      attachments: [],
      quickReplyPayload: null,
      postback: { payload, title },
      replyToMid: null,
      unsupported: false,
    }
  }

  const read = obj(item.read)
  if (read) {
    return {
      kind: 'read',
      ...base,
      watermarkMs: num(read.watermark),
      mid: str(read.mid),
    }
  }

  const delivery = obj(item.delivery)
  if (delivery) {
    const mids = Array.isArray(delivery.mids)
      ? delivery.mids.filter((m): m is string => typeof m === 'string' && m !== '')
      : []
    return {
      kind: 'delivery',
      ...base,
      mids,
      watermarkMs: num(delivery.watermark),
    }
  }

  return null
}

/** Parse a Messenger / Instagram webhook body. Never throws. */
export function parseMetaWebhook(body: unknown): MetaWebhookEvent[] {
  const root = obj(body)
  const channel = channelForObject(root?.object)
  if (!root || !channel || !Array.isArray(root.entry)) return []

  const events: MetaWebhookEvent[] = []
  for (const rawEntry of root.entry) {
    const entry = obj(rawEntry)
    const entryId = str(entry?.id)
    if (!entry || !entryId || !Array.isArray(entry.messaging)) continue
    for (const rawItem of entry.messaging) {
      const item = obj(rawItem)
      if (!item) continue
      const event = parseMessaging(channel, entryId, item)
      if (event) events.push(event)
    }
  }
  return events
}

/** messages.content_type values (CHECK from migrations 001/010). */
export type InboundContentType = 'text' | 'image' | 'video' | 'audio' | 'document' | 'interactive'

export interface InboundMessageContent {
  contentType: InboundContentType
  contentText: string | null
  mediaUrl: string | null
  interactiveReplyId: string | null
  /** Short label for the inbox preview when there is no text. */
  previewText: string
  errorTitle: string | null
}

const MEDIA_CONTENT_TYPE: Record<MetaAttachmentType, InboundContentType | null> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
  other: null,
}

/**
 * Map a parsed message onto the columns of a `messages` row. A tapped
 * quick reply or button becomes an `interactive` message carrying its
 * payload, the same way WhatsApp list/button replies are stored. Only
 * the first attachment is kept: the (conversation, message_id) unique
 * index allows one row per Meta message.
 */
export function toInboundContent(event: MetaMessageEvent): InboundMessageContent {
  if (event.postback) {
    return {
      contentType: 'interactive',
      contentText: event.postback.title,
      mediaUrl: null,
      interactiveReplyId: event.postback.payload,
      previewText: event.postback.title,
      errorTitle: null,
    }
  }
  if (event.quickReplyPayload) {
    const text = event.text ?? event.quickReplyPayload
    return {
      contentType: 'interactive',
      contentText: text,
      mediaUrl: null,
      interactiveReplyId: event.quickReplyPayload,
      previewText: text,
      errorTitle: null,
    }
  }

  const first = event.attachments[0]
  if (first) {
    const mediaType = MEDIA_CONTENT_TYPE[first.type]
    if (mediaType && first.url) {
      return {
        contentType: mediaType,
        contentText: event.text,
        mediaUrl: first.url,
        interactiveReplyId: null,
        previewText: event.text ?? `[${first.rawType}]`,
        errorTitle: null,
      }
    }
    // Story mentions/replies, shares, stickers without a URL, etc.
    return {
      contentType: 'text',
      contentText: event.text ?? `[${first.rawType}]`,
      mediaUrl: null,
      interactiveReplyId: null,
      previewText: event.text ?? `[${first.rawType}]`,
      errorTitle: null,
    }
  }

  if (event.unsupported) {
    return {
      contentType: 'text',
      contentText: event.text,
      mediaUrl: null,
      interactiveReplyId: null,
      previewText: event.text ?? '[unsupported]',
      errorTitle: 'Message type not supported by the Instagram API',
    }
  }

  return {
    contentType: 'text',
    contentText: event.text,
    mediaUrl: null,
    interactiveReplyId: null,
    previewText: event.text ?? '',
    errorTitle: null,
  }
}
