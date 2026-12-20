/**
 * Auto-approval (Alec, 2026-12-20): a draft that nobody has rejected approves
 * itself AUTO_APPROVE_LEAD_HOURS before its slot, provided it passes the same
 * compliance check a human approval does and has media. Before this, the queue
 * sat at 0 approved for 9+ days at a time and nothing published.
 *
 * Still a veto window, not a send button: reviewers have until 24h before the
 * slot to reject or edit, and the publisher re-checks compliance at send time.
 * Holiday slots are never approved (they are withdrawn instead).
 * Switch: social_settings `auto_approve` = 'off' disables; unset/'on' = enabled.
 */
import { prisma } from '@/lib/prisma'
import { getSetting } from './settings'
import { validateCaption } from './compliance'
import { isHolidaySlot } from './campaign'

export const AUTO_APPROVE_SETTING = 'auto_approve'
export const AUTO_APPROVE_LEAD_HOURS = 24

export async function autoApproveEnabled(): Promise<boolean> {
  return (await getSetting(AUTO_APPROVE_SETTING)) !== 'off'
}

/** When a draft with this slot approves itself. */
export function autoApproveAt(slot: Date): Date {
  return new Date(slot.getTime() - AUTO_APPROVE_LEAD_HOURS * 3_600_000)
}

export interface AutoApproveResult {
  approved: number
  /** Drafts inside the window that could not be approved, with why. */
  held: Array<{ id: string; reason: string }>
}

export async function runAutoApprove(now = new Date()): Promise<AutoApproveResult> {
  const result: AutoApproveResult = { approved: 0, held: [] }
  if (!(await autoApproveEnabled())) return result

  const due = await prisma.socialPost.findMany({
    where: {
      status: 'DRAFT',
      scheduledFor: { gt: now, lte: new Date(now.getTime() + AUTO_APPROVE_LEAD_HOURS * 3_600_000) },
    },
    select: { id: true, caption: true, hashtags: true, mediaUrls: true, scheduledFor: true },
  })

  for (const post of due) {
    if (post.scheduledFor && isHolidaySlot(post.scheduledFor)) continue
    if (post.mediaUrls.length === 0) {
      result.held.push({ id: post.id, reason: 'no media' })
      continue
    }
    const check = validateCaption(post.caption, post.hashtags)
    if (!check.ok) {
      result.held.push({ id: post.id, reason: `compliance: ${check.violations.map((v) => v.code).join(', ')}` })
      continue
    }
    // Conditional on still being a DRAFT, so a reviewer's reject in the same
    // moment wins. reviewedBy stays null: that is how the screen tells an
    // automatic approval from a person's.
    const res = await prisma.socialPost.updateMany({
      where: { id: post.id, status: 'DRAFT' },
      data: { status: 'APPROVED', reviewedAt: now, reviewedBy: null, rejectionReason: null },
    })
    result.approved += res.count
  }
  return result
}
