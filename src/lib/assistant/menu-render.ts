// How a fixed menu goes out on each channel:
//   WhatsApp           → interactive list (≤ 10 rows) whose row titles
//                        carry the number, so typing it works too
//   Messenger/Instagram → numbered text with quick replies (≤ 13)
//   anything bigger    → plain numbered text
// Every shape keeps the numbers, because the customer may answer by
// typing one.

import type { Channel } from '@/lib/channels/types'
import { META_QUICK_REPLY_MAX, META_TEXT_LIMIT } from '@/lib/channels/meta-send'
import { INTERACTIVE_LIMITS } from '@/lib/whatsapp/meta-api'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'

import { menuReplyId, type MenuItem } from './menus'
import type { AssistantMenu } from './types'

export type RenderedMenu =
  | { messageType: 'interactive'; interactivePayload: InteractiveMessagePayload; contentText: string }
  | { messageType: 'text'; contentText: string }

function clip(s: string, max: number): string {
  const t = s.trim()
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

/** "Intro\n\n1. A\n2. B\n\nFooter" */
export function numberedMenuText(
  menu: Pick<AssistantMenu, 'intro' | 'footer'>,
  items: MenuItem[],
): string {
  const parts = [menu.intro.trim()]
  if (items.length > 0) parts.push(items.map((i) => `${i.n}. ${i.label}`).join('\n'))
  if (menu.footer?.trim()) parts.push(menu.footer.trim())
  return parts.join('\n\n')
}

function whatsappList(
  menu: Pick<AssistantMenu, 'id' | 'intro' | 'footer' | 'button_label'>,
  items: MenuItem[],
): InteractiveMessagePayload | null {
  if (items.length === 0 || items.length > INTERACTIVE_LIMITS.maxListRowsTotal) return null
  const body = menu.intro.trim()
  if (!body || body.length > INTERACTIVE_LIMITS.bodyMaxLength) return null
  const footer = menu.footer?.trim()
  return {
    kind: 'list',
    body,
    ...(footer && footer.length <= INTERACTIVE_LIMITS.footerMaxLength ? { footer } : {}),
    button_label: clip(menu.button_label || 'Ver opciones', INTERACTIVE_LIMITS.buttonTitleMaxLength),
    sections: [
      {
        rows: items.map((item) => {
          const title = clip(`${item.n}. ${item.label}`, INTERACTIVE_LIMITS.listRowTitleMaxLength)
          // A clipped title keeps the full label readable underneath.
          const description =
            item.description?.trim() ||
            (title.endsWith('…') ? item.label : undefined)
          return {
            id: menuReplyId(menu.id, item.n),
            title,
            ...(description
              ? { description: clip(description, INTERACTIVE_LIMITS.listRowDescriptionMaxLength) }
              : {}),
          }
        }),
      },
    ],
  }
}

function quickReplyMenu(
  channel: Exclude<Channel, 'whatsapp'>,
  menu: Pick<AssistantMenu, 'id' | 'intro' | 'footer'>,
  items: MenuItem[],
  text: string,
): InteractiveMessagePayload | null {
  if (items.length === 0 || items.length > META_QUICK_REPLY_MAX) return null
  if (text.length > META_TEXT_LIMIT[channel]) return null
  return {
    kind: 'list',
    body: text,
    button_label: 'Opciones',
    sections: [
      { rows: items.map((item) => ({ id: menuReplyId(menu.id, item.n), title: `${item.n}. ${item.label}` })) },
    ],
  }
}

export function renderMenu(
  channel: Channel,
  menu: Pick<AssistantMenu, 'id' | 'intro' | 'footer' | 'button_label'>,
  items: MenuItem[],
): RenderedMenu {
  const text = numberedMenuText(menu, items)
  const payload =
    channel === 'whatsapp'
      ? whatsappList(menu, items)
      : quickReplyMenu(channel, menu, items, text)
  return payload
    ? { messageType: 'interactive', interactivePayload: payload, contentText: text }
    : { messageType: 'text', contentText: text }
}
