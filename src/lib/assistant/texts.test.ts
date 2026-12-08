import { describe, expect, it } from 'vitest'

import { assistantText, DEFAULT_OPTOUT_REPLY, isOptOut, mediaWithoutText, normalizeKeyword } from './texts'

describe('isOptOut', () => {
  const keywords = ['BAJA', 'STOP']

  it('matches the whole message, whatever the case, accents or punctuation', () => {
    for (const msg of ['BAJA', 'baja', ' Baja. ', 'stop!!', '¡STOP!', 'baja 👋']) {
      expect(isOptOut(msg, keywords)).toBe(true)
    }
    expect(isOptOut('no más', ['NO MAS'])).toBe(true)
  })

  it('ignores the word inside a sentence', () => {
    expect(isOptOut('¿cómo doy de baja un envío?', keywords)).toBe(false)
    expect(isOptOut('', keywords)).toBe(false)
    expect(isOptOut('baja', ['', '  '])).toBe(false)
  })

  it('normalizes keywords', () => {
    expect(normalizeKeyword('  Dárme   de BAJA!! ')).toBe('DARME DE BAJA')
  })
})

describe('mediaWithoutText', () => {
  it('voice notes and files without text', () => {
    expect(mediaWithoutText('audio', '')).toBe('audio')
    expect(mediaWithoutText('image', '  ')).toBe('file')
    expect(mediaWithoutText('sticker', '')).toBe('file')
    expect(mediaWithoutText('document', 'factura_marzo.pdf')).toBe('file')
  })

  it('a caption or plain text is text', () => {
    expect(mediaWithoutText('image', 'mira esto')).toBeNull()
    expect(mediaWithoutText('document', 'el justificante del envío')).toBeNull()
    expect(mediaWithoutText('text', '')).toBeNull()
    expect(mediaWithoutText(undefined, '')).toBeNull()
  })
})

describe('assistantText', () => {
  it('uses the account text or the default', () => {
    expect(assistantText({ optout_reply: '  ' }, 'optout_reply')).toBe(DEFAULT_OPTOUT_REPLY)
    expect(assistantText({ optout_reply: 'Hecho.' }, 'optout_reply')).toBe('Hecho.')
  })
})
