// Public privacy policy and terms pages (/privacidad, /terminos).
// Meta asks for both URLs before an app can go live, and the privacy
// page doubles as the "data deletion instructions" URL (#eliminar-datos).
// The wording lives in the message catalogues; the company name comes
// from the account (Settings → Overview) and the optional contact email
// from LEGAL_CONTACT_EMAIL, so nothing business-specific is in code.

/** Date shown as "last updated"; bump it whenever the texts change. */
export const LEGAL_UPDATED = '2026-12-09'

export const PRIVACY_SECTIONS = [
  'controller',
  'data',
  'purposes',
  'meta',
  'sharing',
  'retention',
  'promotions',
  'deletion',
  'rights',
  'security',
  'contact',
] as const

export const TERMS_SECTIONS = [
  'service',
  'assistant',
  'requests',
  'acceptableUse',
  'availability',
  'liability',
  'privacy',
  'changes',
  'contact',
] as const

/** Anchor Meta's "data deletion instructions URL" points at. */
export const DELETION_ANCHOR = 'eliminar-datos'

const EMAIL = /^[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]+$/

/** The contact email to publish, or null when unset or malformed. */
export function legalContactEmail(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || value.length > 254 || !EMAIL.test(value)) return null
  return value
}

/** Catalogue paragraphs are separated by a blank line. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}
