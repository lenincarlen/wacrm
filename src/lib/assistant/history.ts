// Transcript for the assistant. Unlike the generic AI context it keeps
// interactive messages: the menus the bot sent (with their numbered
// rows) and the rows the customer tapped, so the AI sees what a number
// referred to.

import type { SupabaseClient } from '@supabase/supabase-js'

import { aiContextMessageLimit } from '@/lib/ai/defaults'
import type { ChatMessage } from '@/lib/ai/types'

export interface HistoryRow {
  sender_type: 'customer' | 'agent' | 'bot' | string
  content_type: string
  content_text: string | null
  interactive_payload?: unknown
}

function interactiveText(row: HistoryRow): string {
  const body = row.content_text?.trim() ?? ''
  const p = row.interactive_payload as
    | { kind?: string; sections?: { rows?: { title?: string }[] }[]; buttons?: { title?: string }[] }
    | null
    | undefined
  const titles =
    p?.kind === 'list'
      ? (p.sections ?? []).flatMap((s) => (s.rows ?? []).map((r) => r.title ?? ''))
      : p?.kind === 'buttons'
        ? (p.buttons ?? []).map((b) => b.title ?? '')
        : []
  const options = titles.filter((t) => t.trim()).join('\n')
  // Menu bodies are numbered text already on Messenger / Instagram.
  return options && !body.includes(options.split('\n')[0]) ? `${body}\n${options}`.trim() : body
}

/** Oldest-first chat turns from message rows given newest-first. */
export function historyFromRows(rowsNewestFirst: HistoryRow[]): ChatMessage[] {
  return [...rowsNewestFirst]
    .reverse()
    .map((row) => {
      const content =
        row.content_type === 'interactive' && row.sender_type !== 'customer'
          ? interactiveText(row)
          : (row.content_text ?? '').trim()
      return { role: row.sender_type === 'customer' ? 'user' : 'assistant', content } as ChatMessage
    })
    .filter((m) => m.content.length > 0)
}

export async function loadAssistantHistory(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text, interactive_payload')
    .eq('conversation_id', conversationId)
    .in('content_type', ['text', 'interactive'])
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return historyFromRows((data ?? []) as HistoryRow[])
}
