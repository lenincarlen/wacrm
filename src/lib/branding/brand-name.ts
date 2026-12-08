/**
 * Name shown at the top of the sidebar: the company (account) name once
 * it has been set. A default solo account is named after its owner
 * (full name or email), so until it is renamed the generic product name
 * is used instead.
 */
export function brandName(
  accountName: string | null | undefined,
  owner: { full_name?: string | null; email?: string | null } | null | undefined,
  fallback: string,
): string {
  const name = accountName?.trim()
  if (!name) return fallback
  if (name === owner?.full_name?.trim() || name === owner?.email?.trim()) return fallback
  return name
}
