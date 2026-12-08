import { describe, expect, it } from 'vitest'

import { notificationText } from './notification-text'

const t = (key: string, values?: Record<string, unknown>) => `${key}${values ? JSON.stringify(values) : ''}`

describe('notificationText', () => {
  it('translates request notifications around the stored reference', () => {
    expect(
      notificationText({ type: 'assistant_request', title: '#12 · vuelos', body: 'Ana: Vuelo a Honduras' }, {}, t),
    ).toEqual({ title: 'requestTitle{"ref":"#12 · vuelos"}', body: 'Ana: Vuelo a Honduras' })
    expect(notificationText({ type: 'assistant_request_urgent', title: '#13 · asesor', body: undefined }, {}, t).title).toBe(
      'requestUrgentTitle{"ref":"#13 · asesor"}',
    )
  })

  it('still translates assignments', () => {
    const out = notificationText({ type: 'conversation_assigned', title: 'x', body: 'y' }, { actor: 'Luis', contact: 'Ana' }, t)
    expect(out.title).toBe('assignedTitle')
  })
})
