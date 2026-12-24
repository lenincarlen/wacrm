import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyWahaSignature } from './signature'

const sign = (body: string, key: string) => crypto.createHmac('sha512', key).update(body).digest('hex')

describe('verifyWahaSignature', () => {
  it('accepts the SHA-512 HMAC of the exact body', () => {
    expect(verifyWahaSignature('{"a":1}', sign('{"a":1}', 'k'), 'k')).toBe(true)
  })
  it('rejects a wrong key, a changed body or a missing header/secret', () => {
    expect(verifyWahaSignature('{"a":1}', sign('{"a":1}', 'x'), 'k')).toBe(false)
    expect(verifyWahaSignature('{"a":2}', sign('{"a":1}', 'k'), 'k')).toBe(false)
    expect(verifyWahaSignature('{"a":1}', null, 'k')).toBe(false)
    expect(verifyWahaSignature('{"a":1}', sign('{"a":1}', 'k'), null)).toBe(false)
  })
})
