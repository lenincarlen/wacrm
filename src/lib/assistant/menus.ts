// Fixed menus: which items a menu shows right now, the snapshot stored
// on the conversation, and the deterministic translation of what the
// customer answered (a typed number, a tapped row or the exact label)
// into one of those items. The AI never resolves menu numbers.

import { isRateUsable } from './rates'
import type {
  AssistantMenu,
  AssistantMenuOption,
  LastMenu,
  LastMenuItem,
  Rate,
} from './types'

export interface MenuItem {
  n: number
  label: string
  description: string | null
  option?: AssistantMenuOption
  rate?: Rate
}

const RATE_KIND: Record<NonNullable<AssistantMenu['rate_source']>, Rate['kind']> = {
  transfer_rates: 'transfer',
  currency_rates: 'currency',
}

function byOrder<T extends { sort_order?: number; position?: number }>(
  label: (x: T) => string,
) {
  return (a: T, b: T) =>
    (a.sort_order ?? a.position ?? 0) - (b.sort_order ?? b.position ?? 0) ||
    label(a).localeCompare(label(b), 'es')
}

/**
 * Items of a menu as it would be sent now: today's usable rates of the
 * menu's rate source (if any), then its active options, numbered from 1.
 */
export function buildMenuItems(
  menu: Pick<AssistantMenu, 'id' | 'rate_source'>,
  options: AssistantMenuOption[],
  rates: Rate[],
  today: string,
): MenuItem[] {
  const items: Omit<MenuItem, 'n'>[] = []
  if (menu.rate_source) {
    const kind = RATE_KIND[menu.rate_source]
    rates
      .filter((r) => r.kind === kind && isRateUsable(r, today))
      .sort(byOrder((r: Rate) => r.concept))
      .forEach((rate) => items.push({ label: rate.concept.trim(), description: null, rate }))
  }
  options
    .filter((o) => o.menu_id === menu.id && o.active)
    .sort(byOrder((o: AssistantMenuOption) => o.label))
    .forEach((option) =>
      items.push({ label: option.label.trim(), description: option.description, option }),
    )
  return items.map((item, i) => ({ ...item, n: i + 1 }))
}

export function snapshotMenu(menuId: string, items: MenuItem[]): LastMenu {
  return {
    menu_id: menuId,
    items: items.map((item) => {
      const entry: LastMenuItem = { n: item.n, label: item.label }
      if (item.option) entry.option_id = item.option.id
      if (item.rate) entry.rate_id = item.rate.id
      return entry
    }),
  }
}

/** Row / quick-reply id for item n of a menu: `am:<menu id>:<n>`. */
export function menuReplyId(menuId: string, n: number): string {
  return `am:${menuId}:${n}`
}

/** Read a conversations.last_menu value defensively. */
export function parseLastMenu(value: unknown): LastMenu | null {
  if (!value || typeof value !== 'object') return null
  const v = value as { menu_id?: unknown; items?: unknown }
  if (typeof v.menu_id !== 'string' || !Array.isArray(v.items)) return null
  const items: LastMenuItem[] = []
  for (const raw of v.items) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    if (typeof r.n !== 'number' || typeof r.label !== 'string') continue
    const item: LastMenuItem = { n: r.n, label: r.label }
    if (typeof r.option_id === 'string') item.option_id = r.option_id
    if (typeof r.rate_id === 'string') item.rate_id = r.rate_id
    items.push(item)
  }
  return { menu_id: v.menu_id, items }
}

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const NUMBER_ANSWER =
  /^(?:(?:la|el)\s+)?(?:opci[oó]n\s*|n[uú]mero\s*|n[º°.]\s*|#\s*)?(\d{1,2})\s*[.)\-]?\s*$/i

/**
 * Which item of the last menu the customer picked, or null when the
 * message is not a menu answer (the AI handles it instead).
 *  - a tapped row / quick reply → its id (only for the same menu)
 *  - "3", "3.", "opción 3", "la 3" → item 3
 *  - the exact label, ignoring case and accents
 */
export function resolveMenuChoice(
  input: { text: string | null; replyId?: string | null },
  last: LastMenu | null,
): LastMenuItem | null {
  if (!last || last.items.length === 0) return null

  const replyId = input.replyId?.trim()
  if (replyId && replyId.startsWith('am:')) {
    const [, menuId, n] = replyId.split(':')
    if (menuId !== last.menu_id) return null
    return last.items.find((item) => String(item.n) === n) ?? null
  }

  const text = (input.text ?? '').trim()
  if (!text) return null

  const num = text.match(NUMBER_ANSWER)
  if (num) return last.items.find((item) => item.n === Number(num[1])) ?? null

  const wanted = normalize(text)
  if (!wanted) return null
  return last.items.find((item) => normalize(item.label) === wanted) ?? null
}

/** Slug for a new menu ("Citas previas" → "citas_previas"), unique among `taken`. */
export function menuKeyFromName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 34) || 'menu'
  if (!used.has(base)) return base
  for (let i = 2; ; i++) {
    const key = `${base}_${i}`
    if (!used.has(key)) return key
  }
}
