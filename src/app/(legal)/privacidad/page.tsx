import type { Metadata } from 'next'
import { getFormatter, getTranslations } from 'next-intl/server'

import { LegalPage } from '@/components/legal/legal-page'
import { legalCompanyName } from '@/lib/legal/company'
import {
  DELETION_ANCHOR,
  LEGAL_UPDATED,
  PRIVACY_SECTIONS,
  legalContactEmail,
  paragraphs,
} from '@/lib/legal/legal'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Legal.privacy')
  return { title: t('title') }
}

export default async function PrivacyPage() {
  const t = await getTranslations('Legal')
  const format = await getFormatter()
  const company = await legalCompanyName(t('companyFallback'))
  const email = legalContactEmail(process.env.LEGAL_CONTACT_EMAIL)

  const sections = PRIVACY_SECTIONS.map((key) => {
    const body: string[] = paragraphs(t(`privacy.${key}.body`, { company }))
    if (email && (key === 'deletion' || key === 'contact')) {
      body.push(t('contactEmail', { email }))
    }
    return {
      id: key === 'deletion' ? DELETION_ANCHOR : key,
      title: t(`privacy.${key}.title`),
      body,
    }
  })

  return (
    <LegalPage
      title={t('privacy.title')}
      intro={t('privacy.intro', { company })}
      updated={t('updated', {
        date: format.dateTime(new Date(`${LEGAL_UPDATED}T12:00:00Z`), { dateStyle: 'long' }),
      })}
      sections={sections}
      links={[{ href: '/terminos', label: t('terms.title') }]}
    />
  )
}
