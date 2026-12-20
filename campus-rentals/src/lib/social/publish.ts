/**
 * Publishing: approved drafts → Instagram.
 *
 * The one path in this pipeline that makes something public, so it is the one
 * with the most gates. In order, a post publishes only if:
 *   1. SOCIAL_PUBLISHING_ENABLED is exactly "true";
 *   2. a human set its status to APPROVED;
 *   3. it has media (an editorial draft with no image never goes out);
 *   4. its caption still passes compliance — re-checked at publish time, because
 *      a reviewer may have edited the copy after it was generated;
 *   5. the rolling-24h cap and the minimum gap both allow it.
 *
 * Double-send protection: a run claims a post by moving it APPROVED →
 * PUBLISHING in a conditional update. Two concurrent runs cannot both claim the
 * same row, because the second update matches zero rows.
 */
import { prisma } from '@/lib/prisma'
import type { SocialPost } from '@prisma/client'
import { validateCaption, renderCaption } from './compliance'
import { SLOT_STALE_HOURS, isHolidaySlot } from './campaign'
import { runAutoApprove, type AutoApproveResult } from './autoApprove'
import { publishableImageUrl } from './media'

/**
 * How far ahead of its slot time a post counts as due. The publish job now runs
 * hourly through the day, so a post goes out at its slot (within the hour)
 * instead of at one fixed morning run; this only absorbs a run that starts a
 * few minutes early. (Was 12h when the job ran once, Mon/Wed/Fri 14:30 UTC.)
 */
const DUE_EARLY_HOURS = 0.25
import {
  createMediaContainer,
  createCarouselContainer,
  publishContainer,
  waitForContainer,
  mediaPermalink,
  publishingLimit,
  InstagramError,
} from './instagram'
import {
  maxMediaPerWindow,
  windowHours,
  minPublishGapMinutes,
  publishingEnabled,
  instagramConfigured,
} from './config'

export interface PublishOutcome {
  postId: string
  ok: boolean
  igMediaId?: string
  reason?: string
}

export interface PublishRunResult {
  attempted: number
  published: number
  autoApproved?: AutoApproveResult
  /** Queued posts withdrawn because their slot falls on a holiday. */
  holidayWithdrawn?: number
  blocked?: string
  outcomes: PublishOutcome[]
}

/**
 * The equal-housing line is OFF by default (Alec, 2026-11-20): it is only
 * mandatory in HUD-assisted / FHA-insured programs (24 CFR 200 subpart M) and
 * Campus Rentals uses no such financing. Fair-housing compliance of the copy
 * itself (42 U.S.C. 3604(c)) is still enforced by validateCaption. Set
 * SOCIAL_EQUAL_HOUSING_NOTICE=true to add it back to listing captions — e.g.
 * if a property ever takes HUD/FHA money.
 */
function needsEqualHousingNotice(post: Pick<SocialPost, 'kind'>): boolean {
  const on = (process.env.SOCIAL_EQUAL_HOUSING_NOTICE ?? '').trim().toLowerCase() === 'true'
  return on && (post.kind === 'LISTING' || post.kind === 'PHOTO_FEATURE')
}

/**
 * Cadence: how many more media may go out right now.
 *
 * Enforced against a ROLLING window (default 168h = one post a week) rather
 * than a calendar period, so the cap cannot be reset by crossing midnight or a
 * week boundary — including by a manual workflow run.
 */
export async function cadenceAllowance(now = new Date()): Promise<{
  allowed: number
  reason?: string
}> {
  const hours = windowHours()
  const since = new Date(now.getTime() - hours * 3_600_000)
  const recent = await prisma.socialPost.findMany({
    where: { status: 'PUBLISHED', publishedAt: { gte: since } },
    select: { publishedAt: true },
    orderBy: { publishedAt: 'desc' },
  })

  if (recent.length >= maxMediaPerWindow()) {
    const last = recent[0]?.publishedAt
    const freesAt = last ? new Date(last.getTime() + hours * 3_600_000) : null
    const hoursLeft = freesAt ? Math.ceil((freesAt.getTime() - now.getTime()) / 3_600_000) : hours
    return {
      allowed: 0,
      reason:
        `cap reached (${recent.length}/${maxMediaPerWindow()} in the last ${hours}h)` +
        (freesAt ? `; next slot in ~${hoursLeft}h` : ''),
    }
  }

  const last = recent[0]?.publishedAt
  if (last) {
    const minutesSince = (now.getTime() - last.getTime()) / 60_000
    if (minutesSince < minPublishGapMinutes()) {
      const wait = Math.ceil(minPublishGapMinutes() - minutesSince)
      return { allowed: 0, reason: `minimum gap not met (${wait} min remaining)` }
    }
  }

  return { allowed: maxMediaPerWindow() - recent.length }
}

const MAX_TRANSIENT_ATTEMPTS = 3

/** Instagram's "still processing" family: code 9007 / subcode 2207027, or our own timeouts. */
function isTransient(reason: string): boolean {
  return /2207027|"code":9007|not ready|is_transient":true/i.test(reason)
}

/** Publish, waiting out "media not ready" a few times before giving up. */
async function publishWhenReady(containerId: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await publishContainer(containerId)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (attempt >= 6 || !isTransient(msg)) throw e
      await new Promise((r) => setTimeout(r, 10_000))
    }
  }
}

/** Push one already-claimed post to Instagram. */
async function publishOne(post: SocialPost): Promise<PublishOutcome> {
  const caption = renderCaption(post.caption, post.hashtags, needsEqualHousingNotice(post))

  try {
    let containerId: string

    if (post.format === 'REEL') {
      containerId = await createMediaContainer({
        videoUrl: post.mediaUrls[0],
        caption,
        altText: post.altText ?? undefined,
      })
      const ready = await waitForContainer(containerId)
      if (!ready) throw new InstagramError('Reel container did not finish processing', 504)
    } else if (post.format === 'CAROUSEL') {
      const children: string[] = []
      for (const url of post.mediaUrls.slice(0, 10)) {
        children.push(await createMediaContainer({ imageUrl: publishableImageUrl(url), isCarouselItem: true }))
      }
      // Each child must finish processing before the parent can reference it,
      // and the parent before publish (2026-11-25 failed with "media not ready").
      for (const id of children) {
        if (!(await waitForContainer(id, { timeoutMs: 90_000, intervalMs: 3_000 }))) {
          throw new InstagramError(`Carousel item ${id} did not finish processing (not ready)`, 504)
        }
      }
      containerId = await createCarouselContainer(children, caption)
      if (!(await waitForContainer(containerId, { timeoutMs: 90_000, intervalMs: 3_000 }))) {
        throw new InstagramError('Carousel container did not finish processing (not ready)', 504)
      }
    } else {
      containerId = await createMediaContainer({
        imageUrl: publishableImageUrl(post.mediaUrls[0]),
        caption,
        altText: post.altText ?? undefined,
      })
      if (!(await waitForContainer(containerId, { timeoutMs: 90_000, intervalMs: 3_000 }))) {
        throw new InstagramError('Image container did not finish processing (not ready)', 504)
      }
    }

    const mediaId = await publishWhenReady(containerId)
    const permalink = await mediaPermalink(mediaId)

    await prisma.socialPost.update({
      where: { id: post.id },
      data: {
        status: 'PUBLISHED',
        igMediaId: mediaId,
        igPermalink: permalink,
        publishedAt: new Date(),
        failureReason: null,
      },
    })
    return { postId: post.id, ok: true, igMediaId: mediaId }
  } catch (e) {
    const reason = e instanceof Error ? e.message.slice(0, 400) : 'unknown error'
    // A failure that is only Instagram still processing is not the content's
    // fault: put it back to APPROVED so the next run retries (up to
    // MAX_TRANSIENT_ATTEMPTS). Anything else goes to FAILED for a human,
    // because the failure may be the content.
    const retry = isTransient(reason) && post.attemptCount + 1 < MAX_TRANSIENT_ATTEMPTS
    await prisma.socialPost.update({
      where: { id: post.id },
      data: {
        status: retry ? 'APPROVED' : 'FAILED',
        failureReason: reason,
        attemptCount: { increment: 1 },
      },
    })
    console.error(`[social] publish failed for ${post.id}: ${reason}`)
    return { postId: post.id, ok: false, reason }
  }
}

/**
 * Publish the next due approved post, if cadence allows.
 *
 * Due means: no slot (legacy/undated drafts), or a campaign slot that has
 * opened and is not more than SLOT_STALE_HOURS old. Slotted posts go first, in
 * slot order, so Monday's unit is never sent on Wednesday ahead of its turn;
 * undated posts follow, oldest approval first.
 * Returns a summary; never throws on a single post's failure.
 */
export async function runPublishCycle(): Promise<PublishRunResult> {
  const result: PublishRunResult = { attempted: 0, published: 0, outcomes: [] }

  // Queue upkeep runs even when publishing is off or the token is broken, so
  // the queue is right the moment it is fixed.
  result.holidayWithdrawn = await withdrawHolidayPosts()
  try {
    result.autoApproved = await runAutoApprove()
  } catch (e) {
    console.error('[social] auto-approve failed:', e)
  }

  if (!(await publishingEnabled())) {
    result.blocked = 'Publishing is switched off (toggle at /admin/social, or SOCIAL_PUBLISHING_ENABLED)'
    return result
  }
  if (!(await instagramConfigured())) {
    result.blocked = 'Instagram credentials are not configured'
    return result
  }

  const cadence = await cadenceAllowance()
  if (cadence.allowed === 0) {
    result.blocked = cadence.reason
    return result
  }

  // Meta's own rolling quota. Checked before claiming anything, so a quota
  // exhaustion does not strand a post in PUBLISHING.
  try {
    const limit = await publishingLimit()
    if (limit.used >= limit.cap) {
      result.blocked = `Instagram publishing quota exhausted (${limit.used}/${limit.cap})`
      return result
    }
  } catch (e) {
    console.warn('[social] could not read publishing limit, continuing:', e)
  }

  const now = new Date()
  const staleCutoff = new Date(now.getTime() - SLOT_STALE_HOURS * 3_600_000)
  const dueBy = new Date(now.getTime() + DUE_EARLY_HOURS * 3_600_000)
  // An approved post whose slot passed more than SLOT_STALE_HOURS ago will
  // never be picked up. Say so instead of leaving it sitting in Approved
  // looking like it is still coming (friction log, Dec 9 2026).
  const missed = await prisma.socialPost.updateMany({
    where: { status: 'APPROVED', scheduledFor: { lt: staleCutoff } },
    data: {
      status: 'FAILED',
      failureReason: `Missed its slot: not sent within ${SLOT_STALE_HOURS}h of the slot time. Set a new slot and approve it again.`,
    },
  })
  if (missed.count > 0) console.warn(`[social] ${missed.count} approved post(s) missed their slot`)

  const ready = await prisma.socialPost.findMany({
    where: {
      status: 'APPROVED',
      mediaUrls: { isEmpty: false },
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: dueBy, gte: staleCutoff } }],
    },
    orderBy: [{ scheduledFor: { sort: 'asc', nulls: 'last' } }, { reviewedAt: 'asc' }],
    take: cadence.allowed,
  })

  for (const post of ready) {
    // Re-validate: the reviewer may have edited the caption after generation.
    const check = validateCaption(post.caption, post.hashtags)
    if (!check.ok) {
      await prisma.socialPost.update({
        where: { id: post.id },
        data: {
          status: 'FAILED',
          failureReason: `Compliance: ${check.violations.map((v) => v.message).join(' ')}`.slice(0, 400),
        },
      })
      result.outcomes.push({ postId: post.id, ok: false, reason: 'compliance' })
      continue
    }

    // Claim it. A conditional update is the lock: a concurrent run matches zero rows.
    const claimed = await prisma.socialPost.updateMany({
      where: { id: post.id, status: 'APPROVED' },
      data: { status: 'PUBLISHING' },
    })
    if (claimed.count === 0) continue

    result.attempted += 1
    const outcome = await publishOne({ ...post, status: 'PUBLISHING' })
    result.outcomes.push(outcome)
    if (outcome.ok) result.published += 1

    // One publish per cycle keeps spacing honest even if the cron runs late.
    break
  }

  return result
}

/** Withdraw queued posts slotted on a holiday (see isHolidaySlot). */
async function withdrawHolidayPosts(now = new Date()): Promise<number> {
  const open = await prisma.socialPost.findMany({
    where: { status: { in: ['DRAFT', 'APPROVED'] }, scheduledFor: { gt: now } },
    select: { id: true, scheduledFor: true },
  })
  let n = 0
  for (const p of open) {
    if (!p.scheduledFor || !isHolidaySlot(p.scheduledFor)) continue
    const res = await prisma.socialPost.updateMany({
      where: { id: p.id, status: { in: ['DRAFT', 'APPROVED'] } },
      data: { status: 'REJECTED', rejectionReason: 'Withdrawn automatically: holiday slot (no posts Dec 24–25 or Dec 31–Jan 1).' },
    })
    n += res.count
  }
  return n
}
