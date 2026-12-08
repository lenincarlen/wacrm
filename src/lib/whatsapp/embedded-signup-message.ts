// Parse the `message` events Meta's Embedded Signup popup posts to the
// opener window (type WA_EMBEDDED_SIGNUP). Kept pure for testing.

export type EmbeddedSignupMessage =
  | { kind: 'finish'; phoneNumberId: string; wabaId: string }
  | { kind: 'cancel'; step: string | null }
  | { kind: 'error'; message: string | null }

export function parseEmbeddedSignupMessage(raw: unknown): EmbeddedSignupMessage | null {
  let data: unknown = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (d.type !== 'WA_EMBEDDED_SIGNUP') return null
  const payload = (d.data && typeof d.data === 'object' ? d.data : {}) as Record<string, unknown>
  const event = typeof d.event === 'string' ? d.event : ''

  if (event.startsWith('FINISH')) {
    const phoneNumberId = payload.phone_number_id
    const wabaId = payload.waba_id
    if (typeof phoneNumberId === 'string' && typeof wabaId === 'string' && phoneNumberId && wabaId) {
      return { kind: 'finish', phoneNumberId, wabaId }
    }
    return null
  }
  if (event === 'CANCEL') {
    return {
      kind: 'cancel',
      step: typeof payload.current_step === 'string' ? payload.current_step : null,
    }
  }
  if (event === 'ERROR') {
    return {
      kind: 'error',
      message: typeof payload.error_message === 'string' ? payload.error_message : null,
    }
  }
  return null
}
