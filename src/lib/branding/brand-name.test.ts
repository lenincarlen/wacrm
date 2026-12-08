import { describe, expect, it } from 'vitest'

import { brandName } from './brand-name'

describe('brandName', () => {
  const owner = { full_name: 'Lenin Mejía', email: 'owner@example.com' }

  it('shows the company name once the account is renamed', () => {
    expect(brandName('  Paisa CRM ', owner, 'CRM')).toBe('Paisa CRM')
  })

  it("falls back while the account still carries the owner's name or email", () => {
    expect(brandName('Lenin Mejía', owner, 'CRM')).toBe('CRM')
    expect(brandName('owner@example.com', owner, 'CRM')).toBe('CRM')
  })

  it('falls back with no account name', () => {
    expect(brandName(null, owner, 'CRM')).toBe('CRM')
    expect(brandName('   ', null, 'CRM')).toBe('CRM')
  })
})
