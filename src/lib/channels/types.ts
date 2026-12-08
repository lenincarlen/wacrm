// Messaging channels a conversation can run on (migration 062).

export const CHANNELS = ['whatsapp', 'messenger', 'instagram'] as const

export type Channel = (typeof CHANNELS)[number]

/** Channels delivered through the Messenger Platform webhook (Page / Instagram). */
export type MetaSocialChannel = Exclude<Channel, 'whatsapp'>

export function isChannel(value: unknown): value is Channel {
  return typeof value === 'string' && (CHANNELS as readonly string[]).includes(value)
}

/** Rows created before migration 062 (or a missing column) are WhatsApp. */
export function conversationChannel(conversation: { channel?: string | null }): Channel {
  return isChannel(conversation.channel) ? conversation.channel : 'whatsapp'
}
