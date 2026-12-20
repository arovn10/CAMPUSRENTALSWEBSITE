import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret, errorResponse } from '@/lib/social/guard'
import { runTrackingCycle } from '@/lib/social/insights'
import { recordRun } from '@/lib/social/runlog'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * POST /api/cron/social-insights
 *
 * Snapshots per-media engagement and the account's follower count. Read-only
 * against Instagram; safe to run on any cadence the Graph quota allows.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret`).
 */
export async function POST(request: NextRequest) {
  const unauthorized = await requireCronSecret(request)
  if (unauthorized) return unauthorized

  try {
    const result = await runTrackingCycle()
    console.log(
      `[social-insights] media=${result.mediaTracked} followers=${result.followers ?? '?'} errors=${result.errors}`
    )
    await recordRun(
      'insights',
      !result.skipped && result.accountRecorded,
      result.skipped
        ? `Skipped: ${result.skipped}.`
        : result.accountRecorded
          ? `Followers ${result.followers}; ${result.mediaTracked} post(s) read${result.errors ? `, ${result.errors} error(s)` : ''}.`
          : `Follower read failed: ${result.accountError ?? 'unknown error'}`,
    )
    return NextResponse.json(result)
  } catch (error) {
    console.error('[social-insights] failed:', error)
    await recordRun('insights', false, `Run crashed: ${error instanceof Error ? error.message : 'unknown error'}`)
    return errorResponse('Tracking cycle failed', error)
  }
}
