import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret, errorResponse } from '@/lib/social/guard'
import { runPublishCycle } from '@/lib/social/publish'
import { refreshIfDue } from '@/lib/social/credentials'
import { recordRun } from '@/lib/social/runlog'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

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
    const result = await runPublishCycle()
    console.log(
      `[social-publish] attempted=${result.attempted} published=${result.published}` +
        (result.blocked ? ` blocked=${result.blocked}` : '') +
        (token.refreshed ? ' token=refreshed' : '')
    )
    const failed = result.outcomes.find((o) => !o.ok)
    const upkeep = [
      result.autoApproved?.approved ? `Auto-approved ${result.autoApproved.approved}.` : '',
      result.autoApproved?.held.length ? `${result.autoApproved.held.length} draft(s) held back from auto-approval (${result.autoApproved.held.map((h) => h.reason).join('; ')}).` : '',
      result.holidayWithdrawn ? `Withdrew ${result.holidayWithdrawn} holiday-slot post(s).` : '',
    ].filter(Boolean).join(' ')
    await recordRun(
      'publish',
      !failed,
      (upkeep ? `${upkeep} ` : '') +
      (result.published > 0
        ? `Published ${result.published} post.`
        : failed
          ? `Publish failed: ${failed.reason ?? 'unknown error'}`
          : result.blocked
            ? `Nothing sent: ${result.blocked}.`
            : 'Nothing due (no approved post for a current slot).'),
    )
    return NextResponse.json({ ...result, tokenDaysToExpiry: token.daysToExpiry })
  } catch (error) {
    console.error('[social-publish] failed:', error)
    await recordRun('publish', false, `Run crashed: ${error instanceof Error ? error.message : 'unknown error'}`)
    return errorResponse('Publish cycle failed', error)
  }
}
