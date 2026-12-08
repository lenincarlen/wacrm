import { describe, expect, it } from 'vitest'

import { botMode, botModePatch } from './bot-mode'
import { formatRequestReference, isRateUsable, todayInTimeZone, toNumber } from './rates'

const NOW = new Date('2026-12-08T10:00:00Z')

describe('botMode', () => {
  it('derives the mode from the two columns', () => {
    expect(botMode({}, NOW)).toBe('bot')
    expect(botMode({ ai_autoreply_disabled: true, bot_paused_until: '2099-01-01T00:00:00Z' }, NOW)).toBe(
      'human_fixed',
    )
    expect(botMode({ bot_paused_until: '2026-12-08T21:00:00Z' }, NOW)).toBe('human')
    expect(botMode({ bot_paused_until: '2026-12-08T09:59:59Z' }, NOW)).toBe('bot')
  })

  it('builds the patch for each mode', () => {
    expect(botModePatch('human', 12, NOW)).toEqual({
      ai_autoreply_disabled: false,
      bot_paused_until: '2026-12-08T22:00:00.000Z',
    })
    expect(botModePatch('human_fixed', 12, NOW)).toEqual({
      ai_autoreply_disabled: true,
      bot_paused_until: null,
    })
    expect(botModePatch('bot', 12, NOW)).toEqual({ ai_autoreply_disabled: false, bot_paused_until: null })
    expect(botMode(botModePatch('human', 12, NOW), NOW)).toBe('human')
  })
})

describe('rates', () => {
  it("uses the business's calendar day", () => {
    // 23:30 UTC on 7 Dec is already 8 Dec in Madrid.
    const lateUtc = new Date('2026-12-07T23:30:00Z')
    expect(todayInTimeZone('Europe/Madrid', lateUtc)).toBe('2026-12-08')
    expect(todayInTimeZone('UTC', lateUtc)).toBe('2026-12-07')
    expect(todayInTimeZone('Not/AZone', lateUtc)).toBe('2026-12-07')
  })

  it('only quotes active rates updated today; info rows never expire', () => {
    const base = { kind: 'transfer' as const, active: true, updated_on: '2026-12-08', rate: '29.9000' }
    expect(isRateUsable(base, '2026-12-08')).toBe(true)
    expect(isRateUsable({ ...base, updated_on: '2026-12-07' }, '2026-12-08')).toBe(false)
    expect(isRateUsable({ ...base, active: false }, '2026-12-08')).toBe(false)
    expect(isRateUsable({ ...base, rate: null }, '2026-12-08')).toBe(false)
    expect(isRateUsable({ kind: 'info', active: true, updated_on: null, rate: null }, '2026-12-08')).toBe(true)
  })

  it('parses NUMERIC values and formats references', () => {
    expect(toNumber('29.4300')).toBe(29.43)
    expect(toNumber(400)).toBe(400)
    expect(toNumber('')).toBeNull()
    expect(toNumber('abc')).toBeNull()
    expect(formatRequestReference(42)).toBe('SOL-000042')
  })
})
