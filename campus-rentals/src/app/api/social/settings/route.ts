import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireSocialReviewer, errorResponse } from '@/lib/social/guard'
import { setSetting, deleteSetting } from '@/lib/social/settings'
import { validateCaption } from '@/lib/social/compliance'
import {
  DEFAULT_SCHEDULE,
  JUNE_2027_PRELEASING,
  SCHEDULE_SETTING,
  activeCampaign,
  describeSchedule,
  parseSchedule,
} from '@/lib/social/campaign'
import {
  DEFAULT_CTA,
  DEFAULT_QUESTIONS,
  questionList,
  LINEUP_KEYWORD,
  TEMPLATE_DEFS,
  TEMPLATE_KEYS,
  renderCaptionFromTemplate,
  templateProblems,
  templateTokens,
  type CaptionSettings,
  type TemplateKey,
} from '@/lib/social/captions'
import { EXCLUDED_UNITS_SETTING, parseExcludedUnits } from '@/lib/social/eligibility'
import { AUTO_APPROVE_SETTING, autoApproveEnabled } from '@/lib/social/autoApprove'
import {
  CTA_SETTING,
  QUESTION_SETTING,
  TEMPLATES_SETTING,
  loadCaptionSettings,
  loadExcludedUnits,
  loadLastGenerated,
  loadSchedule,
} from '@/lib/social/controls'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Sample values used to screen an edited template before it is saved. */
const SAMPLE: Record<string, string> = {
  opening: 'Now pre-leasing for June 1, 2027: 2422 Joseph St.',
  address: '2422 Joseph St',
  moveIn: 'June 1, 2027',
  beds: '4',
  baths: '2',
  spec: '4 bedrooms · 2 baths',
  rent: '$4,000',
  rentLine: '4 bedrooms · 2 baths — $4,000/month.',
  perBedroom: '$1,000',
  seasonal: 'Sorting out housing before the break? This one is worth a look.',
  highlight: 'A 10-minute walk to campus on a quiet, well-kept block.',
  units: '2422 Joseph St — 4 bd / 2 ba — $4,000/month ($1,000/bedroom)\n7702 Burthe St — 4 bd / 2 ba — $7,200/month ($1,800/bedroom)',
  count: '2',
  campus: 'Tulane',
  amenities: 'Driveway, Laundry in unit.',
  keyword: '2422',
  title: 'Sample title',
  update: 'Sample construction update for the plaza.',
  body: 'Sample neighborhood body text for the post.',
}

/** Fair-housing / engagement-bait / placeholder problems in a rendered sample. */
function screen(text: string): string[] {
  return validateCaption(text)
    .violations.filter((v) => v.code === 'FAIR_HOUSING' || v.code === 'ENGAGEMENT_BAIT' || v.code === 'UNSUBSTITUTED_TEMPLATE')
    .map((v) => `${v.message}${v.match ? ` ("${v.match}")` : ''}`)
}

/**
 * GET /api/social/settings — schedule, caption templates, question/CTA,
 * exclusion list and generation bookkeeping for /admin/social.
 * Admin/manager only.
 */
export async function GET(request: NextRequest) {
  const gate = await requireSocialReviewer(request)
  if ('response' in gate) return gate.response

  try {
    const [schedule, captions, exclusion, lastGenerated, newestDraft] = await Promise.all([
      loadSchedule(),
      loadCaptionSettings(),
      loadExcludedUnits(),
      loadLastGenerated(),
      prisma.socialPost.findFirst({ where: { status: 'DRAFT' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ])
    const effective = schedule ?? DEFAULT_SCHEDULE
    const campaign = activeCampaign()
    return NextResponse.json({
      schedule: effective,
      scheduleSaved: schedule !== null,
      cadence: schedule
        ? describeSchedule(schedule)
        : `${describeSchedule(DEFAULT_SCHEDULE)} (default)`,
      templates: TEMPLATE_KEYS.map((key) => ({
        key,
        label: TEMPLATE_DEFS[key].label,
        tokens: TEMPLATE_DEFS[key].tokens,
        default: TEMPLATE_DEFS[key].default,
        override: captions.templates[key] ?? null,
        listingType: TEMPLATE_DEFS[key].listingType,
        requiresOpening: TEMPLATE_DEFS[key].requiresOpening,
      })),
      question: captions.question,
      cta: captions.cta,
      defaults: { question: DEFAULT_QUESTIONS.join('\n'), cta: DEFAULT_CTA, lineupKeyword: LINEUP_KEYWORD },
      autoApprove: await autoApproveEnabled(),
      excludedUnits: exclusion.units,
      excludedUnitsDefault: exclusion.isDefault,
      campaignUnits: (campaign ?? JUNE_2027_PRELEASING).units.map((u) => ({ propertyId: u.propertyId, label: u.label })),
      lastGenerated: lastGenerated
        ? { ...lastGenerated, approximate: false }
        : newestDraft
          ? { at: newestDraft.createdAt.toISOString(), queued: null, source: null, approximate: true }
          : null,
    })
  } catch (error) {
    console.error('[social] settings load failed:', error)
    return errorResponse('Could not load settings', error)
  }
}

/**
 * POST /api/social/settings
 *
 * Body (every field optional; all present fields are validated before any is written):
 *   schedule       { days: number[0–6], time: "HH:MM", timezone?: "America/Chicago" } | null (null = back to default)
 *   templates      { [templateKey]: string }  ('' = back to the built-in text)
 *   question       string, one question per line, rotated across posts ('' = no question line)
 *   autoApprove    boolean — compliant drafts approve themselves 24h before their slot
 *   cta            string, may use {keyword} ('' = no CTA)
 *   excludedUnits  [{ propertyId?, address?, reason? }]
 *
 * Only these keys can be written — the publishing switch and credentials are
 * not reachable from here. Admin/manager only.
 */
export async function POST(request: NextRequest) {
  const gate = await requireSocialReviewer(request)
  if ('response' in gate) return gate.response

  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Expected a JSON object' }, { status: 400 })
    }
    const errors: string[] = []
    const writes: Array<() => Promise<void>> = []
    const by = gate.user.email ?? gate.user.id

    if ('schedule' in body) {
      if (body.schedule === null) {
        writes.push(() => deleteSetting(SCHEDULE_SETTING))
      } else {
        const s = parseSchedule(body.schedule)
        if (!s) errors.push('schedule: choose at least one weekday (0–6) and a time as HH:MM (America/Chicago)')
        else writes.push(() => setSetting(SCHEDULE_SETTING, JSON.stringify(s), by))
      }
    }

    // Question/CTA are validated first so template samples can use the new values.
    const current = await loadCaptionSettings()
    const next: CaptionSettings = { ...current, templates: { ...current.templates } }

    if ('question' in body) {
      if (typeof body.question !== 'string' || body.question.length > 1000 || questionList(body.question).some((q) => q.length > 300)) {
        errors.push('question: must be text, at most 300 characters per question')
      } else if (templateTokens(body.question).length > 0) {
        errors.push('question: placeholders are not supported in the question')
      } else {
        const q = questionList(body.question).join('\n')
        for (const line of questionList(q)) {
          errors.push(...screen(`${line} — sample caption body long enough to screen.`).map((m) => `question: ${m}`))
        }
        next.question = q
        writes.push(() => setSetting(QUESTION_SETTING, q, by))
      }
    }

    if ('cta' in body) {
      if (typeof body.cta !== 'string' || body.cta.length > 300) {
        errors.push('cta: must be text, at most 300 characters')
      } else {
        const c = body.cta.trim()
        const unknown = templateTokens(c).filter((t) => t !== 'keyword')
        if (unknown.length > 0) errors.push(`cta: only {keyword} is supported (found ${unknown.map((t) => `{${t}}`).join(', ')})`)
        next.cta = c
        writes.push(() => setSetting(CTA_SETTING, c, by))
      }
    }

    if ('templates' in body) {
      if (!body.templates || typeof body.templates !== 'object' || Array.isArray(body.templates)) {
        errors.push('templates: expected an object keyed by template name')
      } else {
        for (const [key, value] of Object.entries(body.templates as Record<string, unknown>)) {
          if (!(key in TEMPLATE_DEFS)) {
            errors.push(`templates: unknown template "${key}"`)
            continue
          }
          if (typeof value !== 'string') {
            errors.push(`${key}: must be text`)
            continue
          }
          const k = key as TemplateKey
          if (!value.trim()) {
            delete next.templates[k]
            continue
          }
          errors.push(...templateProblems(k, value).map((m) => `${k}: ${m}`))
          next.templates[k] = value
        }
        writes.push(() => setSetting(TEMPLATES_SETTING, JSON.stringify(next.templates), by))
      }
    }

    // Screen every template as it would render with the new settings.
    if ('templates' in body || 'question' in body || 'cta' in body) {
      for (const key of TEMPLATE_KEYS) {
        const sample = renderCaptionFromTemplate(key, SAMPLE, next)
        errors.push(...screen(sample).map((m) => `${key}: ${m}`))
      }
    }

    if ('autoApprove' in body) {
      if (typeof body.autoApprove !== 'boolean') errors.push('autoApprove: must be true or false')
      else writes.push(() => setSetting(AUTO_APPROVE_SETTING, body.autoApprove ? 'on' : 'off', by))
    }

    if ('excludedUnits' in body) {
      const list = parseExcludedUnits(body.excludedUnits)
      if (!list) errors.push('excludedUnits: expected a list of { propertyId?, address?, reason? }')
      else writes.push(() => setSetting(EXCLUDED_UNITS_SETTING, JSON.stringify(list), by))
    }

    const unique = Array.from(new Set(errors))
    if (unique.length > 0) {
      return NextResponse.json({ error: 'Settings not saved', problems: unique }, { status: 422 })
    }
    for (const w of writes) await w()
    return NextResponse.json({ saved: true })
  } catch (error) {
    console.error('[social] settings save failed:', error)
    return errorResponse('Could not save settings', error)
  }
}
