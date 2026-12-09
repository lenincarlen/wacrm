import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTranslator } from 'next-intl'
import { describe, expect, it } from 'vitest'

import {
  PRIVACY_SECTIONS,
  TERMS_SECTIONS,
  legalContactEmail,
  paragraphs,
} from './legal'

describe('legalContactEmail', () => {
  it('accepts a plain address and trims it', () => {
    expect(legalContactEmail('  info@example.com ')).toBe('info@example.com')
  })

  it('rejects empty, missing or malformed values', () => {
    expect(legalContactEmail(undefined)).toBeNull()
    expect(legalContactEmail('')).toBeNull()
    expect(legalContactEmail('not-an-email')).toBeNull()
    expect(legalContactEmail('a@b')).toBeNull()
    expect(legalContactEmail('<x@y.com>')).toBeNull()
    expect(legalContactEmail(`${'a'.repeat(250)}@b.com`)).toBeNull()
  })
})

describe('paragraphs', () => {
  it('splits on blank lines and drops empty pieces', () => {
    expect(paragraphs('One.\n\nTwo.\n \nThree.\n\n')).toEqual(['One.', 'Two.', 'Three.'])
  })
})

describe.each(['es', 'en', 'pt', 'ko'])('Legal catalogue (%s)', (locale) => {
  const messages = JSON.parse(
    readFileSync(join(process.cwd(), 'messages', `${locale}.json`), 'utf8'),
  )
  const t = createTranslator({
    locale,
    messages,
    namespace: 'Legal' as never,
    onError: (error) => {
      throw error
    },
  }) as unknown as {
    (key: string, values?: Record<string, string>): string
    rich: (key: string, values: Record<string, unknown>) => unknown
  }

  it('has a title and body for every privacy section', () => {
    for (const key of PRIVACY_SECTIONS) {
      expect(t(`privacy.${key}.title`)).not.toBe('')
      expect(paragraphs(t(`privacy.${key}.body`, { company: 'ACME' })).length).toBeGreaterThan(0)
    }
  })

  it('has a title and body for every terms section', () => {
    for (const key of TERMS_SECTIONS) {
      expect(t(`terms.${key}.title`)).not.toBe('')
      if (key === 'privacy') {
        expect(t.rich('terms.privacy.body', { link: (c: unknown) => c })).toBeTruthy()
      } else {
        expect(t(`terms.${key}.body`, { company: 'ACME' })).not.toBe('')
      }
    }
  })

  it('names the company in the intros', () => {
    expect(t('privacy.intro', { company: 'ACME' })).toContain('ACME')
    expect(t('terms.intro', { company: 'ACME' })).toContain('ACME')
  })
})
