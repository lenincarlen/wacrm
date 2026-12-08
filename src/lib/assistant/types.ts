// Row types for the assistant tables (migration 064).

import type { Channel } from '@/lib/channels/types'

export const PROMO_CONSENTS = ['pending', 'yes', 'no'] as const
export type PromoConsent = (typeof PROMO_CONSENTS)[number]

export const BOT_MODES = ['bot', 'human', 'human_fixed'] as const
export type BotMode = (typeof BOT_MODES)[number]

export const RATE_KINDS = ['transfer', 'currency', 'info'] as const
export type RateKind = (typeof RATE_KINDS)[number]

export const REQUEST_STATUSES = ['pending_agent', 'in_progress', 'pending_customer', 'done'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]

export const REQUEST_PRIORITIES = ['high', 'medium', 'low'] as const
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number]

export interface AssistantConfig {
  id: string
  account_id: string
  business_name: string | null
  address: string | null
  opening_hours: string | null
  timezone: string
  privacy_policy_url: string | null
  privacy_version: string | null
  human_pause_hours: number
  optout_keywords: string[]
  followup_enabled: boolean
  followup_min_hours: number
  followup_max_hours: number
  followup_start_hour: number
  followup_end_hour: number
  created_at: string
  updated_at: string
}

export interface Rate {
  id: string
  account_id: string
  concept: string
  kind: RateKind
  currency: string | null
  /** NUMERIC comes back from PostgREST as a number or a string. */
  rate: number | string | null
  threshold_eur: number | string | null
  special_rate: number | string | null
  condition: string | null
  /** YYYY-MM-DD */
  updated_on: string | null
  active: boolean
  sort_order: number
  created_at: string
  updated_at: string
}

export interface AssistantRequest {
  id: string
  account_id: string
  number: number
  contact_id: string | null
  conversation_id: string | null
  channel: Channel | null
  service: string
  summary: string | null
  data: Record<string, unknown>
  priority: RequestPriority
  status: RequestStatus
  contact_preference: 'chat' | 'call' | null
  call_phone: string | null
  call_slot: string | null
  assigned_to: string | null
  closed_at: string | null
  created_at: string
  updated_at: string
}

export interface ConsentEvent {
  id: string
  account_id: string
  contact_id: string | null
  value: 'yes' | 'no'
  action: 'opt_in' | 'opt_out' | 'answer'
  channel: Channel | null
  source_text: string | null
  privacy_version: string | null
  created_at: string
}

export interface AssistantError {
  id: string
  account_id: string
  conversation_id: string | null
  kind: string
  detail: string | null
  status: 'open' | 'reviewed'
  reviewed_at: string | null
  reviewed_by: string | null
  created_at: string
}

// ---- Migration 065: menus and assistant building blocks -------------

export const MENU_ACTIONS = ['submenu', 'text', 'ai', 'human'] as const
export type MenuAction = (typeof MENU_ACTIONS)[number]

export const MENU_RATE_SOURCES = ['transfer_rates', 'currency_rates'] as const
export type MenuRateSource = (typeof MENU_RATE_SOURCES)[number]

export interface AssistantMenu {
  id: string
  account_id: string
  /** Stable slug used by imports and option targets. */
  key: string
  name: string
  is_main: boolean
  /** Text sent above the options. */
  intro: string
  footer: string | null
  /** WhatsApp list button (≤ 20 chars). */
  button_label: string
  /** List today's rates of this kind before the static options. */
  rate_source: MenuRateSource | null
  created_at: string
  updated_at: string
}

export interface AssistantMenuOption {
  id: string
  account_id: string
  menu_id: string
  position: number
  label: string
  description: string | null
  active: boolean
  action: MenuAction
  target_menu_id: string | null
  reply_text: string | null
  topic: string | null
  created_at: string
  updated_at: string
}

export interface FaqEntry {
  q: string
  a: string
}

/** Assistant building blocks added in migration 065. */
export interface AssistantBlocks {
  enabled: boolean
  assistant_name: string | null
  tone: string | null
  extra_rules: string | null
  faq: FaqEntry[]
  catalog_url: string | null
  max_transfer_eur: number | string | null
  rate_quote_template: string | null
  currency_quote_template: string | null
  calc_note: string | null
  menu_repeat_limit: number
  // Texts the assistant sends by itself (066); empty = default.
  promo_question: string | null
  optout_reply: string | null
  audio_reply: string | null
  media_reply: string | null
  ongoing_reply: string | null
}

/** One numbered entry of the last menu sent (conversations.last_menu). */
export interface LastMenuItem {
  n: number
  label: string
  option_id?: string
  rate_id?: string
}

export interface LastMenu {
  menu_id: string
  items: LastMenuItem[]
}
