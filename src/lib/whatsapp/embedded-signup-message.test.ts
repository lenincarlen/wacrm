import { describe, expect, it } from 'vitest'

import { parseEmbeddedSignupMessage } from './embedded-signup-message'

describe('parseEmbeddedSignupMessage', () => {
  it('reads the finished session (string or object payload)', () => {
    const msg = {
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH',
      data: { phone_number_id: '111', waba_id: '222' },
    }
    expect(parseEmbeddedSignupMessage(JSON.stringify(msg))).toEqual({
      kind: 'finish',
      phoneNumberId: '111',
      wabaId: '222',
    })
    expect(parseEmbeddedSignupMessage({ ...msg, event: 'FINISH_ONLY_WABA' })).toMatchObject({
      kind: 'finish',
    })
  })

  it('reads cancel and error events', () => {
    expect(
      parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } }),
    ).toEqual({ kind: 'cancel', step: 'PHONE_NUMBER_SETUP' })
    expect(
      parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'boom' } }),
    ).toEqual({ kind: 'error', message: 'boom' })
  })

  it('ignores everything else', () => {
    expect(parseEmbeddedSignupMessage('not json')).toBeNull()
    expect(parseEmbeddedSignupMessage({ type: 'OTHER' })).toBeNull()
    expect(parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: {} })).toBeNull()
    expect(parseEmbeddedSignupMessage(null)).toBeNull()
  })
})
