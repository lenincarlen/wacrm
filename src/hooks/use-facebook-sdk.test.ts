import { describe, expect, it } from 'vitest'

import { isFacebookOrigin } from './use-facebook-sdk'

describe('isFacebookOrigin', () => {
  it('accepts facebook.com and its subdomains over https only', () => {
    expect(isFacebookOrigin('https://www.facebook.com')).toBe(true)
    expect(isFacebookOrigin('https://business.facebook.com')).toBe(true)
    expect(isFacebookOrigin('https://facebook.com')).toBe(true)
    expect(isFacebookOrigin('http://www.facebook.com')).toBe(false)
    expect(isFacebookOrigin('https://evilfacebook.com')).toBe(false)
    expect(isFacebookOrigin('https://facebook.com.evil.io')).toBe(false)
    expect(isFacebookOrigin('null')).toBe(false)
  })
})
