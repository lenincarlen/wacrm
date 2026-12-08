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
