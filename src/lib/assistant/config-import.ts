// Import / export of an account's assistant configuration as JSON:
// building blocks, fixed menus (options point at menus by key) and the
// list of rates. Validation mirrors the CHECKs of migrations 064/065 so
// a bad file is rejected as a whole before anything is written.
//
// Rates are imported without a date: they are not quoted until someone
// sets today's rate in Records.

import {
  MENU_ACTIONS,
  MENU_RATE_SOURCES,
  RATE_KINDS,
  type AssistantMenu,
  type AssistantMenuOption,
  type MenuAction,
  type MenuRateSource,
  type Rate,
  type RateKind,
} from './types'
import { toNumber } from './rates'

export const ASSISTANT_EXPORT_VERSION = 1

/** Fields of assistant_configs an import may set. */
export const IMPORTABLE_ASSISTANT_FIELDS = [
  'business_name',
  'address',
  'opening_hours',
  'timezone',
  'privacy_policy_url',
  'privacy_version',
  'human_pause_hours',
  'optout_keywords',
  'followup_enabled',
  'followup_min_hours',
  'followup_max_hours',
  'followup_start_hour',
  'followup_end_hour',
  'enabled',
  'assistant_name',
  'tone',
  'extra_rules',
  'faq',
  'catalog_url',
  'max_transfer_eur',
  'rate_quote_template',
  'currency_quote_template',
  'calc_note',
  'menu_repeat_limit',
  'promo_question',
  'optout_reply',
  'audio_reply',
  'media_reply',
  'ongoing_reply',
] as const

export interface ImportMenuOption {
  label: string
  description: string | null
  active: boolean
  action: MenuAction
  target: string | null
  reply_text: string | null
  topic: string | null
}

export interface ImportMenu {
  key: string
  name: string
  is_main: boolean
  intro: string
  footer: string | null
  button_label: string
  rate_source: MenuRateSource | null
  options: ImportMenuOption[]
}

export interface ImportRate {
  concept: string
  kind: RateKind
  currency: string | null
  rate: number | null
  threshold_eur: number | null
  special_rate: number | null
  condition: string | null
  active: boolean
  sort_order: number
}

export interface AssistantImport {
  assistant: Record<string, unknown> | null
  menus: ImportMenu[] | null
  rates: ImportRate[] | null
}

/** Translatable failure: Settings.assistant.import.errors.<code>. */
export interface ImportError {
  code: string
  values?: Record<string, string | number>
}

export type ImportResult = { ok: true; value: AssistantImport } | { ok: false; error: ImportError }

function fail(code: string, values?: Record<string, string | number>): { ok: false; error: ImportError } {
  return { ok: false, error: values ? { code, values } : { code } }
}

const MAX_MENUS = 50
const MAX_OPTIONS = 30
const MAX_RATES = 200

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

function optText(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function optNumber(v: unknown): number | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  const n = toNumber(v as number | string)
  return n === null || n <= 0 ? 'bad' : n
}

function parseMenus(raw: unknown): { ok: true; menus: ImportMenu[] } | { ok: false; error: ImportError } {
  if (!Array.isArray(raw)) return fail('menusList')
  if (raw.length > MAX_MENUS) return fail('tooManyMenus', { max: MAX_MENUS })
  const menus: ImportMenu[] = []
  const keys = new Set<string>()
  for (const [i, m] of raw.entries()) {
    const where = `menus[${i}]`
    if (!isObj(m)) return fail('notObject', { where })
    const key = typeof m.key === 'string' ? m.key.trim() : ''
    if (!/^[a-z0-9_-]{1,40}$/.test(key)) {
      return fail('menuKey', { where })
    }
    if (keys.has(key)) return fail('menuKeyRepeated', { key })
    keys.add(key)
    const intro = optText(m.intro)
    if (!intro) return fail('menuIntro', { key })
    const buttonLabel = optText(m.button_label) ?? 'Ver opciones'
    if (buttonLabel.length > 20) {
      return fail('menuButton', { key })
    }
    const rateSource = m.rate_source ?? null
    if (rateSource !== null && !(MENU_RATE_SOURCES as readonly unknown[]).includes(rateSource)) {
      return fail('menuRateSource', { key })
    }
    const rawOptions = m.options ?? []
    if (!Array.isArray(rawOptions)) return fail('optionsList', { key })
    if (rawOptions.length > MAX_OPTIONS) {
      return fail('tooManyOptions', { key, max: MAX_OPTIONS })
    }
    const options: ImportMenuOption[] = []
    for (const [j, o] of rawOptions.entries()) {
      if (!isObj(o)) return fail('optionObject', { key, n: j + 1 })
      const label = optText(o.label)
      if (!label || label.length > 72) return fail('optionLabel', { key, n: j + 1 })
      const description = optText(o.description)
      if (description && description.length > 72) {
        return fail('optionDescription', { key, n: j + 1 })
      }
      if (!(MENU_ACTIONS as readonly unknown[]).includes(o.action)) {
        return fail('optionAction', { key, n: j + 1 })
      }
      const action = o.action as MenuAction
      const target = optText(o.target)
      const replyText = optText(o.reply_text)
      if (action === 'submenu' && !target) return fail('optionTarget', { key, n: j + 1 })
      if (action === 'text' && !replyText) return fail('optionReply', { key, n: j + 1 })
      options.push({
        label,
        description,
        active: o.active !== false,
        action,
        target: action === 'submenu' ? target : null,
        reply_text: replyText,
        topic: optText(o.topic),
      })
    }
    menus.push({
      key,
      name: optText(m.name) ?? key,
      is_main: m.is_main === true,
      intro,
      footer: optText(m.footer),
      button_label: buttonLabel,
      rate_source: rateSource as MenuRateSource | null,
      options,
    })
  }
  if (menus.length > 0 && menus.filter((m) => m.is_main).length !== 1) {
    return fail('oneMain')
  }
  for (const menu of menus) {
    for (const o of menu.options) {
      if (o.target && !keys.has(o.target)) {
        return fail('unknownTarget', { key: menu.key, target: o.target })
      }
    }
  }
  return { ok: true, menus }
}

function parseRates(raw: unknown): { ok: true; rates: ImportRate[] } | { ok: false; error: ImportError } {
  if (!Array.isArray(raw)) return fail('ratesList')
  if (raw.length > MAX_RATES) return fail('tooManyRates', { max: MAX_RATES })
  const rates: ImportRate[] = []
  const seen = new Set<string>()
  for (const [i, r] of raw.entries()) {
    const where = `rates[${i}]`
    if (!isObj(r)) return fail('notObject', { where })
    const concept = optText(r.concept)
    if (!concept) return fail('rateConcept', { where })
    if (!(RATE_KINDS as readonly unknown[]).includes(r.kind)) {
      return fail('rateKind', { where })
    }
    const kind = r.kind as RateKind
    const id = `${kind}:${concept.toLowerCase()}`
    if (seen.has(id)) return fail('rateRepeated', { concept })
    seen.add(id)
    const rate = optNumber(r.rate)
    const threshold = optNumber(r.threshold_eur)
    const special = optNumber(r.special_rate)
    if (rate === 'bad' || threshold === 'bad' || special === 'bad') {
      return fail('rateNumbers', { concept })
    }
    if ((threshold === null) !== (special === null)) {
      return fail('ratePair', { concept })
    }
    rates.push({
      concept,
      kind,
      currency: optText(r.currency),
      rate,
      threshold_eur: threshold,
      special_rate: special,
      condition: optText(r.condition),
      active: r.active !== false,
      sort_order: typeof r.sort_order === 'number' && Number.isInteger(r.sort_order) ? r.sort_order : i,
    })
  }
  return { ok: true, rates }
}

/** Validate an import file. Sections that are absent are left as they are. */
export function parseAssistantImport(text: string): ImportResult {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return fail('json')
  }
  if (!isObj(data)) return fail('root')

  let assistant: Obj | null = null
  if (data.assistant !== undefined) {
    if (!isObj(data.assistant)) return fail('assistantObject')
    assistant = {}
    for (const field of IMPORTABLE_ASSISTANT_FIELDS) {
      if (field in data.assistant) assistant[field] = data.assistant[field]
    }
  }

  let menus: ImportMenu[] | null = null
  if (data.menus !== undefined) {
    const parsed = parseMenus(data.menus)
    if (!parsed.ok) return parsed
    menus = parsed.menus
  }

  let rates: ImportRate[] | null = null
  if (data.rates !== undefined) {
    const parsed = parseRates(data.rates)
    if (!parsed.ok) return parsed
    rates = parsed.rates
  }

  if (!assistant && !menus && !rates) {
    return fail('empty')
  }
  return { ok: true, value: { assistant, menus, rates } }
}

/** Current configuration as an import-compatible object. */
export function buildAssistantExport(input: {
  config: Record<string, unknown> | null
  menus: AssistantMenu[]
  options: AssistantMenuOption[]
  rates: Rate[]
}): Record<string, unknown> {
  const keyById = new Map(input.menus.map((m) => [m.id, m.key]))
  const assistant: Obj = {}
  if (input.config) {
    for (const field of IMPORTABLE_ASSISTANT_FIELDS) {
      if (field in input.config) {
        const v = input.config[field]
        assistant[field] = field === 'max_transfer_eur' ? toNumber(v as string | number | null) : v
      }
    }
  }
  const menus = [...input.menus]
    .sort((a, b) => Number(b.is_main) - Number(a.is_main) || a.key.localeCompare(b.key))
    .map((m) => ({
      key: m.key,
      name: m.name,
      is_main: m.is_main,
      intro: m.intro,
      footer: m.footer,
      button_label: m.button_label,
      rate_source: m.rate_source,
      options: input.options
        .filter((o) => o.menu_id === m.id)
        .sort((a, b) => a.position - b.position)
        .map((o) => ({
          label: o.label,
          description: o.description,
          active: o.active,
          action: o.action,
          target: o.target_menu_id ? (keyById.get(o.target_menu_id) ?? null) : null,
          reply_text: o.reply_text,
          topic: o.topic,
        })),
    }))
  const rates = [...input.rates]
    .sort((a, b) => a.sort_order - b.sort_order || a.concept.localeCompare(b.concept))
    .map((r) => ({
      concept: r.concept,
      kind: r.kind,
      currency: r.currency,
      rate: toNumber(r.rate),
      threshold_eur: toNumber(r.threshold_eur),
      special_rate: toNumber(r.special_rate),
      condition: r.condition,
      active: r.active,
      sort_order: r.sort_order,
    }))
  return { version: ASSISTANT_EXPORT_VERSION, assistant, menus, rates }
}
