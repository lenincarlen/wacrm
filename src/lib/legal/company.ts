import { connection } from 'next/server'

import { brandName } from '@/lib/branding/brand-name'
import { supabaseAdmin } from '@/lib/channels/admin-client'

/**
 * Company named on the legal pages: the first account's name, read
 * with the service role because the pages are public. Each deployment
 * serves one business, so the oldest account is that business. Falls
 * back to a neutral phrase when the account was never renamed or the
 * database cannot be reached — the pages must still render for Meta.
 */
export async function legalCompanyName(fallback: string): Promise<string> {
  await connection()
  try {
    const db = supabaseAdmin()
    const { data: account } = await db
      .from('accounts')
      .select('name, owner_user_id')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    if (!account) return fallback
    const { data: owner } = await db
      .from('profiles')
      .select('full_name, email')
      .eq('user_id', account.owner_user_id)
      .maybeSingle()
    return brandName(account.name, owner, fallback)
  } catch {
    return fallback
  }
}
