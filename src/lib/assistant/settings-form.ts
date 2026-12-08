// Form model for Settings → Assistant, mirroring the CHECKs of
// migrations 064 and 065 so a bad value is explained before the DB
// rejects it.

import { parseDecimalInput } from './registros'
import { toNumber } from './rates'
import type { AssistantBlocks, AssistantConfig, FaqEntry } from './types'

export interface AssistantSettingsForm {
  business_name: string
  address: string
  opening_hours: string
  timezone: string
  privacy_policy_url: string
  privacy_version: string
  human_pause_hours: string
  /** Comma-separated. */
  optout_keywords: string
  followup_enabled: boolean
  followup_min_hours: string
  followup_max_hours: string
  followup_start_hour: string
  followup_end_hour: string
  // Assistant building blocks (065)
  enabled: boolean
  assistant_name: string
  tone: string
  extra_rules: string
  faq: FaqEntry[]
  catalog_url: string
  /** Spanish decimal input, empty for no limit. */
  max_transfer_eur: string
  rate_quote_template: string
  currency_quote_template: string
  calc_note: string
  menu_repeat_limit: string
  // Automatic texts (066)
  promo_question: string
  optout_reply: string
  audio_reply: string
  media_reply: string
  ongoing_reply: string
}

export type AssistantSettingsValue = Omit<
  AssistantConfig,
  'id' | 'account_id' | 'created_at' | 'updated_at'
> &
  Omit<AssistantBlocks, 'max_transfer_eur'> & { max_transfer_eur: number | null }

export type AssistantSettingsError =
  | 'timezone'
  | 'url'
  | 'pauseHours'
  | 'keywords'
  | 'followupHours'
  | 'followupWindow'
  | 'catalogUrl'
  | 'maxTransfer'
  | 'menuRepeat'
  | 'faq'
  | 'textLength'

const DEFAULTS: AssistantSettingsValue = {
  business_name: null,
  address: null,
  opening_hours: null,
  timezone: 'Europe/Madrid',
  privacy_policy_url: null,
  privacy_version: null,
  human_pause_hours: 12,
  optout_keywords: ['BAJA', 'STOP'],
  followup_enabled: false,
  followup_min_hours: 2,
  followup_max_hours: 22,
  followup_start_hour: 10,
  followup_end_hour: 21,
  enabled: false,
  assistant_name: null,
  tone: null,
  extra_rules: null,
  faq: [],
  catalog_url: null,
  max_transfer_eur: null,
  rate_quote_template: null,
  currency_quote_template: null,
  calc_note: null,
  menu_repeat_limit: 2,
  promo_question: null,
  optout_reply: null,
  audio_reply: null,
  media_reply: null,
  ongoing_reply: null,
}

/** Texts the assistant sends by itself; DB limit 1000 characters. */
export const AUTO_TEXT_FIELDS = [
  'promo_question',
  'optout_reply',
  'audio_reply',
  'media_reply',
  'ongoing_reply',
] as const
export const AUTO_TEXT_MAX = 1000

function faqFromRow(value: unknown): FaqEntry[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => ({ q: typeof e.q === 'string' ? e.q : '', a: typeof e.a === 'string' ? e.a : '' }))
}

export function assistantSettingsFromRow(
  row:
    | (Partial<Omit<AssistantSettingsValue, 'max_transfer_eur' | 'faq'>> & {
        max_transfer_eur?: number | string | null
        faq?: unknown
      })
    | null
    | undefined,
): AssistantSettingsForm {
  const v = { ...DEFAULTS, ...(row ?? {}) }
  const maxTransfer = toNumber(v.max_transfer_eur)
  return {
    business_name: v.business_name ?? '',
    address: v.address ?? '',
    opening_hours: v.opening_hours ?? '',
    timezone: v.timezone,
    privacy_policy_url: v.privacy_policy_url ?? '',
    privacy_version: v.privacy_version ?? '',
    human_pause_hours: String(v.human_pause_hours),
    optout_keywords: v.optout_keywords.join(', '),
    followup_enabled: v.followup_enabled,
    followup_min_hours: String(v.followup_min_hours),
    followup_max_hours: String(v.followup_max_hours),
    followup_start_hour: String(v.followup_start_hour),
    followup_end_hour: String(v.followup_end_hour),
    enabled: v.enabled,
    assistant_name: v.assistant_name ?? '',
    tone: v.tone ?? '',
    extra_rules: v.extra_rules ?? '',
    faq: faqFromRow(v.faq),
    catalog_url: v.catalog_url ?? '',
    max_transfer_eur: maxTransfer === null ? '' : String(maxTransfer).replace('.', ','),
    rate_quote_template: v.rate_quote_template ?? '',
    currency_quote_template: v.currency_quote_template ?? '',
    calc_note: v.calc_note ?? '',
    menu_repeat_limit: String(v.menu_repeat_limit),
    promo_question: v.promo_question ?? '',
    optout_reply: v.optout_reply ?? '',
    audio_reply: v.audio_reply ?? '',
    media_reply: v.media_reply ?? '',
    ongoing_reply: v.ongoing_reply ?? '',
  }
}

function int(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const n = Number(raw.trim())
  return n >= min && n <= max ? n : null
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const blank = (s: string) => (s.trim() ? s.trim() : null)

/** Euros typed in Spanish style: "2.800" is two thousand eight hundred. */
function parseEuros(raw: string): number | null {
  const s = raw.trim().replace(/\s|€/g, '')
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
    return Number(s.replace(/\./g, '').replace(',', '.'))
  }
  return parseDecimalInput(s)
}

export function parseAssistantSettings(
  form: AssistantSettingsForm,
): { ok: true; value: AssistantSettingsValue } | { ok: false; error: AssistantSettingsError } {
  const timezone = form.timezone.trim()
  if (!timezone || !validTimeZone(timezone)) return { ok: false, error: 'timezone' }

  const url = blank(form.privacy_policy_url)
  if (url && !/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: 'url' }

  const pause = int(form.human_pause_hours, 1, 168)
  if (pause === null) return { ok: false, error: 'pauseHours' }

  const keywords = [
    ...new Set(
      form.optout_keywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    ),
  ]
  if (keywords.length === 0 || keywords.some((k) => k.length > 40)) {
    return { ok: false, error: 'keywords' }
  }

  const min = int(form.followup_min_hours, 1, 23)
  const max = int(form.followup_max_hours, 1, 23)
  if (min === null || max === null || min >= max) return { ok: false, error: 'followupHours' }
  const start = int(form.followup_start_hour, 0, 23)
  const end = int(form.followup_end_hour, 1, 24)
  if (start === null || end === null || start >= end) return { ok: false, error: 'followupWindow' }

  const catalog = blank(form.catalog_url)
  if (catalog && !/^https?:\/\/\S+$/i.test(catalog)) return { ok: false, error: 'catalogUrl' }

  let maxTransfer: number | null = null
  if (form.max_transfer_eur.trim()) {
    maxTransfer = parseEuros(form.max_transfer_eur)
    if (maxTransfer === null || maxTransfer <= 0) return { ok: false, error: 'maxTransfer' }
  }

  const repeat = int(form.menu_repeat_limit, 1, 10)
  if (repeat === null) return { ok: false, error: 'menuRepeat' }

  const faq: FaqEntry[] = []
  for (const entry of form.faq) {
    const q = entry.q.trim()
    const a = entry.a.trim()
    if (!q && !a) continue
    if (!q || !a) return { ok: false, error: 'faq' }
    faq.push({ q, a })
  }

  if (AUTO_TEXT_FIELDS.some((k) => form[k].trim().length > AUTO_TEXT_MAX)) {
    return { ok: false, error: 'textLength' }
  }

  return {
    ok: true,
    value: {
      business_name: blank(form.business_name),
      address: blank(form.address),
      opening_hours: blank(form.opening_hours),
      timezone,
      privacy_policy_url: url,
      privacy_version: blank(form.privacy_version),
      human_pause_hours: pause,
      optout_keywords: keywords,
      followup_enabled: form.followup_enabled,
      followup_min_hours: min,
      followup_max_hours: max,
      followup_start_hour: start,
      followup_end_hour: end,
      enabled: form.enabled,
      assistant_name: blank(form.assistant_name),
      tone: blank(form.tone),
      extra_rules: blank(form.extra_rules),
      faq,
      catalog_url: catalog,
      max_transfer_eur: maxTransfer,
      rate_quote_template: blank(form.rate_quote_template),
      currency_quote_template: blank(form.currency_quote_template),
      calc_note: blank(form.calc_note),
      menu_repeat_limit: repeat,
      promo_question: blank(form.promo_question),
      optout_reply: blank(form.optout_reply),
      audio_reply: blank(form.audio_reply),
      media_reply: blank(form.media_reply),
      ongoing_reply: blank(form.ongoing_reply),
    },
  }
}
