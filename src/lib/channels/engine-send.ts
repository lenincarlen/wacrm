// ============================================================
// Bot-side sends on Messenger / Instagram (the AI auto-reply). The
// counterpart of engineSendText in src/lib/flows/meta-send.ts, which
// only speaks WhatsApp: same persisted row shape (sender_type 'bot').
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { decrypt } from '@/lib/whatsapp/encryption'

import {
  buildMetaMessages,
  loadSendConnection,
  metaRecipientId,
  sendMetaMessages,
  sendMetaTypingOn,
  type MetaOutboundParams,
  type SendConnection,
} from './meta-send'
import { conversationChannel, type MetaSocialChannel } from './types'

interface Target {
  channel: MetaSocialChannel
  recipientId: string
  connection: SendConnection
}

async function resolveTarget(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
): Promise<Target> {
  const { data: conv, error } = await db
    .from('conversations')
    .select('id, channel, channel_connection_id, contact:contacts(id, messenger_psid, instagram_igsid)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !conv) throw new Error('Conversation not found')

  const channel = conversationChannel(conv)
  if (channel === 'whatsapp') throw new Error('Not a Messenger / Instagram conversation')

  const contact = Array.isArray(conv.contact) ? conv.contact[0] : conv.contact
  const recipientId = metaRecipientId(channel, contact)
  if (!recipientId) throw new Error(`Contact has no ${channel} id`)

  const connection = await loadSendConnection(db, accountId, channel, conv.channel_connection_id)
  if (!connection) throw new Error(`No connected ${channel} account`)

  return { channel, recipientId, connection }
}

/** Send and persist a bot text on a Messenger / Instagram conversation. */
export async function engineSendChannelText(args: {
  db: SupabaseClient
  accountId: string
  conversationId: string
  text: string
  aiGenerated?: boolean
  fetchImpl?: typeof fetch
}): Promise<{ message_id: string }> {
  return engineSendChannelMessage({
    ...args,
    params: { messageType: 'text', contentText: args.text },
  })
}

/**
 * Send and persist a bot message (text or interactive menu, sent as
 * quick replies) on a Messenger / Instagram conversation.
 */
export async function engineSendChannelMessage(args: {
  db: SupabaseClient
  accountId: string
  conversationId: string
  params: MetaOutboundParams
  aiGenerated?: boolean
  fetchImpl?: typeof fetch
}): Promise<{ message_id: string }> {
  const { db, accountId, conversationId, params } = args
  const target = await resolveTarget(db, accountId, conversationId)

  const mid = await sendMetaMessages({
    channel: target.channel,
    pageId: target.connection.page_id,
    accessToken: decrypt(target.connection.access_token),
    recipientId: target.recipientId,
    messages: buildMetaMessages(target.channel, params),
    fetchImpl: args.fetchImpl,
  })

  const interactive = params.messageType === 'interactive' ? (params.interactivePayload ?? null) : null
  const text = interactive ? interactive.body : (params.contentText ?? '')
  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: conversationId,
    sender_type: 'bot',
    content_type: interactive ? 'interactive' : 'text',
    content_text: text,
    ...(interactive ? { interactive_payload: interactive } : {}),
    message_id: mid,
    status: 'sent',
    ai_generated: args.aiGenerated ?? false,
  })
  if (msgErr) throw new Error(`Message sent but failed to save: ${msgErr.message}`)

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({ last_message_text: text, last_message_at: now, updated_at: now })
    .eq('id', conversationId)
    .eq('account_id', accountId)

  return { message_id: mid }
}

/** Best-effort "typing…" on a Messenger / Instagram conversation. Never throws. */
export async function showChannelTyping(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  try {
    const target = await resolveTarget(db, accountId, conversationId)
    await sendMetaTypingOn({
      pageId: target.connection.page_id,
      accessToken: decrypt(target.connection.access_token),
      recipientId: target.recipientId,
      fetchImpl,
    })
  } catch (err) {
    console.warn('[channels] typing indicator failed (continuing):', err)
  }
}
