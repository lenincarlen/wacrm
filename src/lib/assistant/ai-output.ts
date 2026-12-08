// The assistant asks the AI for one JSON object per turn. This module
// reads it defensively: models sometimes wrap JSON in code fences or add
// a sentence around it, and any field may be missing or mistyped. A
// reply we cannot read is reported as null so the engine can fall back
// safely instead of sending something odd to the customer.

export interface AssistantCalcRequest {
  /** Concept exactly as in the rates list ("Honduras"). */
  concept: string
  /** Euros the customer wants to send. */
  amountEur: number | null
  /** Amount the recipient should receive, in the destination currency. */
  amountTarget: number | null
}

export interface AssistantCompletedRequest {
  service: string
  summary: string
  data: Record<string, unknown>
  priority: 'high' | 'medium' | 'low'
  contactPreference: 'chat' | 'call' | null
  callPhone: string | null
  callSlot: string | null
}

export interface AssistantOutput {
  reply: string
  /** The system should send the main menu after the reply. */
  sendMainMenu: boolean
  calc: AssistantCalcRequest | null
  intent: string | null
  serviceInProgress: string | null
  data: Record<string, unknown>
  handoff: boolean
  customerName: string | null
  /** Only when the customer just answered the promotions question. */
  promoConsent: 'yes' | 'no' | null
  completedRequests: AssistantCompletedRequest[]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

function text(v: unknown, max = 4000): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

function bool(v: unknown): boolean {
  return v === true || v === 'true'
}

/** A JSON number, or a numeric string in either 1234.5 or 1.234,5 style. */
export function amount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null
  if (typeof v !== 'string') return null
  let s = v.trim().replace(/[^\d.,]/g, '')
  if (!s) return null
  const lastComma = s.lastIndexOf(',')
  const lastDot = s.lastIndexOf('.')
  if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.')
  else if (lastDot > lastComma && lastComma >= 0) s = s.replace(/,/g, '')
  else if (lastDot >= 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** First balanced {...} block in the text, ignoring braces inside strings. */
export function extractJsonObject(raw: string): string | null {
  const s = raw.replace(/^﻿/, '')
  const start = s.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return s.slice(start, i + 1)
    }
  }
  return null
}

function parseCalc(v: unknown): AssistantCalcRequest | null {
  if (!isObj(v)) return null
  const concept = text(v.concept ?? v.pais ?? v.country, 120)
  if (!concept) return null
  const amountEur = amount(v.amount_eur ?? v.importe_eur)
  const amountTarget = amount(v.amount_target ?? v.importe_destino)
  if (amountEur === null && amountTarget === null) return null
  return { concept, amountEur, amountTarget: amountEur === null ? amountTarget : null }
}

const PRIORITIES = ['high', 'medium', 'low'] as const

function parseRequests(v: unknown): AssistantCompletedRequest[] {
  if (!Array.isArray(v)) return []
  const out: AssistantCompletedRequest[] = []
  for (const r of v.slice(0, 5)) {
    if (!isObj(r)) continue
    const service = text(r.service, 80)
    const summary = text(r.summary, 300)
    if (!service || !summary) continue
    const pref = r.contact_preference
    const phone = typeof r.call_phone === 'string' ? r.call_phone.replace(/\D/g, '').slice(0, 20) : ''
    out.push({
      service,
      summary,
      data: isObj(r.data) ? r.data : {},
      priority: (PRIORITIES as readonly unknown[]).includes(r.priority)
        ? (r.priority as AssistantCompletedRequest['priority'])
        : 'medium',
      contactPreference: pref === 'call' ? 'call' : pref === 'chat' ? 'chat' : null,
      callPhone: phone || null,
      callSlot: text(r.call_slot, 120),
    })
  }
  return out
}

/** Read the AI's JSON answer, or null when there is no usable reply. */
export function parseAssistantOutput(raw: string): AssistantOutput | null {
  const json = extractJsonObject(raw)
  if (!json) return null
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return null
  }
  if (!isObj(data)) return null

  const reply = text(data.reply, 4000) ?? ''
  const sendMainMenu = bool(data.send_main_menu)
  const handoff = bool(data.handoff)
  // Nothing to say and nothing to do is not a usable answer.
  if (!reply && !sendMainMenu && !handoff) return null

  const consent = data.promo_consent
  return {
    reply,
    sendMainMenu,
    calc: parseCalc(data.calc),
    intent: text(data.intent, 60),
    serviceInProgress: text(data.service_in_progress, 60),
    data: isObj(data.data) ? data.data : {},
    handoff,
    customerName: text(data.customer_name, 80),
    promoConsent: consent === 'yes' || consent === 'no' ? consent : null,
    completedRequests: parseRequests(data.completed_requests),
  }
}
