// Texts the assistant sends by itself (no AI involved) and the opt-out
// keyword match. Each text can be replaced per account in Settings →
// Assistant; these are the defaults when the field is empty.

export const DEFAULT_PROMO_QUESTION = '¿Quieres que te avisemos de promociones por este canal? (Sí o No)'
export const DEFAULT_OPTOUT_REPLY =
  'Listo, ya no te enviaremos promociones. Si necesitas algo, escríbenos cuando quieras.'
export const DEFAULT_AUDIO_REPLY = 'Solo puedo atender mensajes escritos. ¿Me escribes lo que necesitas?'
export const DEFAULT_MEDIA_REPLY =
  'No puedo ver fotos ni archivos, pero un asesor podrá revisarlos. ¿Me escribes qué necesitas?'
export const DEFAULT_ONGOING_REPLY =
  'Perfecto, un asesor revisa tu caso y se pondrá en contacto contigo lo antes posible.'

export interface AssistantTexts {
  promo_question: string | null
  optout_reply: string | null
  audio_reply: string | null
  media_reply: string | null
  ongoing_reply: string | null
}

export const ASSISTANT_TEXT_DEFAULTS: Record<keyof AssistantTexts, string> = {
  promo_question: DEFAULT_PROMO_QUESTION,
  optout_reply: DEFAULT_OPTOUT_REPLY,
  audio_reply: DEFAULT_AUDIO_REPLY,
  media_reply: DEFAULT_MEDIA_REPLY,
  ongoing_reply: DEFAULT_ONGOING_REPLY,
}

/** The account's text, or the default when it is empty. */
export function assistantText(texts: Partial<AssistantTexts>, key: keyof AssistantTexts): string {
  return texts[key]?.trim() || ASSISTANT_TEXT_DEFAULTS[key]
}

/** Upper case, no accents, punctuation and emoji removed, single spaces. */
export function normalizeKeyword(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The whole message is one of the opt-out keywords ("BAJA", "baja.",
 * "Stop!"). A keyword inside a longer sentence ("¿cómo doy de baja un
 * envío?") is not an opt-out: the AI handles those.
 */
export function isOptOut(text: string, keywords: readonly string[]): boolean {
  const msg = normalizeKeyword(text)
  if (!msg) return false
  return keywords.some((k) => {
    const kw = normalizeKeyword(k)
    return kw !== '' && kw === msg
  })
}

/** Kind of media the customer sent without text, for the fixed replies. */
export type InboundMedia = 'audio' | 'file'

export function inboundMedia(contentType: string | null | undefined): InboundMedia | null {
  if (contentType === 'audio') return 'audio'
  if (contentType === 'image' || contentType === 'document' || contentType === 'video' || contentType === 'sticker') {
    return 'file'
  }
  return null
}

/**
 * The media a message carries when the customer wrote nothing with it,
 * or null. WhatsApp stores a document's file name as its text, so a lone
 * "factura.pdf" counts as no text.
 */
export function mediaWithoutText(contentType: string | null | undefined, text: string): InboundMedia | null {
  const media = inboundMedia(contentType)
  if (!media) return null
  const t = text.trim()
  if (!t) return media
  if (contentType === 'document' && /^[^\s/\\]+\.[A-Za-z0-9]{1,5}$/.test(t)) return media
  return null
}
