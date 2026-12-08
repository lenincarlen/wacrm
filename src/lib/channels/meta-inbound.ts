// ============================================================
// Inbound Messenger / Instagram messages → contacts, conversations,
// messages. Mirrors the WhatsApp webhook's processMessage
// (src/app/api/whatsapp/webhook/route.ts) step for step:
//
//   connection (routing) → contact → conversation → idempotent message
//   insert → first-inbound claim → unread bump → reopen → public
//   webhook events.
//
// Not here: Flows, automations and broadcasts stay WhatsApp-only. The
// AI auto-reply runs through `onMessageStored` (see the webhook route).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import type { WebhookEvent } from '@/lib/webhooks/events'

import {
  fallbackContactName,
  type MetaUserProfile,
} from './meta-graph'
import {
  toInboundContent,
  type MetaDeliveryEvent,
  type MetaMessageEvent,
  type MetaReadEvent,
  type MetaWebhookEvent,
} from './meta-webhook'
import { statusesAdvanceableTo } from '@/lib/whatsapp/message-status'
import type { MetaSocialChannel } from './types'

export interface ChannelConnection {
  id: string
  account_id: string
  user_id: string
  channel: MetaSocialChannel
  page_id: string
  instagram_account_id: string | null
  /** Encrypted at rest. */
  access_token: string
}

export interface StoredInboundMessage {
  connection: ChannelConnection
  accountId: string
  contactId: string
  conversationId: string
  channel: MetaSocialChannel
  messageId: string
  mid: string
  text: string
  interactiveReplyId: string | null
  /** messages.content_type (text, image, audio, …). */
  contentType: string
}

export interface MetaInboundDeps {
  db: SupabaseClient
  decryptToken: (encrypted: string) => string
  fetchProfile: (args: {
    channel: MetaSocialChannel
    userId: string
    accessToken: string
  }) => Promise<MetaUserProfile>
  dispatchEvent: (
    db: SupabaseClient,
    accountId: string,
    event: WebhookEvent,
    data: unknown,
  ) => Promise<void>
  /** Runs after a new (non-replayed) message is stored. Must not throw. */
  onMessageStored?: (message: StoredInboundMessage) => Promise<void>
}

const CONTACT_ID_COLUMN: Record<MetaSocialChannel, 'messenger_psid' | 'instagram_igsid'> = {
  messenger: 'messenger_psid',
  instagram: 'instagram_igsid',
}

type Row = Record<string, unknown> & { id: string }

export async function loadChannelConnection(
  db: SupabaseClient,
  channel: MetaSocialChannel,
  recipientId: string,
): Promise<ChannelConnection | null> {
  const routingColumn = channel === 'messenger' ? 'page_id' : 'instagram_account_id'
  const { data, error } = await db
    .from('channel_connections')
    .select('id, account_id, user_id, channel, page_id, instagram_account_id, access_token')
    .eq('channel', channel)
    .eq(routingColumn, recipientId)
    .eq('status', 'connected')
    .maybeSingle()

  if (error) {
    console.error('[meta-webhook] connection lookup failed:', error.message)
    return null
  }
  return (data as ChannelConnection | null) ?? null
}

async function findContact(
  db: SupabaseClient,
  accountId: string,
  channel: MetaSocialChannel,
  senderId: string,
): Promise<Row | null> {
  const { data, error } = await db
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq(CONTACT_ID_COLUMN[channel], senderId)
    .maybeSingle()
  if (error) {
    console.error('[meta-webhook] contact lookup failed:', error.message)
    return null
  }
  return (data as Row | null) ?? null
}

async function findOrCreateContact(
  deps: MetaInboundDeps,
  connection: ChannelConnection,
  event: MetaMessageEvent,
): Promise<Row | null> {
  const { db } = deps
  const { channel, senderId } = event
  const existing = await findContact(db, connection.account_id, channel, senderId)
  if (existing) return existing

  let profile: MetaUserProfile = { name: null, username: null }
  try {
    profile = await deps.fetchProfile({
      channel,
      userId: senderId,
      accessToken: deps.decryptToken(connection.access_token),
    })
  } catch {
    // Name lookup is cosmetic; never block the message on it.
  }

  const { data, error } = await db
    .from('contacts')
    .insert({
      account_id: connection.account_id,
      user_id: connection.user_id,
      // No phone number on these channels. '' is what migration 022's
      // partial unique index tolerates; the channel ID keeps it unique.
      phone: '',
      name: profile.name ?? fallbackContactName(channel, senderId, profile.username),
      [CONTACT_ID_COLUMN[channel]]: senderId,
      ...(channel === 'instagram' && profile.username
        ? { instagram_username: profile.username }
        : {}),
    })
    .select()
    .single()

  if (error) {
    // Lost a race with a concurrent delivery for the same sender.
    if (isUniqueViolation(error)) {
      return findContact(db, connection.account_id, channel, senderId)
    }
    console.error('[meta-webhook] contact create failed:', error.message)
    return null
  }
  return data as Row
}

async function findConversation(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  channel: MetaSocialChannel,
): Promise<Row | null | undefined> {
  const { data, error } = await db
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('channel', channel)
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) {
    console.error('[meta-webhook] conversation lookup failed:', error.message)
    return undefined
  }
  return ((data as Row[] | null) ?? [])[0] ?? null
}

async function findOrCreateConversation(
  db: SupabaseClient,
  connection: ChannelConnection,
  contactId: string,
  channel: MetaSocialChannel,
): Promise<{ conversation: Row; created: boolean } | null> {
  const existing = await findConversation(db, connection.account_id, contactId, channel)
  if (existing === undefined) return null
  if (existing) {
    // Keep replies going out through the page the customer last wrote
    // to (migration 063); also backfills threads from before 063.
    if (existing.channel_connection_id !== connection.id) {
      const { error } = await db
        .from('conversations')
        .update({ channel_connection_id: connection.id })
        .eq('id', existing.id)
      if (error) {
        console.error('[meta-webhook] connection link failed:', error.message)
      } else {
        existing.channel_connection_id = connection.id
      }
    }
    return { conversation: existing, created: false }
  }

  const { data, error } = await db
    .from('conversations')
    .insert({
      account_id: connection.account_id,
      user_id: connection.user_id,
      contact_id: contactId,
      channel,
      channel_connection_id: connection.id,
    })
    .select()
    .single()

  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findConversation(db, connection.account_id, contactId, channel)
      if (raced) return { conversation: raced, created: false }
    }
    console.error('[meta-webhook] conversation create failed:', error.message)
    return null
  }
  return { conversation: data as Row, created: true }
}

async function lookupReplyTarget(
  db: SupabaseClient,
  conversationId: string,
  mid: string,
): Promise<string | null> {
  const { data } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('message_id', mid)
    .limit(1)
  return ((data as { id: string }[] | null) ?? [])[0]?.id ?? null
}

/** Store one inbound message. Returns false when skipped or replayed. */
export async function processMetaMessage(
  deps: MetaInboundDeps,
  connection: ChannelConnection,
  event: MetaMessageEvent,
): Promise<boolean> {
  const { db } = deps
  const accountId = connection.account_id

  const contact = await findOrCreateContact(deps, connection, event)
  if (!contact) return false

  const conv = await findOrCreateConversation(db, connection, contact.id, event.channel)
  if (!conv) return false
  const conversation = conv.conversation

  if (conv.created) {
    await deps.dispatchEvent(db, accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contact.id,
      channel: event.channel,
    })
  }

  const content = toInboundContent(event)
  const receivedAt = new Date(event.timestampMs).toISOString()
  const replyTo = event.replyToMid
    ? await lookupReplyTarget(db, conversation.id, event.replyToMid)
    : null

  // Idempotent: Meta retries deliveries with the same mid. The
  // (conversation_id, message_id) unique index (migration 037) turns a
  // replay into a no-op, and an empty result tells us to stop before
  // bumping unread or firing events twice.
  const { data: inserted, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'customer',
        content_type: content.contentType,
        content_text: content.contentText,
        media_url: content.mediaUrl,
        message_id: event.mid,
        status: 'delivered',
        created_at: receivedAt,
        reply_to_message_id: replyTo,
        interactive_reply_id: content.interactiveReplyId,
        error_title: content.errorTitle,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')

  if (error) {
    console.error('[meta-webhook] message insert failed:', error.message)
    return false
  }
  const insertedRow = ((inserted as { id: string }[] | null) ?? [])[0]
  if (!insertedRow) return false

  await claimFirstInboundMessage(
    db,
    conversation as { id: string; first_inbound_at?: string | null },
    receivedAt,
  )

  const { error: bumpError } = await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: content.previewText || `[${content.contentType}]`,
  })
  if (bumpError) {
    console.error('[meta-webhook] conversation bump failed:', bumpError.message)
  }

  await reopenClosedConversation(db, conversation as { id: string; status?: string | null })

  if (deps.onMessageStored) {
    await deps.onMessageStored({
      connection,
      accountId,
      contactId: contact.id,
      conversationId: conversation.id,
      channel: event.channel,
      messageId: insertedRow.id,
      mid: event.mid,
      text: content.contentText ?? '',
      interactiveReplyId: content.interactiveReplyId,
      contentType: content.contentType,
    })
  }

  await deps.dispatchEvent(db, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contact.id,
    channel: event.channel,
    message_id: event.mid,
    content_type: content.contentType,
    text: content.contentText,
  })

  return true
}

/**
 * Process a parsed webhook batch. Message events are stored in order;
 * read/delivery receipts are ignored until outbound sending lands.
 * Never throws — one bad event must not drop the rest of the batch.
 */
/**
 * Delivery / read receipts for our outbound messages. Messenger reports
 * a watermark (everything sent up to then), Instagram the read mid.
 * Statuses only move forward (sent → delivered → read). Never creates
 * contacts or conversations.
 */
export async function processMetaReceipt(
  db: SupabaseClient,
  connection: ChannelConnection,
  event: MetaReadEvent | MetaDeliveryEvent,
): Promise<void> {
  const status = event.kind === 'read' ? 'read' : 'delivered'
  const mids = event.kind === 'read' ? (event.mid ? [event.mid] : []) : event.mids
  if (mids.length === 0 && event.watermarkMs === null) return

  const contact = await findContact(db, connection.account_id, event.channel, event.senderId)
  if (!contact) return
  const conversation = await findConversation(db, connection.account_id, contact.id, event.channel)
  if (!conversation) return

  let query = db
    .from('messages')
    .update({ status })
    .eq('conversation_id', conversation.id)
    .in('sender_type', ['agent', 'bot'])
    .in('status', statusesAdvanceableTo(status))
  query =
    mids.length > 0
      ? query.in('message_id', mids)
      : query.lte('created_at', new Date(event.watermarkMs!).toISOString())

  const { error } = await query
  if (error) console.error('[meta-webhook] receipt update failed:', error.message)
}

export async function processMetaWebhookEvents(
  events: MetaWebhookEvent[],
  deps: MetaInboundDeps,
): Promise<void> {
  const connections = new Map<string, ChannelConnection | null>()

  for (const event of events) {
    try {
      const key = `${event.channel}:${event.recipientId}`
      if (!connections.has(key)) {
        connections.set(key, await loadChannelConnection(deps.db, event.channel, event.recipientId))
      }
      const connection = connections.get(key)
      if (!connection) {
        if (event.kind === 'message') {
          console.warn(
            `[meta-webhook] no connected ${event.channel} channel for ${event.recipientId}; message ${event.mid} skipped`,
          )
        }
        continue
      }
      if (event.kind === 'message') {
        await processMetaMessage(deps, connection, event)
      } else {
        await processMetaReceipt(deps.db, connection, event)
      }
    } catch (err) {
      console.error('[meta-webhook] event processing failed:', err)
    }
  }
}
