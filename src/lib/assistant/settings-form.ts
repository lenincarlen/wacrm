// Form model for Settings → Assistant, mirroring the CHECKs of
// migration 064 so a bad value is explained before the DB rejects it.

import type { AssistantConfig } from './types'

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
}

export type AssistantSettingsValue = Omit<
  AssistantConfig,
  'id' | 'account_id' | 'created_at' | 'updated_at'
>

export type AssistantSettingsError =
  | 'timezone'
  | 'url'
  | 'pauseHours'
  | 'keywords'
  | 'followupHours'
  | 'followupWindow'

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
}

export function assistantSettingsFromRow(
  row: Partial<AssistantSettingsValue> | null | undefined,
): AssistantSettingsForm {
  const v = { ...DEFAULTS, ...(row ?? {}) }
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
    },
  }
}
