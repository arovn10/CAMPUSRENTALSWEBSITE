import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret, errorResponse } from '@/lib/social/guard'
import { runPublishCycle } from '@/lib/social/publish'
import { refreshIfDue } from '@/lib/social/credentials'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

const REPLY_WITHIN_MS = 40_000

/**
 * POST /api/cron/social-publish
 *
 * Sends at most one human-approved post to Instagram, subject to the rolling
 * cap and the minimum gap. Refreshes the long-lived token first when it is due,
 * because a publish on an expired token fails in a way that reads like a
 * content error.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret`).
 */
export async function POST(request: NextRequest) {
  const unauthorized = await requireCronSecret(request)
  if (unauthorized) return unauthorized

  try {
    const token = await refreshIfDue()
    // A 10-slide carousel can take longer than the reverse proxy waits
    // (2026-11-28: the post went out but the caller saw HTTP 504). So answer
    // within REPLY_WITHIN_MS either way; a cycle still running keeps going in
    // this long-lived process and logs its outcome. The APPROVED→PUBLISHING
    // claim keeps a second call from double-posting meanwhile.
    const cycle = runPublishCycle().then((result) => {
      console.log(
        `[social-publish] attempted=${result.attempted} published=${result.published}` +
          (result.blocked ? ` blocked=${result.blocked}` : '') +
          (token.refreshed ? ' token=refreshed' : '')
      )
      return result
    })
    cycle.catch((e) => console.error('[social-publish] failed:', e))
    const timer = new Promise<'pending'>((r) => setTimeout(() => r('pending'), REPLY_WITHIN_MS))
    const outcome = await Promise.race([cycle, timer])
    if (outcome === 'pending') {
      return NextResponse.json({
        pending: true,
        note: 'Publish still running on the server; outcome goes to the app log and the post status.',
        tokenDaysToExpiry: token.daysToExpiry,
      })
    }
    return NextResponse.json({ ...outcome, tokenDaysToExpiry: token.daysToExpiry })
  } catch (error) {
    console.error('[social-publish] failed:', error)
    return errorResponse('Publish cycle failed', error)
  }
}
