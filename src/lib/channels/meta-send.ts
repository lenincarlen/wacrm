// ============================================================
// Outbound Messenger / Instagram messages through Meta's Send API
// (POST /{page-id}/messages with the page access token — Instagram
// messaging goes through the linked Facebook page the same way).
//
// The WhatsApp message shapes the CRM already speaks are mapped onto
// what these channels support:
//   text         → text (split when over the channel's length cap)
//   image/video/audio/document → attachment (+ caption as a text)
//   interactive  → text with quick replies (max 13, title ≤ 20 chars)
//   template     → not available (WhatsApp-only concept)
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { META_GRAPH_BASE } from './meta-graph'
import type { MetaSocialChannel } from './types'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'

/** Messenger caps text at 2000 chars, Instagram at 1000 bytes. */
export const META_TEXT_LIMIT: Record<MetaSocialChannel, number> = {
  messenger: 2000,
  instagram: 1000,
}
export const META_QUICK_REPLY_MAX = 13
export const META_QUICK_REPLY_TITLE_MAX = 20

export interface MetaOutboundParams {
  messageType: string
  contentText?: string | null
  mediaUrl?: string | null
  interactivePayload?: InteractiveMessagePayload | null
}

export interface MetaQuickReply {
  content_type: 'text'
  title: string
  payload: string
}

export type MetaMessagePayload =
  | { text: string; quick_replies?: MetaQuickReply[] }
  | {
      attachment: {
        type: 'image' | 'video' | 'audio' | 'file'
        payload: { url: string; is_reusable: boolean }
      }
    }

/** Failure from the Send API, keeping Meta's error code for mapping. */
export class MetaSendError extends Error {
  readonly code: number | null
  readonly subcode: number | null
  constructor(message: string, code: number | null, subcode: number | null) {
    super(message)
    this.name = 'MetaSendError'
    this.code = code
    this.subcode = subcode
  }
  /** The customer last wrote more than 24 h ago. */
  get outsideWindow(): boolean {
    return this.subcode === 2018278 || (this.code === 10 && this.subcode === 2018065)
  }
}

/** Validation failure — the message can't be expressed on this channel. */
export class MetaUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MetaUnsupportedError'
  }
}

/** Split text into chunks ≤ limit, preferring paragraph, line, then word breaks. */
export function splitMetaText(text: string, limit: number): string[] {
  const chunks: string[] = []
  let rest = text.trim()
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    let cut = window.lastIndexOf('\n\n')
    if (cut < limit / 2) cut = window.lastIndexOf('\n')
    if (cut < limit / 2) cut = window.lastIndexOf(' ')
    if (cut <= 0) cut = limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function quickReplyTitle(title: string): string {
  const t = title.trim()
  return t.length > META_QUICK_REPLY_TITLE_MAX
    ? `${t.slice(0, META_QUICK_REPLY_TITLE_MAX - 1).trimEnd()}…`
    : t
}

function interactiveToMessage(
  payload: InteractiveMessagePayload,
  channel: MetaSocialChannel,
): MetaMessagePayload {
  const options =
    payload.kind === 'buttons'
      ? payload.buttons.map((b) => ({ id: b.id, title: b.title }))
      : payload.sections.flatMap((s) => s.rows.map((r) => ({ id: r.id, title: r.title })))

  if (options.length > META_QUICK_REPLY_MAX) {
    throw new MetaUnsupportedError(
      `Messenger and Instagram allow at most ${META_QUICK_REPLY_MAX} options; this menu has ${options.length}.`,
    )
  }

  const text = [payload.header, payload.body, payload.footer]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join('\n\n')
  if (text.length > META_TEXT_LIMIT[channel]) {
    throw new MetaUnsupportedError(
      `Menu text exceeds the ${META_TEXT_LIMIT[channel]}-character limit for ${channel}.`,
    )
  }

  return {
    text,
    quick_replies: options.map((o) => ({
      content_type: 'text',
      title: quickReplyTitle(o.title),
      payload: o.id,
    })),
  }
}

const ATTACHMENT_TYPE: Record<string, 'image' | 'video' | 'audio' | 'file'> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  document: 'file',
}

/**
 * Translate a CRM message into one or more Send API `message` objects,
 * in send order. Throws MetaUnsupportedError when the message has no
 * equivalent on the channel.
 */
export function buildMetaMessages(
  channel: MetaSocialChannel,
  params: MetaOutboundParams,
): MetaMessagePayload[] {
  const { messageType, contentText, mediaUrl, interactivePayload } = params
  const limit = META_TEXT_LIMIT[channel]

  if (messageType === 'template') {
    throw new MetaUnsupportedError('Templates are only available on WhatsApp.')
  }

  if (messageType === 'interactive') {
    if (!interactivePayload) throw new MetaUnsupportedError('Missing interactive payload.')
    return [interactiveToMessage(interactivePayload, channel)]
  }

  const attachmentType = ATTACHMENT_TYPE[messageType]
  if (attachmentType) {
    if (!mediaUrl) throw new MetaUnsupportedError(`media_url is required for ${messageType}.`)
    const caption = contentText?.trim() ? splitMetaText(contentText, limit) : []
    // Instagram DMs take no file attachments — send the link instead.
    if (channel === 'instagram' && attachmentType === 'file') {
      return splitMetaText([contentText?.trim(), mediaUrl].filter(Boolean).join('\n'), limit).map(
        (text) => ({ text }),
      )
    }
    return [
      { attachment: { type: attachmentType, payload: { url: mediaUrl, is_reusable: false } } },
      ...caption.map((text) => ({ text })),
    ]
  }

  if (messageType === 'text') {
    const chunks = contentText ? splitMetaText(contentText, limit) : []
    if (chunks.length === 0) throw new MetaUnsupportedError('content_text is required.')
    return chunks.map((text) => ({ text }))
  }

  throw new MetaUnsupportedError(`Unsupported message type "${messageType}" on ${channel}.`)
}

interface GraphCallArgs {
  pageId: string
  accessToken: string
  body: Record<string, unknown>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

async function callSendApi({
  pageId,
  accessToken,
  body,
  fetchImpl = fetch,
  timeoutMs = 15000,
}: GraphCallArgs): Promise<Record<string, unknown>> {
  const res = await fetchImpl(`${META_GRAPH_BASE}/${encodeURIComponent(pageId)}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || json.error) {
    const err = (json.error ?? {}) as Record<string, unknown>
    throw new MetaSendError(
      typeof err.message === 'string' ? err.message : `HTTP ${res.status}`,
      typeof err.code === 'number' ? err.code : null,
      typeof err.error_subcode === 'number' ? err.error_subcode : null,
    )
  }
  return json
}

export interface SendMetaArgs {
  channel: MetaSocialChannel
  pageId: string
  accessToken: string
  recipientId: string
  messages: MetaMessagePayload[]
  fetchImpl?: typeof fetch
}

/**
 * Send the messages in order. Returns the first message's mid (the one
 * the CRM row tracks). A failure after the first part still throws.
 */
export async function sendMetaMessages(args: SendMetaArgs): Promise<string> {
  let firstMid = ''
  for (const message of args.messages) {
    const json = await callSendApi({
      pageId: args.pageId,
      accessToken: args.accessToken,
      fetchImpl: args.fetchImpl,
      body: {
        recipient: { id: args.recipientId },
        ...(args.channel === 'messenger' ? { messaging_type: 'RESPONSE' } : {}),
        message,
      },
    })
    if (!firstMid && typeof json.message_id === 'string') firstMid = json.message_id
  }
  return firstMid
}

/** Best-effort "typing…" / "seen" indicator. Never throws. */
export async function sendMetaTypingOn(args: {
  pageId: string
  accessToken: string
  recipientId: string
  fetchImpl?: typeof fetch
}): Promise<void> {
  try {
    await callSendApi({
      pageId: args.pageId,
      accessToken: args.accessToken,
      fetchImpl: args.fetchImpl,
      timeoutMs: 3000,
      body: { recipient: { id: args.recipientId }, sender_action: 'typing_on' },
    })
  } catch (err) {
    console.warn('[meta-send] typing indicator failed (continuing):', err)
  }
}

export interface SendConnection {
  id: string
  page_id: string
  /** Encrypted at rest. */
  access_token: string
}

/**
 * The connection a conversation replies through: the one it arrived on
 * (migration 063), else the account's only connected page / IG account
 * for that channel. Null when none (or several, ambiguously) exist.
 */
export async function loadSendConnection(
  db: SupabaseClient,
  accountId: string,
  channel: MetaSocialChannel,
  connectionId: string | null | undefined,
): Promise<SendConnection | null> {
  let query = db
    .from('channel_connections')
    .select('id, page_id, access_token')
    .eq('account_id', accountId)
    .eq('channel', channel)
    .eq('status', 'connected')
  if (connectionId) query = query.eq('id', connectionId)
  const { data, error } = await query.limit(2)
  if (error) {
    console.error('[meta-send] connection lookup failed:', error.message)
    return null
  }
  const rows = (data as SendConnection[] | null) ?? []
  return rows.length === 1 ? rows[0] : null
}

/** The contact's id on the channel (PSID / IGSID), or null. */
export function metaRecipientId(
  channel: MetaSocialChannel,
  contact: { messenger_psid?: string | null; instagram_igsid?: string | null } | null | undefined,
): string | null {
  const id = channel === 'messenger' ? contact?.messenger_psid : contact?.instagram_igsid
  return id && id.trim() ? id : null
}
