// The business assistant at runtime. Webhooks call dispatchInboundToBot
// for every stored inbound message; when the account has the assistant
// switched on (Settings → Assistant) it answers, otherwise the generic
// AI auto-reply runs as before.
//
// This file does the I/O around turn.ts: load the conversation state,
// wait out the batching window, send what the turn decided (texts and
// menus, on every channel) and store the new state. It owns its
// try/catch and never throws, like the AI auto-reply.
//
// An opt-out keyword ("BAJA") is honoured in every bot mode, even while a
// person handles the chat: the consent is recorded and confirmed.

import type { SupabaseClient } from '@supabase/supabase-js'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import {
  dispatchInboundToAiReply,
  hasNewerInbound,
  showTypingIndicator,
  sleep,
} from '@/lib/ai/auto-reply'
import { loadAiConfig } from '@/lib/ai/config'
import { aiReplyDebounceMs } from '@/lib/ai/defaults'
import { generateRawText } from '@/lib/ai/generate'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { latestUserMessage } from '@/lib/ai/query'
import type { AiConfig } from '@/lib/ai/types'
import { logAiUsage } from '@/lib/ai/usage'
import { engineSendChannelMessage, showChannelTyping } from '@/lib/channels/engine-send'
import type { Channel } from '@/lib/channels/types'
import { engineSendInteractiveList, engineSendText } from '@/lib/flows/meta-send'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

import { botMode, botModePatch } from './bot-mode'
import { loadAssistantHistory } from './history'
import { parseLastMenu } from './menus'
import { DEFAULT_HUMAN_PAUSE_HOURS } from './pause'
import { todayInTimeZone, toNumber } from './rates'
import { assistantText, inboundMedia, isOptOut, mediaWithoutText } from './texts'
import { runTurn, type EngineConfig, type Outbound, type TurnPlan } from './turn'
import type { AssistantMenu, AssistantMenuOption, FaqEntry, PromoConsent, Rate } from './types'

export interface BotDispatchArgs {
  accountId: string
  conversationId: string
  contactId: string
  /** whatsapp_config owner, for the audit columns of WhatsApp sends. */
  configOwnerUserId: string
  /** Meta id of the inbound message (typing indicator + batching). */
  inboundMessageId?: string
  channel?: Channel
  /** Text of the inbound message (a tapped row's title for taps). */
  text: string
  /** Id of a tapped button / list row / quick reply, if any. */
  interactiveReplyId?: string | null
  /** messages.content_type of the inbound (audio, image, …). */
  contentType?: string | null
}

type Db = SupabaseClient

/** Prefix of the row ids of assistant menus (menus.ts menuReplyId). */
const MENU_REPLY_PREFIX = 'am:'

/**
 * Entry point for webhooks: the assistant when enabled for the account,
 * the generic AI auto-reply otherwise. Never throws.
 */
export async function dispatchInboundToBot(args: BotDispatchArgs): Promise<void> {
  const replyId = args.interactiveReplyId ?? null
  let config: Record<string, unknown> | null = null
  try {
    const { data } = await supabaseAdmin()
      .from('assistant_configs')
      .select('*')
      .eq('account_id', args.accountId)
      .maybeSingle()
    config = (data as Record<string, unknown> | null) ?? null
  } catch (err) {
    console.error('[assistant] config lookup failed:', err)
  }

  if (config?.enabled === true) {
    // Taps on buttons that belong to automations or flows are theirs.
    if (replyId && !replyId.startsWith(MENU_REPLY_PREFIX)) return
    if (!replyId && args.text.trim() && isOptOut(args.text, optoutKeywords(config))) {
      await handleOptOut(args, config)
      return
    }
    if (!args.text.trim() && !replyId && !inboundMedia(args.contentType)) return
    await runAssistant(args, config)
    return
  }

  // Generic AI auto-reply: plain text only, as before.
  if (!replyId && args.text.trim()) {
    await dispatchInboundToAiReply(args)
  }
}

function optoutKeywords(row: Record<string, unknown>): string[] {
  const list = Array.isArray(row.optout_keywords)
    ? (row.optout_keywords as unknown[]).filter((k): k is string => typeof k === 'string' && !!k.trim())
    : []
  return list.length ? list : ['BAJA', 'STOP']
}

function engineConfig(row: Record<string, unknown>): EngineConfig {
  const str = (k: string) => (typeof row[k] === 'string' && (row[k] as string).trim() ? (row[k] as string) : null)
  const faq = Array.isArray(row.faq)
    ? (row.faq as unknown[]).filter(
        (e): e is FaqEntry => !!e && typeof (e as FaqEntry).q === 'string' && typeof (e as FaqEntry).a === 'string',
      )
    : []
  const repeat = typeof row.menu_repeat_limit === 'number' ? row.menu_repeat_limit : 2
  return {
    business_name: str('business_name'),
    address: str('address'),
    opening_hours: str('opening_hours'),
    privacy_policy_url: str('privacy_policy_url'),
    assistant_name: str('assistant_name'),
    tone: str('tone'),
    extra_rules: str('extra_rules'),
    faq,
    catalog_url: str('catalog_url'),
    max_transfer_eur: toNumber(row.max_transfer_eur as string | number | null),
    rate_quote_template: str('rate_quote_template'),
    currency_quote_template: str('currency_quote_template'),
    calc_note: str('calc_note'),
    menu_repeat_limit: repeat,
    optout_keywords: optoutKeywords(row),
    promo_question: str('promo_question'),
    optout_reply: str('optout_reply'),
    audio_reply: str('audio_reply'),
    media_reply: str('media_reply'),
    ongoing_reply: str('ongoing_reply'),
  }
}

/**
 * "BAJA": no more promotions for this customer. Recorded as evidence
 * (consent_events) and confirmed, whoever handles the chat right now.
 */
async function handleOptOut(args: BotDispatchArgs, row: Record<string, unknown>): Promise<void> {
  const db = supabaseAdmin()
  const channel: Channel = args.channel ?? 'whatsapp'
  try {
    await recordConsent(db, args, channel, 'no', 'opt_out', row)
    await deliver(db, args, channel, [{ kind: 'text', text: assistantText(engineConfig(row), 'optout_reply') }])
  } catch (err) {
    console.error('[assistant] opt-out failed:', err)
    await logAssistantError(db, args.accountId, args.conversationId, 'engine_error', err)
  }
}

async function recordConsent(
  db: Db,
  args: BotDispatchArgs,
  channel: Channel,
  value: 'yes' | 'no',
  action: 'opt_out' | 'answer',
  row: Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString()
  const { error } = await db
    .from('contacts')
    .update({ promo_consent: value, promo_consent_at: now, last_channel: channel })
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
  if (error) throw new Error(`consent update failed: ${error.message}`)
  const { error: eventError } = await db.from('consent_events').insert({
    account_id: args.accountId,
    contact_id: args.contactId,
    value,
    action,
    channel,
    source_text: args.text.slice(0, 1000),
    privacy_version: typeof row.privacy_version === 'string' ? row.privacy_version : null,
  })
  if (eventError) throw new Error(`consent event failed: ${eventError.message}`)
}

async function runAssistant(args: BotDispatchArgs, row: Record<string, unknown>): Promise<void> {
  const { accountId, conversationId, contactId, inboundMessageId } = args
  const channel: Channel = args.channel ?? 'whatsapp'
  const db = supabaseAdmin()
  const pauseHours =
    typeof row.human_pause_hours === 'number' && row.human_pause_hours > 0
      ? row.human_pause_hours
      : DEFAULT_HUMAN_PAUSE_HOURS

  try {
    // Same stand-down rule as the AI auto-reply: active message-level
    // automations would answer this message too.
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) return

    const conv = await loadConversation(db, accountId, conversationId)
    if (!conv || botMode(conv) !== 'bot') return

    // Batch consecutive messages: the newest inbound's run answers.
    const debounceMs = aiReplyDebounceMs()
    if (inboundMessageId && debounceMs > 0) {
      await sleep(debounceMs)
      if (await hasNewerInbound(db, conversationId, inboundMessageId)) return
    }

    const timezone = typeof row.timezone === 'string' && row.timezone ? row.timezone : 'Europe/Madrid'
    const today = todayInTimeZone(timezone)
    const [menus, options, rates, contact, history] = await Promise.all([
      db.from('assistant_menus').select('*').eq('account_id', accountId),
      db.from('assistant_menu_options').select('*').eq('account_id', accountId),
      db.from('rates').select('*').eq('account_id', accountId),
      db.from('contacts').select('name, promo_consent').eq('id', contactId).eq('account_id', accountId).maybeSingle(),
      loadAssistantHistory(db, conversationId),
    ])

    const aiConfig = await loadAiConfig(db, accountId).catch((err) => {
      console.error('[assistant] AI config could not be loaded:', err)
      return null
    })

    if (channel !== 'whatsapp') await showChannelTyping(db, accountId, conversationId)
    else if (inboundMessageId) await showTypingIndicator(db, accountId, inboundMessageId)

    const knowledge =
      aiConfig && history.length
        ? await retrieveKnowledge(db, accountId, aiConfig, latestUserMessage(history)).catch(() => [])
        : []

    const contactRow = (contact.data ?? null) as { name?: string | null; promo_consent?: PromoConsent } | null
    const plan = await runTurn(
      {
        channel,
        today,
        config: engineConfig(row),
        menus: (menus.data as AssistantMenu[]) ?? [],
        options: (options.data as AssistantMenuOption[]) ?? [],
        rates: (rates.data as Rate[]) ?? [],
        conversation: {
          serviceInProgress: conv.service_in_progress ?? null,
          collectedData: (conv.collected_data as Record<string, unknown>) ?? {},
          lastMenu: parseLastMenu(conv.last_menu),
          menuRepeatCount: conv.menu_repeat_count ?? 0,
          awaitingAgent: !!conv.assigned_agent_id,
        },
        customer: { name: contactRow?.name ?? null, promoConsent: contactRow?.promo_consent ?? 'pending' },
        inbound: {
          text: mediaWithoutText(args.contentType, args.text) ? '' : args.text,
          replyId: args.interactiveReplyId ?? null,
          media: mediaWithoutText(args.contentType, args.text),
        },
        history,
        knowledge,
      },
      { generate: (systemPrompt, messages) => generate(db, accountId, conversationId, aiConfig, systemPrompt, messages) },
    )

    if (plan.skip) return
    // A newer message arrived while we were thinking: its run answers.
    if (inboundMessageId && (await hasNewerInbound(db, conversationId, inboundMessageId))) return

    await deliver(db, args, channel, plan.sends)
    await persist(db, args, channel, plan, pauseHours, aiConfig, row)
  } catch (err) {
    console.error('[assistant] turn failed:', err)
    await logAssistantError(db, accountId, conversationId, 'engine_error', err)
  }
}

interface ConversationRow {
  ai_autoreply_disabled: boolean | null
  bot_paused_until: string | null
  assigned_agent_id: string | null
  service_in_progress: string | null
  collected_data: unknown
  last_menu: unknown
  menu_repeat_count: number | null
}

async function loadConversation(db: Db, accountId: string, conversationId: string): Promise<ConversationRow | null> {
  const { data, error } = await db
    .from('conversations')
    .select(
      'ai_autoreply_disabled, bot_paused_until, assigned_agent_id, service_in_progress, collected_data, last_menu, menu_repeat_count',
    )
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return (data as ConversationRow | null) ?? null
}

/**
 * One AI call: account burst limit and usage log. The generic
 * auto-reply's lifetime cap per conversation (Settings → AI) does not
 * apply: the assistant serves the same customer for months, and menus
 * and rates don't use the AI at all.
 */
async function generate(
  db: Db,
  accountId: string,
  conversationId: string,
  aiConfig: AiConfig | null,
  systemPrompt: string,
  messages: Parameters<typeof generateRawText>[0]['messages'],
): Promise<string> {
  if (!aiConfig) throw new Error('AI is not configured or switched off (Settings → AI)')
  if (!checkRateLimit(`ai-autoreply:${accountId}`, RATE_LIMITS.aiAutoReplyAccount).success) {
    throw new Error('Account AI rate limit reached')
  }

  const result = await generateRawText({ config: aiConfig, systemPrompt, messages })
  void logAiUsage(db, {
    accountId,
    conversationId,
    mode: 'auto_reply',
    provider: aiConfig.provider,
    model: aiConfig.model,
    usage: result.usage,
  })
  if (result.refused) throw new Error('The AI provider refused to answer')
  return result.text
}

async function deliver(db: Db, args: BotDispatchArgs, channel: Channel, sends: Outbound[]): Promise<void> {
  for (const out of sends) {
    if (channel === 'whatsapp') await deliverWhatsApp(args, out)
    else await deliverChannel(db, args, out)
  }
}

async function deliverWhatsApp(args: BotDispatchArgs, out: Outbound): Promise<void> {
  const base = {
    accountId: args.accountId,
    userId: args.configOwnerUserId,
    conversationId: args.conversationId,
    contactId: args.contactId,
  }
  if (out.kind === 'text') {
    await engineSendText({ ...base, text: out.text, aiGenerated: true })
    return
  }
  const { rendered } = out
  if (rendered.messageType === 'interactive' && rendered.interactivePayload.kind === 'list') {
    const p = rendered.interactivePayload
    try {
      await engineSendInteractiveList({
        ...base,
        bodyText: p.body,
        buttonLabel: p.button_label,
        sections: p.sections,
        footerText: p.footer,
      })
      return
    } catch (err) {
      console.warn('[assistant] WhatsApp list failed, sending numbered text:', err)
    }
  }
  await engineSendText({ ...base, text: rendered.contentText })
}

async function deliverChannel(db: Db, args: BotDispatchArgs, out: Outbound): Promise<void> {
  const base = { db, accountId: args.accountId, conversationId: args.conversationId }
  if (out.kind === 'text') {
    await engineSendChannelMessage({ ...base, params: { messageType: 'text', contentText: out.text }, aiGenerated: true })
    return
  }
  const { rendered } = out
  if (rendered.messageType === 'interactive') {
    try {
      await engineSendChannelMessage({
        ...base,
        params: { messageType: 'interactive', interactivePayload: rendered.interactivePayload },
      })
      return
    } catch (err) {
      console.warn('[assistant] quick-reply menu failed, sending numbered text:', err)
    }
  }
  await engineSendChannelMessage({ ...base, params: { messageType: 'text', contentText: rendered.contentText } })
}

async function persist(
  db: Db,
  args: BotDispatchArgs,
  channel: Channel,
  plan: TurnPlan,
  pauseHours: number,
  aiConfig: AiConfig | null,
  row: Record<string, unknown>,
): Promise<void> {
  const { accountId, conversationId, contactId } = args
  const patch: Record<string, unknown> = { ...plan.conversation }
  if (plan.pauseBot) Object.assign(patch, botModePatch('human', pauseHours))
  const { error } = await db.from('conversations').update(patch).eq('id', conversationId).eq('account_id', accountId)
  if (error) console.error('[assistant] conversation update failed:', error.message)

  if (plan.contactName) {
    await db
      .from('contacts')
      .update({ name: plan.contactName })
      .eq('id', contactId)
      .eq('account_id', accountId)
      .or('name.is.null,name.eq.')
  }

  if (plan.handoff && aiConfig?.handoffAgentId) {
    await db
      .from('conversations')
      .update({ assigned_agent_id: aiConfig.handoffAgentId })
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .is('assigned_agent_id', null)
  }

  try {
    await saveRequests(db, args, channel, plan)
  } catch (err) {
    console.error('[assistant] requests could not be saved:', err)
    await logAssistantError(db, accountId, conversationId, 'engine_error', err)
  }

  if (plan.promoConsent) {
    try {
      await recordConsent(db, args, channel, plan.promoConsent, 'answer', row)
    } catch (err) {
      console.error('[assistant] consent could not be saved:', err)
      await logAssistantError(db, accountId, conversationId, 'engine_error', err)
    }
  }

  if (plan.error) await logAssistantError(db, accountId, conversationId, plan.error.kind, plan.error.detail)
}

/**
 * Store the turn's requests; each new one notifies the team (trigger in
 * migration 066). No duplicates: a service that already has an open
 * request in this conversation is skipped, and the system's own
 * hand-off request only goes in when nothing is open yet.
 */
export async function saveRequests(db: Db, args: BotDispatchArgs, channel: Channel, plan: TurnPlan): Promise<number> {
  if (plan.requests.length === 0 && !plan.fallbackRequest) return 0
  const { data: open, error } = await db
    .from('assistant_requests')
    .select('service')
    .eq('account_id', args.accountId)
    .eq('conversation_id', args.conversationId)
    .neq('status', 'done')
  if (error) throw new Error(`open requests lookup failed: ${error.message}`)

  const openServices = new Set(((open ?? []) as { service: string }[]).map((r) => r.service))
  const toInsert = plan.requests.filter((r) => {
    if (openServices.has(r.service)) return false
    openServices.add(r.service)
    return true
  })
  if (plan.requests.length === 0 && plan.fallbackRequest && (open ?? []).length === 0) {
    toInsert.push(plan.fallbackRequest)
  }
  if (toInsert.length === 0) return 0

  const { error: insertError } = await db.from('assistant_requests').insert(
    toInsert.map((r) => ({
      account_id: args.accountId,
      contact_id: args.contactId,
      conversation_id: args.conversationId,
      channel,
      service: r.service,
      summary: r.summary,
      data: r.data,
      priority: r.priority,
      contact_preference: r.contactPreference,
      call_phone: r.callPhone,
      call_slot: r.callSlot,
    })),
  )
  if (insertError) throw new Error(`request insert failed: ${insertError.message}`)
  return toInsert.length
}

async function logAssistantError(
  db: Db,
  accountId: string,
  conversationId: string,
  kind: string,
  detail: unknown,
): Promise<void> {
  try {
    const text = detail instanceof Error ? detail.message : String(detail ?? '')
    await db.from('assistant_errors').insert({
      account_id: accountId,
      conversation_id: conversationId,
      kind,
      detail: text.slice(0, 2000),
    })
  } catch (err) {
    console.error('[assistant] could not record the error:', err)
  }
}
