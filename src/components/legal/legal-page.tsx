import Link from 'next/link'
import type { ReactNode } from 'react'

export interface LegalSection {
  id: string
  title: string
  body: ReactNode[]
}

/** Plain, readable layout shared by /privacidad and /terminos. */
export function LegalPage({
  title,
  intro,
  updated,
  sections,
  links,
}: {
  title: string
  intro: string
  updated: string
  sections: LegalSection[]
  links: { href: string; label: string }[]
}) {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-foreground">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{updated}</p>
      <p className="mt-6 leading-7">{intro}</p>
      {sections.map((section) => (
        <section key={section.id} id={section.id} className="mt-8 scroll-mt-8">
          <h2 className="text-xl font-semibold">{section.title}</h2>
          {section.body.map((paragraph, i) => (
            <p key={i} className="mt-3 leading-7 text-muted-foreground">
              {paragraph}
            </p>
          ))}
        </section>
      ))}
      <nav className="mt-12 flex gap-6 border-t pt-6 text-sm">
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="underline underline-offset-4">
            {link.label}
          </Link>
        ))}
      </nav>
    </main>
  )
}
