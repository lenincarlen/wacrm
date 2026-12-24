import { describe, expect, it, vi } from 'vitest'
import { resolveInboundIdentity } from '../wa-identity'
import { wahaFromMediaId, wahaFromWamid } from './ids'
import {
  connectionFromSessionStatus,
  metaBodyForAck,
  metaBodyForMessage,
  metaMessageFrom,
  senderOf,
  statusFromAck,
} from './inbound'

const NOW = 1_800_000_000

function text(overrides: Record<string, unknown> = {}) {
  return {
    id: 'false_34600111222@c.us_3EB0A1',
    timestamp: NOW - 5,
    from: '34600111222@c.us',
    fromMe: false,
    body: 'Hola',
    hasMedia: false,
    _data: { Info: { PushName: 'Ana' }, Message: { conversation: 'Hola' } },
    ...overrides,
  }
}

describe('senderOf', () => {
  it('phone chats give the phone', async () => {
    expect(await senderOf(text(), vi.fn())).toEqual({ phone: '34600111222', lid: null })
  })
  it('@lid chats use the alt phone, then WAHA, and keep the lid', async () => {
    const withAlt = text({ from: '987@lid', _data: { Info: { SenderAlt: '34600111222@s.whatsapp.net' } } })
    expect(await senderOf(withAlt, vi.fn())).toEqual({ phone: '34600111222', lid: '987' })
    const resolve = vi.fn().mockResolvedValue('34611222333')
    expect(await senderOf(text({ from: '987@lid', _data: {} }), resolve)).toEqual({ phone: '34611222333', lid: '987' })
    expect(resolve).toHaveBeenCalledWith('987')
    expect(await senderOf(text({ from: '987@lid', _data: {} }), vi.fn().mockResolvedValue(null))).toEqual({ phone: null, lid: '987' })
  })
  it('groups and broadcasts are dropped', async () => {
    expect(await senderOf(text({ from: '1203@g.us' }), vi.fn())).toBeNull()
    expect(await senderOf(text({ from: 'status@broadcast' }), vi.fn())).toBeNull()
  })
})

describe('metaMessageFrom', () => {
  const phone = { phone: '34600111222', lid: null }

  it('text becomes a Meta text message with a reversible wamid', () => {
    const m = metaMessageFrom(text(), phone, NOW)
    expect(m).toMatchObject({ from: '34600111222', type: 'text', text: { body: 'Hola' }, timestamp: String(NOW - 5) })
    expect(wahaFromWamid(m?.id as string)).toBe('false_34600111222@c.us_3EB0A1')
  })

  it('drops own messages, control messages and old history', () => {
    expect(metaMessageFrom(text({ fromMe: true }), phone, NOW)).toBeNull()
    expect(metaMessageFrom(text({ _data: { Message: { reactionMessage: { text: '👍' } } } }), phone, NOW)).toBeNull()
    expect(metaMessageFrom(text({ timestamp: NOW - 2 * 86_400 }), phone, NOW)).toBeNull()
  })

  it('images carry a WAHA media id, mime and caption', () => {
    const m = metaMessageFrom(
      text({
        body: 'Mira',
        hasMedia: true,
        media: { url: 'http://localhost:3000/api/files/default/x.jpeg', mimetype: 'image/jpeg' },
        _data: { Message: { imageMessage: { caption: 'Mira', mimetype: 'image/jpeg' } } },
      }),
      phone,
      NOW,
    )
    expect(m).toMatchObject({ type: 'image', image: { mime_type: 'image/jpeg', caption: 'Mira' } })
    expect(wahaFromMediaId((m?.image as { id: string }).id)).toEqual({ path: '/api/files/default/x.jpeg', mime: 'image/jpeg' })
  })

  it('voice notes are audio with voice=true', () => {
    const m = metaMessageFrom(
      text({
        hasMedia: true,
        media: { url: 'http://w/api/files/default/v.oga', mimetype: 'audio/ogg; codecs=opus' },
        _data: { Message: { audioMessage: { PTT: true, mimetype: 'audio/ogg; codecs=opus' } } },
      }),
      phone,
      NOW,
    )
    expect(m).toMatchObject({ type: 'audio', audio: { voice: true } })
  })

  it('media WAHA did not download keeps its caption as text', () => {
    const m = metaMessageFrom(
      text({ body: 'Factura', hasMedia: true, media: null, _data: { Message: { documentMessage: { caption: 'Factura' } } } }),
      phone,
      NOW,
    )
    expect(m).toMatchObject({ type: 'text', text: { body: 'Factura' } })
  })
})

describe('metaBodyForMessage', () => {
  it('routes to the waha phone_number_id and keeps the identity the contact code reads', () => {
    const body = metaBodyForMessage('default', text({ from: '123456789012345@lid' }), { phone: null, lid: '123456789012345' }, NOW)
    const value = body?.entry[0].changes[0].value as { metadata: { phone_number_id: string }; contacts: unknown[]; messages: unknown[] }
    expect(value.metadata.phone_number_id).toBe('waha:default')
    const identity = resolveInboundIdentity(value.messages[0] as never, value.contacts[0] as never)
    expect(identity).toMatchObject({ phone: '', waUserId: 'LD.123456789012345', name: 'Ana' })
  })
})

describe('acks and session status', () => {
  it('maps ack levels', () => {
    expect([statusFromAck(-1), statusFromAck(0), statusFromAck(1), statusFromAck(2), statusFromAck(3), statusFromAck(4)]).toEqual([
      'failed', null, 'sent', 'delivered', 'read', 'read',
    ])
  })
  it('only our own messages produce statuses', () => {
    const body = metaBodyForAck('default', { id: 'true_34600111222@c.us_A', fromMe: true, ack: 3, to: '34600111222@c.us', timestamp: NOW })
    const status = (body?.entry[0].changes[0].value as { statuses: Array<Record<string, unknown>> }).statuses[0]
    expect(status).toMatchObject({ status: 'read', recipient_id: '34600111222' })
    expect(wahaFromWamid(status.id as string)).toBe('true_34600111222@c.us_A')
    expect(metaBodyForAck('default', { id: 'false_x@c.us_A', fromMe: false, ack: 3 })).toBeNull()
  })
  it('session status → connection', () => {
    expect(connectionFromSessionStatus('WORKING')).toBe('connected')
    expect(connectionFromSessionStatus('SCAN_QR_CODE')).toBe('disconnected')
    expect(connectionFromSessionStatus('STARTING')).toBeNull()
  })
})
