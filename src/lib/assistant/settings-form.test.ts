import { describe, expect, it } from 'vitest'

import { assistantSettingsFromRow, parseAssistantSettings } from './settings-form'

describe('assistant settings form', () => {
  it('starts from the migration defaults and round-trips', () => {
    const form = assistantSettingsFromRow(null)
    expect(form).toMatchObject({
      timezone: 'Europe/Madrid',
      human_pause_hours: '12',
      optout_keywords: 'BAJA, STOP',
      followup_min_hours: '2',
      followup_max_hours: '22',
    })
    const parsed = parseAssistantSettings(form)
    expect(parsed).toMatchObject({ ok: true, value: { business_name: null, human_pause_hours: 12 } })
  })

  it('trims text, dedupes keywords and keeps the business data', () => {
    const parsed = parseAssistantSettings({
      ...assistantSettingsFromRow(null),
      business_name: '  El Paisa Locutorios ',
      privacy_policy_url: 'https://example.com/privacidad',
      optout_keywords: 'BAJA, STOP, BAJA,  darme de baja ',
    })
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        business_name: 'El Paisa Locutorios',
        optout_keywords: ['BAJA', 'STOP', 'darme de baja'],
      },
    })
  })

  it.each([
    [{ timezone: 'Marte/Olympus' }, 'timezone'],
    [{ privacy_policy_url: 'example.com' }, 'url'],
    [{ human_pause_hours: '0' }, 'pauseHours'],
    [{ human_pause_hours: '12.5' }, 'pauseHours'],
    [{ optout_keywords: ' , ' }, 'keywords'],
    [{ followup_min_hours: '22', followup_max_hours: '2' }, 'followupHours'],
    [{ followup_start_hour: '21', followup_end_hour: '10' }, 'followupWindow'],
  ])('rejects %o with %s', (patch, error) => {
    expect(parseAssistantSettings({ ...assistantSettingsFromRow(null), ...patch })).toEqual({
      ok: false,
      error,
    })
  })
})

describe('assistant building blocks (migration 065)', () => {
  it('reads NUMERIC and FAQ values from the row', () => {
    const form = assistantSettingsFromRow({
      max_transfer_eur: '2800.50',
      faq: [{ q: '¿Horario?', a: 'De 10 a 22.' }, 'junk'],
      enabled: true,
    } as never)
    expect(form).toMatchObject({ max_transfer_eur: '2800,5', enabled: true, menu_repeat_limit: '2' })
    expect(form.faq).toEqual([{ q: '¿Horario?', a: 'De 10 a 22.' }])
  })

  it('parses the blocks and drops empty FAQ rows', () => {
    const parsed = parseAssistantSettings({
      ...assistantSettingsFromRow(null),
      assistant_name: ' Danny ',
      max_transfer_eur: '2.800',
      catalog_url: 'https://wa.me/c/123',
      faq: [{ q: ' ¿Pagos? ', a: ' Tarjeta ' }, { q: '', a: '' }],
    })
    expect(parsed).toMatchObject({
      ok: true,
      value: {
        assistant_name: 'Danny',
        max_transfer_eur: 2800,
        catalog_url: 'https://wa.me/c/123',
        faq: [{ q: '¿Pagos?', a: 'Tarjeta' }],
        tone: null,
      },
    })
  })

  it.each([
    [{ catalog_url: 'wa.me/c/1' }, 'catalogUrl'],
    [{ max_transfer_eur: 'mucho' }, 'maxTransfer'],
    [{ max_transfer_eur: '0' }, 'maxTransfer'],
    [{ menu_repeat_limit: '0' }, 'menuRepeat'],
    [{ menu_repeat_limit: '11' }, 'menuRepeat'],
    [{ faq: [{ q: '¿Sin respuesta?', a: ' ' }] }, 'faq'],
  ])('rejects %o with %s', (patch, error) => {
    expect(parseAssistantSettings({ ...assistantSettingsFromRow(null), ...patch })).toEqual({ ok: false, error })
  })
})

describe('max transfer in euros', () => {
  it.each([
    ['2.800', 2800],
    ['2800', 2800],
    ['2.800,50', 2800.5],
    ['2800,5', 2800.5],
    ['1.234.567', 1234567],
    ['2.800 €', 2800],
  ])('%s → %s', (raw, n) => {
    expect(parseAssistantSettings({ ...assistantSettingsFromRow(null), max_transfer_eur: raw })).toMatchObject({
      ok: true,
      value: { max_transfer_eur: n },
    })
  })

  it('keeps the automatic texts, empty meaning the default', () => {
    const form = { ...assistantSettingsFromRow({ audio_reply: 'Escríbeme, por favor.' }), optout_reply: '  ' }
    expect(form.audio_reply).toBe('Escríbeme, por favor.')
    expect(parseAssistantSettings(form)).toMatchObject({
      ok: true,
      value: { audio_reply: 'Escríbeme, por favor.', optout_reply: null, promo_question: null },
    })
    expect(parseAssistantSettings({ ...form, media_reply: 'x'.repeat(1001) })).toEqual({ ok: false, error: 'textLength' })
  })
})
