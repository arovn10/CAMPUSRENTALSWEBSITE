import { NextRequest, NextResponse } from 'next/server'
import { requireCronSecret, errorResponse } from '@/lib/social/guard'
import { generateDrafts } from '@/lib/social/candidates'
import { generationEnabled } from '@/lib/social/config'
import { recordGeneration } from '@/lib/social/controls'
import { recordRun } from '@/lib/social/runlog'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * POST /api/cron/social-generate
 *
 * Refills the review queue from the content sources. Publishes nothing — the
 * output of this job is drafts awaiting a human.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret`).
 */
export async function POST(request: NextRequest) {
  const unauthorized = await requireCronSecret(request)
  if (unauthorized) return unauthorized

  if (!generationEnabled()) {
    return NextResponse.json({ skipped: 'SOCIAL_GENERATION_ENABLED is false' })
  }

  try {
    const result = await generateDrafts()
    await recordGeneration(result.queued, 'cron', 'cron')
    await recordRun('generate', true, `${result.queued} draft(s) queued.`)
    console.log(
      `[social-generate] considered=${result.considered} queued=${result.queued} ` +
        `duplicate=${result.skippedDuplicate} compliance=${result.skippedCompliance.length} capped=${result.capped}`
    )
    return NextResponse.json(result)
  } catch (error) {
    console.error('[social-generate] failed:', error)
    await recordRun('generate', false, `Run crashed: ${error instanceof Error ? error.message : 'unknown error'}`)
    return errorResponse('Draft generation failed', error)
  }
}
