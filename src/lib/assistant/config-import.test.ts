import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildAssistantExport, parseAssistantImport } from './config-import'
import { assistantSettingsFromRow, parseAssistantSettings } from './settings-form'
import type { AssistantMenu, AssistantMenuOption, Rate } from './types'

const example = readFileSync(join(process.cwd(), 'docs', 'asistente-ejemplo-locutorio.json'), 'utf8')

const menusJson = (menus: unknown) => JSON.stringify({ menus })

describe('parseAssistantImport', () => {
  it('accepts the documented example and its assistant section validates', () => {
    const parsed = parseAssistantImport(example)
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.error))
    const { assistant, menus, rates } = parsed.value
    expect(menus?.filter((m) => m.is_main).map((m) => m.key)).toEqual(['main'])
    expect(menus?.find((m) => m.key === 'main')?.options).toHaveLength(8)
    expect(rates?.find((r) => r.concept === 'Honduras')).toMatchObject({ kind: 'transfer', currency: 'HNL', rate: null })
    const form = parseAssistantSettings(assistantSettingsFromRow(assistant as never))
    expect(form).toMatchObject({ ok: true, value: { assistant_name: 'Danny', max_transfer_eur: 2800, enabled: false } })
  })

  it('keeps only known assistant fields', () => {
    const parsed = parseAssistantImport(JSON.stringify({ assistant: { tone: 'x', account_id: 'other', id: 'y' } }))
    expect(parsed).toEqual({ ok: true, value: { assistant: { tone: 'x' }, menus: null, rates: null } })
  })

  it.each([
    ['not json', 'json'],
    ['[]', 'root'],
    ['{}', 'empty'],
    [JSON.stringify({ assistant: [] }), 'assistantObject'],
    [menusJson({}), 'menusList'],
    [menusJson([{ key: 'Main!', intro: 'x' }]), 'menuKey'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true }, { key: 'a', intro: 'y' }]), 'menuKeyRepeated'],
    [menusJson([{ key: 'a', intro: ' ', is_main: true }]), 'menuIntro'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, button_label: 'x'.repeat(21) }]), 'menuButton'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, rate_source: 'gold' }]), 'menuRateSource'],
    [menusJson([{ key: 'a', intro: 'x' }]), 'oneMain'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true }, { key: 'b', intro: 'y', is_main: true }]), 'oneMain'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, options: [{ label: 'L', action: 'jump' }] }]), 'optionAction'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, options: [{ label: '', action: 'ai' }] }]), 'optionLabel'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, options: [{ label: 'L', action: 'submenu' }] }]), 'optionTarget'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, options: [{ label: 'L', action: 'text' }] }]), 'optionReply'],
    [menusJson([{ key: 'a', intro: 'x', is_main: true, options: [{ label: 'L', action: 'submenu', target: 'zz' }] }]), 'unknownTarget'],
    [JSON.stringify({ rates: [{ concept: 'X', kind: 'gold' }] }), 'rateKind'],
    [JSON.stringify({ rates: [{ concept: 'X', kind: 'transfer', rate: -1 }] }), 'rateNumbers'],
    [JSON.stringify({ rates: [{ concept: 'X', kind: 'transfer', threshold_eur: 400 }] }), 'ratePair'],
    [JSON.stringify({ rates: [{ concept: 'X', kind: 'transfer' }, { concept: 'x', kind: 'transfer' }] }), 'rateRepeated'],
  ])('rejects %s with %s', (text, code) => {
    const parsed = parseAssistantImport(text)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error.code).toBe(code)
  })

  it('an empty menu list is allowed (removes every menu)', () => {
    expect(parseAssistantImport(menusJson([]))).toMatchObject({ ok: true, value: { menus: [] } })
  })
})

describe('buildAssistantExport', () => {
  it('round-trips through the importer, with targets as menu keys', () => {
    const menus = [
      { id: 'm2', key: 'envios', name: 'Envíos', is_main: false, intro: '¿País?', footer: null, button_label: 'Ver', rate_source: 'transfer_rates' },
      { id: 'm1', key: 'main', name: 'Principal', is_main: true, intro: 'Elige:', footer: null, button_label: 'Ver', rate_source: null },
    ] as AssistantMenu[]
    const options = [
      { menu_id: 'm1', position: 2, label: 'Asesor', description: null, active: true, action: 'human', target_menu_id: null, reply_text: null, topic: null },
      { menu_id: 'm1', position: 1, label: 'Envíos', description: null, active: false, action: 'submenu', target_menu_id: 'm2', reply_text: null, topic: null },
    ] as AssistantMenuOption[]
    const rates = [
      { concept: 'Honduras', kind: 'transfer', currency: 'HNL', rate: '29.9000', threshold_eur: '400.00', special_rate: '29.4300', condition: null, active: true, sort_order: 1 },
    ] as Rate[]
    const out = buildAssistantExport({
      config: { tone: 'Cercano', max_transfer_eur: '2800.00', id: 'hidden' },
      menus,
      options,
      rates,
    })
    expect(out.assistant).toEqual({ tone: 'Cercano', max_transfer_eur: 2800 })
    const main = (out.menus as { key: string; options: { label: string; target: string | null; active: boolean }[] }[])[0]
    expect(main.key).toBe('main')
    expect(main.options.map((o) => [o.label, o.target, o.active])).toEqual([
      ['Envíos', 'envios', false],
      ['Asesor', null, true],
    ])
    const again = parseAssistantImport(JSON.stringify(out))
    if (!again.ok) throw new Error(JSON.stringify(again.error))
    expect(again.value.rates?.[0]).toMatchObject({ rate: 29.9, threshold_eur: 400, special_rate: 29.43 })
  })
})
