// Who answers a conversation: the bot or a person. Derived from two
// columns so there is a single source of truth (migration 064):
//   ai_autoreply_disabled = true  → 'human_fixed' (until resumed)
//   bot_paused_until in future    → 'human' (temporary pause)
//   otherwise                     → 'bot'

import type { BotMode } from './types'

export interface BotModeFields {
  ai_autoreply_disabled?: boolean | null
  bot_paused_until?: string | null
}

export function botMode(conv: BotModeFields, now: Date = new Date()): BotMode {
  if (conv.ai_autoreply_disabled) return 'human_fixed'
  if (conv.bot_paused_until && new Date(conv.bot_paused_until).getTime() > now.getTime()) {
    return 'human'
  }
  return 'bot'
}

/** Column values that put a conversation into `mode`. */
export function botModePatch(
  mode: BotMode,
  pauseHours: number,
  now: Date = new Date(),
): { ai_autoreply_disabled: boolean; bot_paused_until: string | null } {
  if (mode === 'human_fixed') return { ai_autoreply_disabled: true, bot_paused_until: null }
  if (mode === 'human') {
    return {
      ai_autoreply_disabled: false,
      bot_paused_until: new Date(now.getTime() + pauseHours * 3_600_000).toISOString(),
    }
  }
  return { ai_autoreply_disabled: false, bot_paused_until: null }
}
