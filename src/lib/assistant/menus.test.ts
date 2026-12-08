import { describe, expect, it } from 'vitest'

import { buildMenuItems, menuKeyFromName, menuReplyId, parseLastMenu, resolveMenuChoice, snapshotMenu } from './menus'
import { numberedMenuText, renderMenu } from './menu-render'
import type { AssistantMenu, AssistantMenuOption, Rate } from './types'

const TODAY = '2026-12-08'

function menu(over: Partial<AssistantMenu> = {}): AssistantMenu {
  return {
    id: 'menu-envios',
    account_id: 'acc',
    key: 'envios',
    name: 'Envíos',
    is_main: false,
    intro: '¿A qué país quieres enviar? Elige el número:',
    footer: null,
    button_label: 'Ver países',
    rate_source: 'transfer_rates',
    created_at: '',
    updated_at: '',
    ...over,
  }
}

function option(over: Partial<AssistantMenuOption>): AssistantMenuOption {
  return {
    id: 'opt',
    account_id: 'acc',
    menu_id: 'menu-envios',
    position: 0,
    label: 'Opción',
    description: null,
    active: true,
    action: 'ai',
    target_menu_id: null,
    reply_text: null,
    topic: null,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

function rate(over: Partial<Rate>): Rate {
  return {
    id: 'rate',
    account_id: 'acc',
    concept: 'País',
    kind: 'transfer',
    currency: 'XXX',
    rate: 1,
    threshold_eur: null,
    special_rate: null,
    condition: null,
    updated_on: TODAY,
    active: true,
    sort_order: 0,
    created_at: '',
    updated_at: '',
    ...over,
  }
}

const rates = [
  rate({ id: 'r-hn', concept: 'Honduras', sort_order: 1 }),
  rate({ id: 'r-co', concept: 'Colombia', sort_order: 2 }),
  rate({ id: 'r-old', concept: 'Perú', sort_order: 0, updated_on: '2026-12-07' }),
  rate({ id: 'r-off', concept: 'Ecuador', active: false }),
  rate({ id: 'r-usd', concept: 'Dólares', kind: 'currency' }),
]
const options = [
  option({ id: 'o-otro', label: 'Otro país', position: 1 }),
  option({ id: 'o-hidden', label: 'Oculta', position: 2, active: false }),
  option({ id: 'o-elsewhere', label: 'De otro menú', menu_id: 'other' }),
]

describe('buildMenuItems', () => {
  it("lists today's rates of the menu's kind, then the active options", () => {
    const items = buildMenuItems(menu(), options, rates, TODAY)
    expect(items.map((i) => [i.n, i.label])).toEqual([
      [1, 'Honduras'],
      [2, 'Colombia'],
      [3, 'Otro país'],
    ])
    expect(items[0].rate?.id).toBe('r-hn')
    expect(items[2].option?.id).toBe('o-otro')
  })

  it('without a rate source shows only the options, in position order', () => {
    const items = buildMenuItems(
      menu({ rate_source: null }),
      [option({ id: 'b', label: 'B', position: 2 }), option({ id: 'a', label: 'A', position: 1 })],
      rates,
      TODAY,
    )
    expect(items.map((i) => i.label)).toEqual(['A', 'B'])
  })
})

describe('resolveMenuChoice', () => {
  const last = snapshotMenu('menu-envios', buildMenuItems(menu(), options, rates, TODAY))

  it('stores what each number meant', () => {
    expect(last.items).toEqual([
      { n: 1, label: 'Honduras', rate_id: 'r-hn' },
      { n: 2, label: 'Colombia', rate_id: 'r-co' },
      { n: 3, label: 'Otro país', option_id: 'o-otro' },
    ])
  })

  it.each(['2', ' 2 ', '2.', '2)', 'opción 2', 'Opcion 2', 'la 2', 'el número 2', 'nº 2', '#2'])(
    'reads %j as item 2',
    (text) => expect(resolveMenuChoice({ text }, last)?.label).toBe('Colombia'),
  )

  it('matches the exact label ignoring case and accents', () => {
    expect(resolveMenuChoice({ text: 'otro pais' }, last)?.option_id).toBe('o-otro')
  })

  it('resolves a tapped row of the same menu only', () => {
    expect(resolveMenuChoice({ text: '1. Honduras', replyId: menuReplyId('menu-envios', 1) }, last)?.rate_id).toBe('r-hn')
    expect(resolveMenuChoice({ text: '1. Honduras', replyId: menuReplyId('menu-main', 1) }, last)).toBeNull()
  })

  it('leaves free text, out-of-range numbers and amounts to the AI', () => {
    expect(resolveMenuChoice({ text: '¿a cómo está Honduras?' }, last)).toBeNull()
    expect(resolveMenuChoice({ text: '9' }, last)).toBeNull()
    expect(resolveMenuChoice({ text: '300' }, last)).toBeNull()
    expect(resolveMenuChoice({ text: '300 euros' }, last)).toBeNull()
    expect(resolveMenuChoice({ text: '2' }, null)).toBeNull()
  })

  it('parses a stored snapshot defensively', () => {
    expect(parseLastMenu(JSON.parse(JSON.stringify(last)))).toEqual(last)
    expect(parseLastMenu({ menu_id: 'x', items: [{ n: '1' }, { n: 2, label: 'B' }] })).toEqual({
      menu_id: 'x',
      items: [{ n: 2, label: 'B' }],
    })
    expect(parseLastMenu('nope')).toBeNull()
    expect(parseLastMenu(null)).toBeNull()
  })
})

describe('renderMenu', () => {
  const items = buildMenuItems(menu(), options, rates, TODAY)

  it('numbers the text version', () => {
    expect(numberedMenuText(menu({ footer: 'Escribe el número.' }), items)).toBe(
      '¿A qué país quieres enviar? Elige el número:\n\n1. Honduras\n2. Colombia\n3. Otro país\n\nEscribe el número.',
    )
  })

  it('sends a WhatsApp list with numbered rows and menu-scoped ids', () => {
    const out = renderMenu('whatsapp', menu(), items)
    expect(out.messageType).toBe('interactive')
    if (out.messageType !== 'interactive' || out.interactivePayload.kind !== 'list') throw new Error()
    expect(out.interactivePayload.button_label).toBe('Ver países')
    expect(out.interactivePayload.sections[0].rows[0]).toEqual({ id: 'am:menu-envios:1', title: '1. Honduras' })
  })

  it('clips long WhatsApp row titles and keeps the full label below', () => {
    const long = buildMenuItems(
      menu({ rate_source: null }),
      [option({ label: 'Recargas, fotocopias, impresiones y escaneo' })],
      [],
      TODAY,
    )
    const out = renderMenu('whatsapp', menu(), long)
    if (out.messageType !== 'interactive' || out.interactivePayload.kind !== 'list') throw new Error()
    const row = out.interactivePayload.sections[0].rows[0]
    expect(row.title.length).toBeLessThanOrEqual(24)
    expect(row.title.endsWith('…')).toBe(true)
    expect(row.description).toBe('Recargas, fotocopias, impresiones y escaneo')
  })

  it('falls back to numbered text over 10 WhatsApp rows', () => {
    const many = Array.from({ length: 11 }, (_, i) => option({ id: `o${i}`, label: `Opción ${i + 1}`, position: i }))
    const out = renderMenu('whatsapp', menu(), buildMenuItems(menu({ rate_source: null }), many, [], TODAY))
    expect(out.messageType).toBe('text')
    expect(out.contentText).toContain('11. Opción 11')
  })

  it('uses numbered text with quick replies on Messenger and Instagram', () => {
    for (const channel of ['messenger', 'instagram'] as const) {
      const out = renderMenu(channel, menu(), items)
      expect(out.messageType).toBe('interactive')
      if (out.messageType !== 'interactive') throw new Error()
      expect(out.interactivePayload.body).toContain('1. Honduras')
    }
  })

  it('sends only the intro when a menu has no items', () => {
    expect(renderMenu('whatsapp', menu(), [])).toEqual({
      messageType: 'text',
      contentText: '¿A qué país quieres enviar? Elige el número:',
    })
  })
})

describe('menuKeyFromName', () => {
  it('slugs the name and avoids taken keys', () => {
    expect(menuKeyFromName('Citas previas', [])).toBe('citas_previas')
    expect(menuKeyFromName('Envíos de dinero!', ['envios_de_dinero'])).toBe('envios_de_dinero_2')
    expect(menuKeyFromName('¿?', ['menu'])).toBe('menu_2')
    expect(menuKeyFromName('x'.repeat(60), [])).toMatch(/^[a-z0-9_-]{1,40}$/)
  })
})
