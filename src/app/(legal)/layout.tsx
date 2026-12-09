import type { ReactNode } from 'react'

// Public legal pages (privacy policy, terms). No auth, no app chrome:
// Meta's reviewers and any visitor must be able to read them.
export default function LegalLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-background">{children}</div>
}
