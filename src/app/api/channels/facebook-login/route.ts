import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import {
  listManagedPages,
  sealPageSelection,
  toPublicPages,
} from '@/lib/channels/facebook-pages'
import {
  exchangeLoginCode,
  extendUserToken,
  facebookLoginClientConfig,
  facebookLoginMissing,
  isPlausibleLoginCode,
} from '@/lib/meta/facebook-login'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// "Connect with Facebook" for Messenger / Instagram.
//
// GET  → whether this deploy is configured, plus the public ids the
//        browser needs to open Meta's login popup.
// POST → { code } from the popup: list the pages the customer granted
//        (no tokens) plus a sealed selection to send to /connect.

export async function GET() {
  try {
    await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const config = facebookLoginClientConfig('pages')
  return NextResponse.json(
    config ? { enabled: true, ...config } : { enabled: false, missing: facebookLoginMissing('pages') },
  )
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }

  const limit = checkRateLimit(`channel-connect:${ctx.userId}`, RATE_LIMITS.adminAction)
  if (!limit.success) return rateLimitResponse(limit)

  if (!facebookLoginClientConfig('pages')) {
    return NextResponse.json({ error: 'not_configured' }, { status: 400 })
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!isPlausibleLoginCode(body?.code)) {
    return NextResponse.json({ error: 'invalid_code' }, { status: 400 })
  }

  let pages
  try {
    const shortLived = await exchangeLoginCode(body.code)
    // A configuration with a system-user token returns one that never
    // expires and can't be exchanged; keep it as is when that fails.
    const userToken = await extendUserToken(shortLived).catch(() => shortLived)
    pages = await listManagedPages(userToken)
  } catch (err) {
    console.error(
      '[channels/facebook-login] Meta request failed:',
      err instanceof Error ? err.message : err,
    )
    return NextResponse.json({ error: 'code_exchange_failed' }, { status: 400 })
  }

  return NextResponse.json({
    pages: toPublicPages(pages),
    selection: pages.length > 0 ? sealPageSelection(ctx.accountId, pages) : null,
  })
}
