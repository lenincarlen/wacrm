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

import type { Channel } from '@/lib/channels/types'
import type { ChatMessage } from '@/lib/ai/types'

import { parseAssistantOutput, type AssistantOutput } from './ai-output'
import { DEFAULT_CURRENCY_QUOTE, DEFAULT_TRANSFER_QUOTE, rateTerms, renderRateQuote } from './calc'
import { applyCalculation, NO_RATE_TEXT } from './calc-apply'
import { buildMenuItems, resolveMenuChoice, snapshotMenu } from './menus'
import { renderMenu, type RenderedMenu } from './menu-render'
import { buildAssistantPrompt, type PromptBusiness } from './prompt'
import { isRateUsable } from './rates'
import type { AssistantMenu, AssistantMenuOption, LastMenu, PromoConsent, Rate } from './types'

/** Said when the AI fails or answers something unreadable. */
export const FALLBACK_TEXT = 'Disculpa, en un momento te atiende un asesor.'
/** Default reply for a "talk to an agent" option without its own text. */
export const DEFAULT_AGENT_TEXT = 'Te atenderá un asesor en cuanto esté disponible. Gracias por tu paciencia.'
/** Offered instead of repeating the menu once more. */
export const OFFER_AGENT_TEXT = '¿Prefieres que te atienda un asesor? Responde sí o no.'

export interface EngineConfig extends PromptBusiness {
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
  inbound: { text: string; replyId: string | null }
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
    pauseBot: false,
    ai: null,
    error: null,
    skip: false,
  }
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
    return failure(plan, 'ai_error', err instanceof Error ? err.message : String(err))
  }
  if (raw === null) {
    plan.skip = true
    plan.conversation.last_menu = lastMenu
    plan.conversation.menu_repeat_count = state.conversation.menuRepeatCount
    return plan
  }

  const ai = parseAssistantOutput(raw)
  if (!ai) return failure(plan, 'ai_invalid_output', raw.slice(0, 500))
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
  if (applied.ok) {
    reply = applied.text
  } else {
    reply = NO_RATE_TEXT
    handoff = true
    plan.error = { kind: 'no_rate', detail: `Calculation without a usable rate (${applied.reason})` }
  }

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

function failure(plan: TurnPlan, kind: 'ai_error' | 'ai_invalid_output', detail: string): TurnPlan {
  plan.sends = [{ kind: 'text', text: FALLBACK_TEXT }]
  plan.handoff = true
  plan.pauseBot = true
  plan.error = { kind, detail }
  return plan
}
