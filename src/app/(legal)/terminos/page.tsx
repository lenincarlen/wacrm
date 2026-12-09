import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { getFormatter, getTranslations } from 'next-intl/server'

import { LegalPage } from '@/components/legal/legal-page'
import { legalCompanyName } from '@/lib/legal/company'
import { LEGAL_UPDATED, TERMS_SECTIONS, legalContactEmail, paragraphs } from '@/lib/legal/legal'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Legal.terms')
  return { title: t('title') }
}

export default async function TermsPage() {
  const t = await getTranslations('Legal')
  const format = await getFormatter()
  const company = await legalCompanyName(t('companyFallback'))
  const email = legalContactEmail(process.env.LEGAL_CONTACT_EMAIL)

  const sections = TERMS_SECTIONS.map((key) => {
    const body: ReactNode[] =
      key === 'privacy'
        ? [
            t.rich('terms.privacy.body', {
              link: (chunks) => (
                <Link href="/privacidad" className="underline underline-offset-4">
                  {chunks}
                </Link>
              ),
            }),
          ]
        : paragraphs(t(`terms.${key}.body`, { company }))
    if (email && key === 'contact') body.push(t('contactEmail', { email }))
    return { id: key, title: t(`terms.${key}.title`), body }
  })

  return (
    <LegalPage
      title={t('terms.title')}
      intro={t('terms.intro', { company })}
      updated={t('updated', {
        date: format.dateTime(new Date(`${LEGAL_UPDATED}T12:00:00Z`), { dateStyle: 'long' }),
      })}
      sections={sections}
      links={[{ href: '/privacidad', label: t('privacy.title') }]}
    />
  )
}
