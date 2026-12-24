// Answers the Graph API calls meta-api.ts makes for a WAHA connection.
//
// When whatsapp_config.phone_number_id is "waha:<session>", every call
// meta-api would send to graph.facebook.com/<version>/waha:<session>/…
// lands here instead, gets translated into WAHA's API, and comes back as
// a Response with the body Meta would have sent. The inbox composer,
// the assistant, flows and automations keep calling meta-api unchanged.
//
// What WhatsApp Web (and so WAHA) can't do comes back as a Meta-shaped
// error: templates, and interactive lists/buttons, which are sent as
// numbered text instead (the assistant's menus already accept the
// number typed back).

import { wahaRequest, wahaRequestOk, WahaError, WahaNotConfiguredError, wahaEnv } from './client'
import {
  chatFromSerialized,
  chatIdForRecipient,
  phoneFromJid,
  sessionFromPhoneNumberId,
  wahaFromMediaId,
  wahaFromWamid,
  wamidFromWaha,
} from './ids'

export const WAHA_UNAVAILABLE = 'No disponible con WhatsApp por QR (WAHA)'

/** Meta's error code for "parameter invalid / unsupported" — keeps meta-error-explain's generic path. */
const CODE_UNSUPPORTED = 131009

type Json = Record<string, unknown>

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function metaError(status: number, message: string, code: number = CODE_UNSUPPORTED): Response {
  return json(status, { error: { message, code, type: 'WAHA', error_data: { details: message } } })
}

/** The Graph path after the version, e.g. ["waha:default", "messages"]; null when not a WAHA call. */
function wahaGraphPath(url: string): string[] | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.hostname !== 'graph.facebook.com') return null
  const segments = parsed.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s))
  // [ "v21.0", "<id>", ...rest ]
  const id = segments[1]
  if (!id || !(id.startsWith('waha:') || id.startsWith('waha.'))) return null
  return segments.slice(1)
}

export function isWahaGraphUrl(url: string): boolean {
  return wahaGraphPath(url) !== null
}

/**
 * The Response Meta would have given for this call, or null when the URL
 * isn't a WAHA one (the caller then goes to the real Graph API).
 */
export async function handleWahaGraphRequest(url: string, init: RequestInit = {}): Promise<Response | null> {
  const path = wahaGraphPath(url)
  if (!path) return null
  try {
    return await route(path, (init.method ?? 'GET').toUpperCase(), init.body)
  } catch (err) {
    if (err instanceof WahaNotConfiguredError) return metaError(503, err.message, 2)
    if (err instanceof WahaError) return metaError(err.status >= 400 && err.status < 600 ? err.status : 502, err.message, 2)
    const message = err instanceof Error ? err.message : String(err)
    return metaError(502, `WAHA no responde: ${message}`, 2)
  }
}

async function route(path: string[], method: string, rawBody: unknown): Promise<Response> {
  const [id, edge] = path

  if (id.startsWith('waha.')) {
    if (method !== 'GET' || edge) return metaError(400, WAHA_UNAVAILABLE)
    return mediaInfo(id)
  }

  const session = sessionFromPhoneNumberId(id)
  if (!session) return metaError(400, WAHA_UNAVAILABLE)

  if (!edge && method === 'GET') return phoneInfo(id, session)
  if (edge === 'messages' && method === 'POST') {
    let body: Json
    try {
      body = JSON.parse(typeof rawBody === 'string' ? rawBody : '') as Json
    } catch {
      return metaError(400, 'Invalid JSON body', 100)
    }
    return sendMessage(session, body)
  }
  return metaError(400, WAHA_UNAVAILABLE)
}

// ------------------------------------------------------------------
// Phone / media metadata
// ------------------------------------------------------------------

interface WahaSession {
  status?: string
  me?: { id?: string; pushName?: string } | null
}

async function phoneInfo(phoneNumberId: string, session: string): Promise<Response> {
  const r = await wahaRequest<WahaSession>('GET', `/api/sessions/${encodeURIComponent(session)}`)
  if (r.status === 404) return metaError(404, 'La sesión de WAHA no existe: vincula el WhatsApp con el QR', 100)
  if (r.status === 401 || r.status === 403) return metaError(401, 'WAHA rechaza la clave WAHA_API_KEY', 190)
  if (r.status < 200 || r.status >= 300) return metaError(502, `WAHA ${r.status}`, 2)
  const working = r.data?.status === 'WORKING'
  const phone = phoneFromJid(r.data?.me?.id ?? '') ?? ''
  return json(200, {
    id: phoneNumberId,
    display_phone_number: phone ? `+${phone}` : '',
    verified_name: r.data?.me?.pushName ?? '',
    quality_rating: 'GREEN',
    platform_type: 'WAHA',
    status: working ? 'CONNECTED' : 'DISCONNECTED',
    waha_status: r.data?.status ?? null,
  })
}

async function mediaInfo(mediaId: string): Promise<Response> {
  const ref = wahaFromMediaId(mediaId)
  const e = wahaEnv()
  if (!ref) return metaError(404, 'Media not found', 100)
  if (!e) throw new WahaNotConfiguredError()
  return json(200, {
    id: mediaId,
    url: `${e.url}${ref.path}`,
    mime_type: ref.mime ?? 'application/octet-stream',
  })
}

// ------------------------------------------------------------------
// Sending
// ------------------------------------------------------------------

/** Text of an interactive list/buttons message, as WhatsApp Web can send it. */
export function interactiveToText(interactive: unknown): string {
  const i = (interactive ?? {}) as Json
  const parts: string[] = []
  const header = (i.header as Json | undefined)?.text
  if (typeof header === 'string' && header.trim()) parts.push(`*${header.trim()}*`)
  const body = (i.body as Json | undefined)?.text
  if (typeof body === 'string' && body.trim()) parts.push(body.trim())

  const action = (i.action ?? {}) as Json
  const titles: string[] = []
  if (Array.isArray(action.sections)) {
    for (const section of action.sections as Json[]) {
      for (const row of (Array.isArray(section?.rows) ? section.rows : []) as Json[]) {
        if (typeof row?.title === 'string') {
          const desc = typeof row.description === 'string' && row.description.trim() ? ` — ${row.description.trim()}` : ''
          titles.push(`${row.title}${desc}`)
        }
      }
    }
  } else if (Array.isArray(action.buttons)) {
    for (const b of action.buttons as Json[]) {
      const title = (b?.reply as Json | undefined)?.title
      if (typeof title === 'string') titles.push(title)
    }
  }
  if (titles.length) {
    // Rows that already start with their number (the assistant's menus) keep it.
    parts.push(titles.map((t, n) => (/^\d+[.)]\s/.test(t) ? t : `${n + 1}. ${t}`)).join('\n'))
  }
  const footer = (i.footer as Json | undefined)?.text
  if (typeof footer === 'string' && footer.trim()) parts.push(`_${footer.trim()}_`)
  return parts.join('\n\n')
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', '3gp': 'video/3gpp', mov: 'video/quicktime',
  ogg: 'audio/ogg; codecs=opus', opus: 'audio/ogg; codecs=opus', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', amr: 'audio/amr',
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
}

export function mimeFromUrl(link: string, kind: string): string {
  let ext = ''
  try {
    ext = new URL(link).pathname.split('.').pop()?.toLowerCase() ?? ''
  } catch {
    ext = ''
  }
  return MIME_BY_EXT[ext] ?? (kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/ogg; codecs=opus' : 'application/octet-stream')
}

function filenameFromUrl(link: string): string {
  try {
    const last = new URL(link).pathname.split('/').pop()
    return last ? decodeURIComponent(last) : 'archivo'
  } catch {
    return 'archivo'
  }
}

/**
 * A short, human pause before a text goes out (with "typing…" showing),
 * so replies don't land faster than a person could write them. Bounded:
 * it runs inside the webhook's processing budget.
 */
export function typingDelayMs(text: string): number {
  return Math.min(600 + text.length * 15, 3_000)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The serialized id WAHA returns for a sent message, in any of its engine shapes. */
export function serializedFromSendResult(data: unknown, chatId: string): string | null {
  const d = (data ?? {}) as Json
  const id = d.id
  if (typeof id === 'string' && id.split('_').length >= 3) return id
  if (id && typeof id === 'object' && typeof (id as Json)._serialized === 'string') return (id as Json)._serialized as string
  const short = (d.key as Json | undefined)?.id ?? (typeof id === 'string' ? id : null)
  if (typeof short === 'string' && short) return `true_${chatId}_${short}`
  return null
}

async function afterSend(session: string, chatId: string) {
  // Stop "typing…" and go back offline so the phone keeps notifying as usual.
  await wahaRequest('POST', '/api/stopTyping', { session, chatId }).catch(() => undefined)
  await wahaRequest('POST', `/api/${encodeURIComponent(session)}/presence`, { presence: 'offline' }).catch(() => undefined)
}

function sent(serialized: string | null, chatId: string): Response {
  const wamid = wamidFromWaha(serialized ?? `true_${chatId}_${Date.now()}`)
  return json(200, { messaging_product: 'whatsapp', messages: [{ id: wamid }] })
}

async function sendMessage(session: string, body: Json): Promise<Response> {
  // Read receipt (+ "typing…") on an inbound message.
  if (body.status === 'read') {
    const serialized = wahaFromWamid(typeof body.message_id === 'string' ? body.message_id : null)
    const chatId = serialized ? chatFromSerialized(serialized) : null
    if (!serialized || !chatId) return metaError(400, 'Unknown message_id', 100)
    await wahaRequestOk('POST', '/api/sendSeen', { session, chatId, messageIds: [serialized] })
    if (body.typing_indicator) {
      await wahaRequest('POST', '/api/startTyping', { session, chatId }).catch(() => undefined)
    }
    return json(200, { success: true })
  }

  const type = typeof body.type === 'string' ? body.type : ''
  if (type === 'template') return metaError(400, `${WAHA_UNAVAILABLE}: plantillas`)

  const recipient = typeof body.recipient === 'string' ? body.recipient : typeof body.to === 'string' ? body.to : ''
  const chatId = chatIdForRecipient(recipient)
  if (!chatId) return metaError(400, 'Invalid recipient', 100)
  const contextWamid = (body.context as Json | undefined)?.message_id
  const replyTo = wahaFromWamid(typeof contextWamid === 'string' ? contextWamid : null) ?? undefined

  if (type === 'text' || type === 'interactive') {
    const text =
      type === 'text'
        ? String(((body.text as Json | undefined)?.body as string | undefined) ?? '')
        : interactiveToText(body.interactive)
    if (!text.trim()) return metaError(400, 'Empty text', 100)
    await wahaRequest('POST', '/api/startTyping', { session, chatId }).catch(() => undefined)
    await sleep(typingDelayMs(text))
    const data = await wahaRequestOk(
      'POST',
      '/api/sendText',
      { session, chatId, text, linkPreview: false, ...(replyTo ? { reply_to: replyTo } : {}) },
      { send: true },
    )
    await afterSend(session, chatId)
    return sent(serializedFromSendResult(data, chatId), chatId)
  }

  if (type === 'image' || type === 'video' || type === 'document' || type === 'audio') {
    const media = (body[type] ?? {}) as Json
    const link = typeof media.link === 'string' ? media.link : ''
    if (!link) return metaError(400, `${WAHA_UNAVAILABLE}: media sin enlace`)
    const caption = typeof media.caption === 'string' && media.caption ? media.caption : undefined
    const mimetype = mimeFromUrl(link, type)
    const file: Json = { url: link, mimetype }
    if (type === 'document') file.filename = typeof media.filename === 'string' && media.filename ? media.filename : filenameFromUrl(link)
    const endpoint = type === 'image' ? '/api/sendImage' : type === 'video' ? '/api/sendVideo' : type === 'audio' ? '/api/sendVoice' : '/api/sendFile'
    const payload: Json = { session, chatId, file, ...(caption && type !== 'audio' ? { caption } : {}), ...(replyTo ? { reply_to: replyTo } : {}) }
    if (type === 'audio' || type === 'video') payload.convert = true
    const data = await wahaRequestOk('POST', endpoint, payload, { send: true })
    await afterSend(session, chatId)
    return sent(serializedFromSendResult(data, chatId), chatId)
  }

  if (type === 'reaction') {
    const reaction = (body.reaction ?? {}) as Json
    const target = wahaFromWamid(typeof reaction.message_id === 'string' ? reaction.message_id : null)
    if (!target) return metaError(400, 'Unknown message_id', 100)
    await wahaRequestOk('PUT', '/api/reaction', {
      session,
      messageId: target,
      reaction: typeof reaction.emoji === 'string' ? reaction.emoji : '',
    })
    return sent(null, chatId)
  }

  return metaError(400, `${WAHA_UNAVAILABLE}: ${type || 'tipo desconocido'}`)
}

