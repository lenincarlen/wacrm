import { describe, expect, it } from 'vitest'
import {
  parseMetaWebhook,
  toInboundContent,
  type MetaMessageEvent,
} from './meta-webhook'

// Payload shapes follow Meta's Messenger Platform / Instagram Messaging
// webhook reference.
function pageBody(messaging: unknown[], object = 'page', entryId = 'PAGE_1') {
  return { object, entry: [{ id: entryId, time: 1765000000000, messaging }] }
}

const sender = { id: 'PSID_1' }
const recipient = { id: 'PAGE_1' }

function onlyMessage(body: unknown): MetaMessageEvent {
  const events = parseMetaWebhook(body)
  expect(events).toHaveLength(1)
  expect(events[0].kind).toBe('message')
  return events[0] as MetaMessageEvent
}

describe('parseMetaWebhook', () => {
  it('parses a Messenger text message', () => {
    const ev = onlyMessage(
      pageBody([
        { sender, recipient, timestamp: 1765000000123, message: { mid: 'm_1', text: 'Hola' } },
      ]),
    )
    expect(ev).toMatchObject({
      channel: 'messenger',
      recipientId: 'PAGE_1',
      senderId: 'PSID_1',
      mid: 'm_1',
      timestampMs: 1765000000123,
      text: 'Hola',
      attachments: [],
      quickReplyPayload: null,
      postback: null,
      unsupported: false,
    })
  })

  it('parses an Instagram message and routes by the Instagram account ID', () => {
    const ev = onlyMessage(
      pageBody(
        [
          {
            sender: { id: 'IGSID_9' },
            recipient: { id: 'IG_ACC_1' },
            timestamp: 1765000000000,
            message: { mid: 'aWdf', text: 'hi' },
          },
        ],
        'instagram',
        'IG_ACC_1',
      ),
    )
    expect(ev.channel).toBe('instagram')
    expect(ev.recipientId).toBe('IG_ACC_1')
    expect(ev.senderId).toBe('IGSID_9')
  })

  it('falls back to entry.id when recipient is missing', () => {
    const ev = onlyMessage(
      pageBody([{ sender, timestamp: 1, message: { mid: 'm_2', text: 'x' } }]),
    )
    expect(ev.recipientId).toBe('PAGE_1')
  })

  it('reads quick replies, reply context and attachments', () => {
    const ev = onlyMessage(
      pageBody([
        {
          sender,
          recipient,
          timestamp: 1,
          message: {
            mid: 'm_3',
            text: 'Envíos',
            quick_reply: { payload: 'MENU_ENVIOS' },
            reply_to: { mid: 'm_0' },
            attachments: [
              { type: 'image', payload: { url: 'https://cdn.example/1.jpg' } },
              { type: 'story_mention', payload: { url: 'https://cdn.example/s' } },
            ],
          },
        },
      ]),
    )
    expect(ev.quickReplyPayload).toBe('MENU_ENVIOS')
    expect(ev.replyToMid).toBe('m_0')
    expect(ev.attachments).toEqual([
      { type: 'image', rawType: 'image', url: 'https://cdn.example/1.jpg' },
      { type: 'other', rawType: 'story_mention', url: 'https://cdn.example/s' },
    ])
  })

  it('turns a postback into a message, synthesising a stable mid when absent', () => {
    const item = {
      sender,
      recipient,
      timestamp: 1765000000999,
      postback: { title: 'Ver tasas', payload: 'TASAS' },
    }
    const a = onlyMessage(pageBody([item]))
    const b = onlyMessage(pageBody([item]))
    expect(a.postback).toEqual({ payload: 'TASAS', title: 'Ver tasas' })
    expect(a.text).toBe('Ver tasas')
    expect(a.mid).toBe('postback:PSID_1:1765000000999')
    expect(b.mid).toBe(a.mid)
  })

  it('keeps the postback mid when Meta sends one', () => {
    const ev = onlyMessage(
      pageBody([{ sender, recipient, timestamp: 1, postback: { mid: 'm_pb', payload: 'P' } }]),
    )
    expect(ev.mid).toBe('m_pb')
    expect(ev.postback).toEqual({ payload: 'P', title: 'P' })
  })

  it('drops echoes, deleted messages and unknown events', () => {
    const events = parseMetaWebhook(
      pageBody([
        { sender: recipient, recipient: sender, timestamp: 1, message: { mid: 'e', is_echo: true, text: 'we sent this' } },
        { sender, recipient, timestamp: 1, message: { mid: 'd', is_deleted: true } },
        { sender, recipient, timestamp: 1, optin: { ref: 'x' } },
        { sender, recipient, timestamp: 1, reaction: { mid: 'm_1', action: 'react' } },
        { recipient, timestamp: 1, message: { mid: 'no-sender', text: 'x' } },
      ]),
    )
    expect(events).toEqual([])
  })

  it('parses Messenger read and delivery receipts', () => {
    const events = parseMetaWebhook(
      pageBody([
        { sender, recipient, timestamp: 5, read: { watermark: 1765000000500 } },
        { sender, recipient, timestamp: 6, delivery: { mids: ['m_a', 'm_b'], watermark: 1765000000600 } },
      ]),
    )
    expect(events).toEqual([
      { kind: 'read', channel: 'messenger', recipientId: 'PAGE_1', senderId: 'PSID_1', watermarkMs: 1765000000500, mid: null },
      { kind: 'delivery', channel: 'messenger', recipientId: 'PAGE_1', senderId: 'PSID_1', mids: ['m_a', 'm_b'], watermarkMs: 1765000000600 },
    ])
  })

  it('parses an Instagram read receipt by mid', () => {
    const [ev] = parseMetaWebhook(
      pageBody([{ sender: { id: 'IGSID' }, recipient: { id: 'IG_1' }, timestamp: 1, read: { mid: 'aWdf' } }], 'instagram', 'IG_1'),
    )
    expect(ev).toMatchObject({ kind: 'read', channel: 'instagram', mid: 'aWdf', watermarkMs: null })
  })

  it('ignores other objects and malformed bodies', () => {
    expect(parseMetaWebhook({ object: 'whatsapp_business_account', entry: [] })).toEqual([])
    expect(parseMetaWebhook(null)).toEqual([])
    expect(parseMetaWebhook('x')).toEqual([])
    expect(parseMetaWebhook({ object: 'page', entry: 'nope' })).toEqual([])
    expect(parseMetaWebhook({ object: 'page', entry: [{ id: 'P', changes: [] }] })).toEqual([])
  })
})

describe('toInboundContent', () => {
  const base: MetaMessageEvent = {
    kind: 'message',
    channel: 'messenger',
    recipientId: 'PAGE_1',
    senderId: 'PSID_1',
    mid: 'm',
    timestampMs: 1,
    text: null,
    attachments: [],
    quickReplyPayload: null,
    postback: null,
    replyToMid: null,
    unsupported: false,
  }

  it('maps plain text', () => {
    expect(toInboundContent({ ...base, text: 'Hola' })).toMatchObject({
      contentType: 'text',
      contentText: 'Hola',
      previewText: 'Hola',
      interactiveReplyId: null,
    })
  })

  it('maps postbacks and quick replies to interactive replies', () => {
    expect(
      toInboundContent({ ...base, text: 'Ver tasas', postback: { payload: 'TASAS', title: 'Ver tasas' } }),
    ).toMatchObject({ contentType: 'interactive', contentText: 'Ver tasas', interactiveReplyId: 'TASAS' })
    expect(
      toInboundContent({ ...base, text: 'Envíos', quickReplyPayload: 'MENU_ENVIOS' }),
    ).toMatchObject({ contentType: 'interactive', contentText: 'Envíos', interactiveReplyId: 'MENU_ENVIOS' })
  })

  it('maps media attachments, with the text as caption', () => {
    expect(
      toInboundContent({
        ...base,
        text: 'mi recibo',
        attachments: [{ type: 'file', rawType: 'file', url: 'https://cdn/x.pdf' }],
      }),
    ).toMatchObject({ contentType: 'document', mediaUrl: 'https://cdn/x.pdf', contentText: 'mi recibo', previewText: 'mi recibo' })
    expect(
      toInboundContent({ ...base, attachments: [{ type: 'audio', rawType: 'audio', url: 'https://cdn/a.mp4' }] }),
    ).toMatchObject({ contentType: 'audio', contentText: null, previewText: '[audio]' })
  })

  it('stores unknown attachment types as a text placeholder', () => {
    expect(
      toInboundContent({ ...base, attachments: [{ type: 'other', rawType: 'story_mention', url: 'https://cdn/s' }] }),
    ).toMatchObject({ contentType: 'text', contentText: '[story_mention]', mediaUrl: null })
  })

  it('flags Instagram content the API cannot deliver', () => {
    expect(toInboundContent({ ...base, unsupported: true })).toMatchObject({
      contentType: 'text',
      previewText: '[unsupported]',
      errorTitle: 'Message type not supported by the Instagram API',
    })
  })
})
