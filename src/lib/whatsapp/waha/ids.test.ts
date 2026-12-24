import { describe, expect, it } from 'vitest'
import { isBusinessScopedUserId } from '../wa-identity'
import {
  bsuidFromLid,
  chatFromSerialized,
  chatIdForRecipient,
  isIgnoredJid,
  isWahaPhoneNumberId,
  lidFromBsuid,
  lidFromJid,
  mediaIdFromWaha,
  phoneFromJid,
  sessionFromPhoneNumberId,
  wahaFromMediaId,
  wahaFromWamid,
  wahaPhoneNumberId,
  wamidFromWaha,
} from './ids'

describe('waha ids', () => {
  it('phone_number_id round-trips and never matches a Meta id', () => {
    expect(wahaPhoneNumberId()).toBe('waha:default')
    expect(isWahaPhoneNumberId('waha:default')).toBe(true)
    expect(isWahaPhoneNumberId('1463546206835013')).toBe(false)
    expect(isWahaPhoneNumberId('waha:')).toBe(false)
    expect(sessionFromPhoneNumberId('waha:default')).toBe('default')
    expect(sessionFromPhoneNumberId('123')).toBeNull()
  })

  it('wamid carries the serialized id and its chat', () => {
    const serialized = 'false_34600111222@c.us_3EB0A1B2'
    const wamid = wamidFromWaha(serialized)
    expect(wamid.startsWith('wamid.waha.')).toBe(true)
    expect(wahaFromWamid(wamid)).toBe(serialized)
    expect(chatFromSerialized(serialized)).toBe('34600111222@c.us')
    expect(wahaFromWamid('wamid.HBgLMzQ2')).toBeNull()
    expect(chatFromSerialized('3EB0')).toBeNull()
  })

  it('media ids only point under /api/files/', () => {
    const id = mediaIdFromWaha({ path: '/api/files/default/abc.jpeg', mime: 'image/jpeg' })
    expect(wahaFromMediaId(id)).toEqual({ path: '/api/files/default/abc.jpeg', mime: 'image/jpeg' })
    expect(wahaFromMediaId(mediaIdFromWaha({ path: '/api/sessions', mime: null }))).toBeNull()
    expect(wahaFromMediaId(mediaIdFromWaha({ path: '/api/files/../sessions', mime: null }))).toBeNull()
    expect(wahaFromMediaId('123456')).toBeNull()
  })

  it('reads phones and lids from jids', () => {
    expect(phoneFromJid('34600111222@c.us')).toBe('34600111222')
    expect(phoneFromJid('34600111222:5@s.whatsapp.net')).toBe('34600111222')
    expect(phoneFromJid('123@lid')).toBeNull()
    expect(lidFromJid('987654321:3@lid')).toBe('987654321')
    expect(isIgnoredJid('1203630@g.us')).toBe(true)
    expect(isIgnoredJid('status@broadcast')).toBe(true)
    expect(isIgnoredJid('34600111222@c.us')).toBe(false)
  })

  it('a lid pseudo-BSUID passes as a BSUID and maps back to a @lid chat', () => {
    const bsuid = bsuidFromLid('987654321')
    expect(isBusinessScopedUserId(bsuid)).toBe(true)
    expect(lidFromBsuid(bsuid)).toBe('987654321')
    expect(chatIdForRecipient(bsuid)).toBe('987654321@lid')
    expect(chatIdForRecipient('34600111222')).toBe('34600111222@c.us')
    expect(chatIdForRecipient('ES.123456789')).toBeNull()
  })
})
