// Pause the bot when a person answers from the CRM (migration 064).
// Make + SendPulse couldn't tell a staff reply from a bot reply, so
// staff had to flip the mode by hand; here the send path knows.

import type { SupabaseClient } from '@supabase/supabase-js'

import { botModePatch } from './bot-mode'

export const DEFAULT_HUMAN_PAUSE_HOURS = 12

/** The account's configured pause, or the default when unset. */
export async function loadHumanPauseHours(
  db: SupabaseClient,
  accountId: string,
): Promise<number> {
  const { data } = await db
    .from('assistant_configs')
    .select('human_pause_hours')
    .eq('account_id', accountId)
    .maybeSingle()
  const hours = (data as { human_pause_hours?: number } | null)?.human_pause_hours
  return typeof hours === 'number' && hours > 0 ? hours : DEFAULT_HUMAN_PAUSE_HOURS
}

/**
 * Put the conversation in temporary human mode after a staff reply.
 * Leaves a fixed human mode alone. Best-effort: never throws.
 */
export async function pauseBotAfterAgentReply(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
  now: Date = new Date(),
): Promise<void> {
  try {
    const hours = await loadHumanPauseHours(db, accountId)
    const { bot_paused_until } = botModePatch('human', hours, now)
    const { error } = await db
      .from('conversations')
      .update({ bot_paused_until })
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .eq('ai_autoreply_disabled', false)
    if (error) console.warn('[assistant] pause after agent reply failed:', error.message)
  } catch (err) {
    console.warn('[assistant] pause after agent reply failed:', err)
  }
}
