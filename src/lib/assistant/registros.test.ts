import { describe, expect, it } from 'vitest'

import { formatDecimal, groupRequestsByStatus, parseDecimalInput, rateStatus } from './registros'
import type { AssistantRequest } from './types'

describe('parseDecimalInput', () => {
  it.each([
    ['29,90', 29.9],
    ['29.90', 29.9],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['400', 400],
    [' 29,43 ', 29.43],
    ['1.000.000', 1000000],
  ])('%s → %s', (raw, expected) => {
    expect(parseDecimalInput(raw)).toBe(expected)
  })

  it.each(['', 'abc', '29,9a', '-5'])('rejects %s', (raw) => {
    expect(parseDecimalInput(raw)).toBeNull()
  })
})

describe('formatDecimal', () => {
  it('uses Spanish separators', () => {
    expect(formatDecimal('29.9000')).toBe('29,90')
    expect(formatDecimal(29.4321)).toBe('29,4321')
    expect(formatDecimal(12345.6, 2)).toBe('12.345,60')
    expect(formatDecimal(null)).toBe('')
  })
})

describe('rateStatus', () => {
  const today = '2026-12-08'
  it('labels each row', () => {
    expect(rateStatus({ kind: 'transfer', active: true, updated_on: today, rate: 29.9 }, today)).toBe('today')
    expect(rateStatus({ kind: 'transfer', active: true, updated_on: '2026-12-07', rate: 29.9 }, today)).toBe('stale')
    expect(rateStatus({ kind: 'info', active: true, updated_on: null, rate: null }, today)).toBe('info')
    expect(rateStatus({ kind: 'currency', active: false, updated_on: today, rate: 1 }, today)).toBe('inactive')
  })
})

describe('groupRequestsByStatus', () => {
  const req = (id: string, status: AssistantRequest['status'], priority: AssistantRequest['priority'], created_at: string) =>
    ({ id, status, priority, created_at }) as AssistantRequest

  it('groups by status, high priority and newest first', () => {
    const groups = groupRequestsByStatus([
      req('a', 'pending_agent', 'low', '2026-12-08T10:00:00Z'),
      req('b', 'pending_agent', 'high', '2026-12-08T09:00:00Z'),
      req('c', 'pending_agent', 'high', '2026-12-08T11:00:00Z'),
      req('d', 'done', 'medium', '2026-12-08T11:00:00Z'),
    ])
    expect(groups.pending_agent.map((r) => r.id)).toEqual(['c', 'b', 'a'])
    expect(groups.done.map((r) => r.id)).toEqual(['d'])
    expect(groups.in_progress).toEqual([])
  })
})
