// One assistant turn, decided without touching the database or Meta:
// given everything loaded for the conversation, return what to send and
// what to store. The executor (engine.ts) does the I/O.
//
// Order of decisions:
//  1. The customer picked something from the last menu (typed number,
//     tapped row or exact label) → the system answers by itself:
//     today's rate for a country, a submenu, a fixed text or an agent.
//     Only options of type "ai" go to the AI, with the choice spelled
//     out so it can't be misread.
//  2. Anything else goes to the AI, which answers in JSON. The figures
//     of a calculation are put in by calc-apply.ts.
//  3. The AI may ask for the main menu; after `menu_repeat_limit` menus
//     in a row without a choice, an agent is offered instead.
// Any failure (provider error, unreadable answer) gives the customer a
// short safe message and hands the conversation to a person.
//
// A voice note or a file without text gets a fixed reply (no AI). Every
// hand-off leaves a request for the team: the ones the AI completed, or
// one written by the system when the AI handed off without one. The
// executor skips a request when the conversation already has an open
// one for the same thing.

import type { Channel } from '@/lib/channels/types'
import type { ChatMessage } from '@/lib/ai/types'

import { parseAssistantOutput, type AssistantCompletedRequest, type AssistantOutput } from './ai-output'
import { DEFAULT_CURRENCY_QUOTE, DEFAULT_TRANSFER_QUOTE, rateTerms, renderRateQuote } from './calc'
import { applyCalculation, NO_RATE_TEXT } from './calc-apply'
import { buildMenuItems, resolveMenuChoice, snapshotMenu } from './menus'
import { renderMenu, type RenderedMenu } from './menu-render'
import { buildAssistantPrompt, type PromptBusiness } from './prompt'
import { isRateUsable } from './rates'
import { assistantText, type AssistantTexts, type InboundMedia } from './texts'
import type { AssistantMenu, AssistantMenuOption, LastMenu, PromoConsent, Rate } from './types'

/** Said when the AI fails or answers something unreadable. */
export const FALLBACK_TEXT = 'Disculpa, en un momento te atiende un asesor.'
/** Default reply for a "talk to an agent" option without its own text. */
export const DEFAULT_AGENT_TEXT = 'Te atenderá un asesor en cuanto esté disponible. Gracias por tu paciencia.'
/** Offered instead of repeating the menu once more. */
export const OFFER_AGENT_TEXT = '¿Prefieres que te atienda un asesor? Responde sí o no.'
/** Intent the AI gives to "I already have something in progress with you". */
export const ONGOING_INTENT = 'tramite_en_curso'

export interface EngineConfig extends PromptBusiness, AssistantTexts {
  rate_quote_template: string | null
  currency_quote_template: string | null
  calc_note: string | null
  menu_repeat_limit: number
}

export interface TurnState {
  channel: Channel
  today: string
  config: EngineConfig
  menus: AssistantMenu[]
  options: AssistantMenuOption[]
  rates: Rate[]
  conversation: {
    serviceInProgress: string | null
    collectedData: Record<string, unknown>
    lastMenu: LastMenu | null
    menuRepeatCount: number
    awaitingAgent: boolean
  }
  customer: { name: string | null; promoConsent: PromoConsent }
  /** media: a voice note or a file sent without any text. */
  inbound: { text: string; replyId: string | null; media?: InboundMedia | null }
  /** Recent transcript, oldest first, ending with the customer. */
  history: ChatMessage[]
  knowledge: string[]
}

export type Outbound =
  | { kind: 'text'; text: string }
  | { kind: 'menu'; menuId: string; rendered: RenderedMenu; snapshot: LastMenu }

export interface TurnPlan {
  sends: Outbound[]
  /** Columns to update on the conversation. */
  conversation: {
    service_in_progress: string | null
    collected_data: Record<string, unknown>
    last_menu: LastMenu | null
    menu_repeat_count: number
  }
  /** Name to store when the contact has none yet. */
  contactName: string | null
  handoff: boolean
  /** Hand the conversation to a person (pause the bot) after an error. */
  pauseBot: boolean
  /** Requests the AI completed (one per service). */
  requests: AssistantCompletedRequest[]
  /** Written by the system for a hand-off that has no request. */
  fallbackRequest: AssistantCompletedRequest | null
  /** The customer just answered the promotions question. */
  promoConsent: 'yes' | 'no' | null
  /** The AI's structured answer, when the AI was asked. */
  ai: AssistantOutput | null
  error: { kind: 'ai_error' | 'ai_invalid_output' | 'no_rate'; detail: string } | null
  /** Nothing should be sent (for example the reply cap was reached). */
  skip: boolean
}

export interface TurnDeps {
  /** Raw model text, or null to skip the reply (cap / rate limit). */
  generate: (systemPrompt: string, messages: ChatMessage[]) => Promise<string | null>
}

function menuOutbound(state: TurnState, menu: AssistantMenu): Outbound {
  const items = buildMenuItems(menu, state.options, state.rates, state.today)
  return {
    kind: 'menu',
    menuId: menu.id,
    rendered: renderMenu(state.channel, menu, items),
    snapshot: snapshotMenu(menu.id, items),
  }
}

function basePlan(state: TurnState): TurnPlan {
  return {
    sends: [],
    conversation: {
      service_in_progress: state.conversation.serviceInProgress,
      collected_data: state.conversation.collectedData,
      last_menu: null,
      menu_repeat_count: 0,
    },
    contactName: null,
    handoff: false,
    requests: [],
    fallbackRequest: null,
    promoConsent: null,
    pauseBot: false,
    ai: null,
    error: null,
    skip: false,
  }
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** A request written by the system, for the team to pick up. */
export function systemRequest(
  service: string,
  summary: string,
  priority: AssistantCompletedRequest['priority'] = 'medium',
  data: Record<string, unknown> = {},
): AssistantCompletedRequest {
  return {
    service,
    summary: clip(summary, 300),
    data,
    priority,
    contactPreference: null,
    callPhone: null,
    callSlot: null,
  }
}

function lastWords(state: TurnState): string {
  const text = clip(state.inbound.text, 160)
  return text ? ` Último mensaje: «${text}».` : ''
}

function quoteFor(state: TurnState, rate: Rate): string | null {
  const terms = rateTerms(rate)
  if (!terms) return null
  const template =
    rate.kind === 'currency'
      ? state.config.currency_quote_template?.trim() || DEFAULT_CURRENCY_QUOTE
      : state.config.rate_quote_template?.trim() || DEFAULT_TRANSFER_QUOTE
  return renderRateQuote(template, terms)
}

export async function runTurn(state: TurnState, deps: TurnDeps): Promise<TurnPlan> {
  const plan = basePlan(state)
  const lastMenu = state.conversation.lastMenu

  // A voice note or a file with nothing written: a fixed reply, and the
  // menu the customer had stays valid.
  if (state.inbound.media && !state.inbound.text.trim() && !state.inbound.replyId) {
    const key = state.inbound.media === 'audio' ? 'audio_reply' : 'media_reply'
    plan.sends.push({ kind: 'text', text: assistantText(state.config, key) })
    plan.conversation.last_menu = lastMenu
    plan.conversation.menu_repeat_count = state.conversation.menuRepeatCount
    return plan
  }
  const choice = resolveMenuChoice({ text: state.inbound.text, replyId: state.inbound.replyId }, lastMenu)
  let chosenOption: { label: string; topic: string | null } | null = null

  if (choice) {
    // A rate listed in the menu: quote it, no AI involved.
    if (choice.rate_id) {
      const rate = state.rates.find((r) => r.id === choice.rate_id)
      const quote = rate && isRateUsable(rate, state.today) ? quoteFor(state, rate) : null
      if (rate && quote) {
        plan.sends.push({ kind: 'text', text: quote })
        plan.conversation.service_in_progress = rate.kind === 'currency' ? 'cambio_divisas' : 'envio_dinero'
        plan.conversation.collected_data = { concept: rate.concept }
        return plan
      }
      plan.sends.push({ kind: 'text', text: NO_RATE_TEXT })
      plan.handoff = true
      plan.fallbackRequest = systemRequest(
        rate?.kind === 'currency' ? 'cambio_divisas' : 'envio_dinero',
        `Pidió la tasa de hoy de ${choice.label} y no hay tasa publicada.`,
        'medium',
        { concept: choice.label },
      )
      plan.error = { kind: 'no_rate', detail: `No usable rate today for "${choice.label}"` }
      return plan
    }

    const option = choice.option_id
      ? state.options.find((o) => o.id === choice.option_id && o.active)
      : undefined
    if (option?.action === 'submenu') {
      const target = state.menus.find((m) => m.id === option.target_menu_id)
      if (target) {
        const out = menuOutbound(state, target)
        plan.sends.push(out)
        if (out.kind === 'menu') plan.conversation.last_menu = out.snapshot
        return plan
      }
    } else if (option?.action === 'text' && option.reply_text?.trim()) {
      plan.sends.push({ kind: 'text', text: option.reply_text.trim() })
      return plan
    } else if (option?.action === 'human') {
      plan.sends.push({ kind: 'text', text: option.reply_text?.trim() || DEFAULT_AGENT_TEXT })
      plan.handoff = true
      plan.fallbackRequest = systemRequest('asesor', `Pidió hablar con un asesor desde el menú («${option.label}»).`)
      plan.conversation.service_in_progress = null
      return plan
    }
    // 'ai' options, or an option that no longer exists: let the AI
    // handle it, telling it exactly what was chosen.
    chosenOption = { label: option?.label ?? choice.label, topic: option?.topic ?? null }
  }

  // ---- AI ------------------------------------------------------------
  const mainMenu = state.menus.find((m) => m.is_main) ?? null
  const mainMenuLabels = mainMenu
    ? state.options
        .filter((o) => o.menu_id === mainMenu.id && o.active)
        .sort((a, b) => a.position - b.position)
        .map((o) => o.label)
    : []
  const systemPrompt = buildAssistantPrompt(state.config, {
    today: state.today,
    mainMenuLabels,
    rates: state.rates,
    customer: state.customer,
    serviceInProgress: state.conversation.serviceInProgress,
    collectedData: state.conversation.collectedData,
    chosenOption,
    awaitingAgent: state.conversation.awaitingAgent,
    knowledge: state.knowledge,
  })

  let raw: string | null
  try {
    raw = await deps.generate(systemPrompt, state.history)
  } catch (err) {
    return failure(plan, state, 'ai_error', err instanceof Error ? err.message : String(err))
  }
  if (raw === null) {
    plan.skip = true
    plan.conversation.last_menu = lastMenu
    plan.conversation.menu_repeat_count = state.conversation.menuRepeatCount
    return plan
  }

  const ai = parseAssistantOutput(raw)
  if (!ai) return failure(plan, state, 'ai_invalid_output', raw.slice(0, 500))
  plan.ai = ai

  let reply = ai.reply
  let handoff = ai.handoff
  const applied = applyCalculation({
    reply,
    calc: ai.calc,
    rates: state.rates,
    today: state.today,
    maxTransferEur: state.config.max_transfer_eur,
    calcNote: state.config.calc_note,
  })
  let noRate = false
  if (applied.ok) {
    reply = applied.text
  } else {
    reply = NO_RATE_TEXT
    handoff = true
    noRate = true
    plan.error = { kind: 'no_rate', detail: `Calculation without a usable rate (${applied.reason})` }
  }

  // Something already in progress with the business: always a person,
  // always high priority.
  const ongoing = ai.intent === ONGOING_INTENT
  if (ongoing) handoff = true
  plan.requests = ongoing
    ? ai.completedRequests.map((r) => ({ ...r, priority: 'high' as const }))
    : ai.completedRequests
  if (handoff && plan.requests.length === 0) {
    const service = noRate
      ? 'envio_dinero'
      : ai.serviceInProgress ?? state.conversation.serviceInProgress ?? (ongoing ? ONGOING_INTENT : 'asesor')
    const why = noRate
      ? `Pidió un cálculo de ${ai.calc?.concept ?? 'un envío'} y no hay tasa publicada hoy.`
      : ongoing
        ? 'Tiene un trámite en curso y pide que lo revisen.'
        : 'El asistente pasó la conversación a un asesor.'
    plan.fallbackRequest = systemRequest(service, `${why}${lastWords(state)}`, ongoing ? 'high' : 'medium', ai.data)
  }
  plan.promoConsent = ai.promoConsent

  if (reply.trim()) plan.sends.push({ kind: 'text', text: reply.trim() })

  if (ai.sendMainMenu && mainMenu) {
    // Menus in a row without a choice: offer a person instead of
    // repeating the menu again.
    const sentInARow = choice ? 0 : state.conversation.menuRepeatCount
    if (sentInARow >= Math.max(1, state.config.menu_repeat_limit)) {
      plan.sends.push({ kind: 'text', text: OFFER_AGENT_TEXT })
      plan.conversation.menu_repeat_count = 0
    } else {
      const out = menuOutbound(state, mainMenu)
      plan.sends.push(out)
      if (out.kind === 'menu') plan.conversation.last_menu = out.snapshot
      plan.conversation.menu_repeat_count = sentInARow + 1
    }
  }

  plan.conversation.service_in_progress = ai.serviceInProgress
  plan.conversation.collected_data = ai.serviceInProgress ? ai.data : {}
  if (ai.customerName && !state.customer.name?.trim()) plan.contactName = ai.customerName
  plan.handoff = handoff
  return plan
}

function failure(plan: TurnPlan, state: TurnState, kind: 'ai_error' | 'ai_invalid_output', detail: string): TurnPlan {
  plan.sends = [{ kind: 'text', text: FALLBACK_TEXT }]
  plan.handoff = true
  plan.pauseBot = true
  plan.fallbackRequest = systemRequest('asesor', `El asistente no pudo responder.${lastWords(state)}`)
  plan.error = { kind, detail }
  return plan
}
