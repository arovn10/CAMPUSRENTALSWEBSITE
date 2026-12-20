import { NextRequest, NextResponse } from 'next/server'
import { requireSocialReviewer, errorResponse } from '@/lib/social/guard'
import { pipelineStats } from '@/lib/social/insights'
import {
  publishingEnabled,
  publishingEnvOverride,
  instagramConfigured,
  maxMediaPerWindow,
  windowHours,
  minPublishGapMinutes,
} from '@/lib/social/config'
import { cadenceAllowance } from '@/lib/social/publish'
import { loadRuns, isTokenInvalid } from '@/lib/social/runlog'
import { prisma } from '@/lib/prisma'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET /api/social/stats — queue counts, follower series and cadence state. */
export async function GET(request: NextRequest) {
  const gate = await requireSocialReviewer(request)
  if ('response' in gate) return gate.response

  try {
    const [stats, cadence, runs, lastFailure, lastPublished] = await Promise.all([
      pipelineStats(),
      cadenceAllowance(),
      loadRuns(),
      prisma.socialPost.findFirst({
        where: { status: 'FAILED', failureReason: { not: null } },
        orderBy: { updatedAt: 'desc' },
        select: { failureReason: true, updatedAt: true },
      }),
      prisma.socialPost.findFirst({ where: { status: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, select: { publishedAt: true } }),
    ])
    // "Token does not expire" is about the token's age, not whether Meta still
    // honours it. A password change invalidates it (OAuth 190/460) — that shows
    // up only as a failure, so surface the newest one that says so, unless
    // something has published successfully since.
    const failureAt = lastFailure?.updatedAt ?? null
    const publishedSince = Boolean(failureAt && lastPublished?.publishedAt && lastPublished.publishedAt > failureAt)
    const insightsSays = runs.insights && !runs.insights.ok && isTokenInvalid(runs.insights.summary) ? runs.insights : null
    const connectionProblem =
      (lastFailure && isTokenInvalid(lastFailure.failureReason) && !publishedSince
        ? { at: failureAt!.toISOString(), detail: lastFailure.failureReason }
        : null) ?? (insightsSays ? { at: insightsSays.at, detail: insightsSays.summary } : null)
    return NextResponse.json({
      ...stats,
      runs,
      connectionProblem,
      publishingEnabled: await publishingEnabled(),
      publishingEnvOverride: publishingEnvOverride(),
      instagramConfigured: await instagramConfigured(),
      maxMediaPerWindow: maxMediaPerWindow(),
      windowHours: windowHours(),
      minPublishGapMinutes: minPublishGapMinutes(),
      cadence,
    })
  } catch (error) {
    console.error('[social] stats failed:', error)
    return errorResponse('Could not load stats', error)
  }
}
