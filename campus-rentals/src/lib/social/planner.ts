/**
 * History- and context-aware planning for campaign drafts.
 *
 * Alec, 2026-11-28: the planner should look at every past post and the current
 * context, not just rotate by week number. So before drafting, the generator
 * builds a PlanState from the database:
 *
 *   - every published post, and every draft/approved post still to go out;
 *   - per unit: when it last led a post, and the rent shown in that post;
 *   - per photo: when it was last used, and when it was last a cover;
 *   - the opening line of each caption, so hooks do not repeat;
 *   - engagement by post kind, reported back with the run.
 *
 * The state is updated as each slot is planned, so a month of drafts is
 * planned as one sequence rather than fifteen independent guesses.
 *
 * Context lines (season, countdown, units left) state only facts the planner
 * can stand behind: the calendar date, the campaign move-in date, and the live
 * listing feed. Nothing describes who a tenant should be (see compliance.ts).
 */
import { prisma } from '@/lib/prisma'
import type { Slot } from './campaign'
import {
  DEFAULT_CAPTION_SETTINGS,
  LINEUP_KEYWORD,
  dmKeyword,
  lineupLines,
  perBedroom,
  questionList,
  renderCaptionFromTemplate,
  specLine,
  type CaptionSettings,
} from './captions'

export interface PlanState {
  /** propertyId → time it last led a post (unit or feature slot). */
  unitLastLed: Map<number, number>
  /** 'unit' | 'feature' → propertyId → time it last led that kind of slot. */
  unitLastLedByRole: Map<string, Map<number, number>>
  /** propertyId → rent shown the last time it led a post. */
  unitLastRent: Map<number, number>
  /** photo URL → last time used anywhere. */
  photoLastUsed: Map<string, number>
  /** photo URL → last time used as the cover (first slide). */
  coverLastUsed: Map<string, number>
  /** Opening lines already used, most recent last. */
  openings: string[]
  /** Question lines (ending in "?") already used, most recent last — for rotation. */
  questions: string[]
  /** Average reach by post kind, from captured insights. */
  reachByKind: Record<string, { posts: number; avgReach: number }>
}

const NEVER = 0

export async function loadPlanState(): Promise<PlanState> {
  const posts = await prisma.socialPost.findMany({
    where: { status: { in: ['PUBLISHED', 'DRAFT', 'APPROVED', 'PUBLISHING'] } },
    select: {
      kind: true,
      status: true,
      sourceKey: true,
      sourceRef: true,
      caption: true,
      mediaUrls: true,
      scheduledFor: true,
      publishedAt: true,
      createdAt: true,
      insights: { select: { reach: true, capturedAt: true }, orderBy: { capturedAt: 'desc' }, take: 1 },
    },
  })

  const state: PlanState = {
    unitLastLed: new Map(),
    unitLastLedByRole: new Map([['unit', new Map()], ['feature', new Map()]]),
    unitLastRent: new Map(),
    photoLastUsed: new Map(),
    coverLastUsed: new Map(),
    openings: [],
    questions: [],
    reachByKind: {},
  }

  const when = (p: (typeof posts)[number]) =>
    (p.publishedAt ?? p.scheduledFor ?? p.createdAt).getTime()
  const reachAcc: Record<string, { posts: number; total: number }> = {}

  for (const p of [...posts].sort((a, b) => when(a) - when(b))) {
    const t = when(p)
    p.mediaUrls.forEach((u, i) => {
      state.photoLastUsed.set(u, t)
      if (i === 0) state.coverLastUsed.set(u, t)
    })
    const opening = p.caption.split('\n')[0]?.trim()
    if (opening) state.openings.push(opening)
    state.questions.push(...questionLines(p.caption))

    // Unit and feature posts carry one property id; lineups carry several.
    const ids = (p.sourceRef ?? '').split(',').map(Number).filter(Number.isFinite)
    const role = p.sourceKey.match(/:(unit|feature):/)?.[1]
    if (ids.length === 1 && role) {
      state.unitLastLed.set(ids[0], t)
      state.unitLastLedByRole.get(role)?.set(ids[0], t)
      const rent = p.caption.match(/\$([\d,]+)\/month/)
      if (rent) state.unitLastRent.set(ids[0], Number(rent[1].replace(/,/g, '')))
    }

    const reach = p.insights[0]?.reach
    if (p.status === 'PUBLISHED' && typeof reach === 'number') {
      const acc = (reachAcc[p.kind] ??= { posts: 0, total: 0 })
      acc.posts += 1
      acc.total += reach
    }
  }
  for (const [k, v] of Object.entries(reachAcc)) {
    state.reachByKind[k] = { posts: v.posts, avgReach: Math.round(v.total / v.posts) }
  }
  return state
}

/** Fold a planned draft into the state so later slots see it. */
export function recordPlanned(
  state: PlanState,
  at: Date,
  mediaUrls: string[],
  caption: string,
  led?: { propertyId: number; rent: number; role: 'unit' | 'feature' },
): void {
  const t = at.getTime()
  mediaUrls.forEach((u, i) => {
    state.photoLastUsed.set(u, t)
    if (i === 0) state.coverLastUsed.set(u, t)
  })
  const opening = caption.split('\n')[0]?.trim()
  if (opening) state.openings.push(opening)
  state.questions.push(...questionLines(caption))
  if (led) {
    state.unitLastLed.set(led.propertyId, t)
    state.unitLastLedByRole.get(led.role)?.set(led.propertyId, t)
    state.unitLastRent.set(led.propertyId, led.rent)
  }
}

/**
 * The unit to lead a slot: the one that led THIS kind of slot longest ago
 * (so every unit gets Monday full-listing posts, not just Wednesday features —
 * plain overall recency let 5 units fall into a fixed Mon/Wed parity), then
 * the one featured longest ago overall. Units in `excludeIds` (the
 * neighbouring slots) are skipped, so no unit shows up twice in a row.
 * Ties keep campaign order.
 */
export function pickLeadUnit<T extends { unit: { propertyId: number } }>(
  available: T[],
  state: PlanState,
  excludeIds: number[],
  role: 'unit' | 'feature',
): T | null {
  const pool = available.filter((a) => !excludeIds.includes(a.unit.propertyId))
  const from = pool.length > 0 ? pool : available
  const byRole = state.unitLastLedByRole.get(role) ?? new Map<number, number>()
  let best: T | null = null
  let bestKey: [number, number] = [Infinity, Infinity]
  for (const a of from) {
    const key: [number, number] = [byRole.get(a.unit.propertyId) ?? NEVER, state.unitLastLed.get(a.unit.propertyId) ?? NEVER]
    if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
      best = a
      bestKey = key
    }
  }
  return best
}

/**
 * Carousel order for a unit. The curated cover stays first — covers were
 * hand-picked (e.g. 7700 Burthe must not lead with the porch reading "7702").
 * The other slides go least-recently-used first, so a second post about the
 * same unit shows photos the last one didn't.
 */
export function orderPhotos(urls: string[], state: PlanState, max: number): string[] {
  if (urls.length <= 1) return urls.slice(0, max)
  const [cover, ...rest] = urls
  const ranked = rest
    .map((u, i) => ({ u, i, t: state.photoLastUsed.get(u) ?? NEVER }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.u)
  return [cover, ...ranked].slice(0, max)
}

/**
 * The lineup's lead unit (it supplies the Friday cover): the unit whose cover
 * has been a first slide longest ago, avoiding the units on either side.
 */
export function rotateLineupByHistory<T extends { unit: { propertyId: number } }>(
  available: T[],
  coverOf: (a: T) => string | undefined,
  state: PlanState,
  excludeIds: number[],
): T[] {
  if (available.length === 0) return available
  const score = (a: T) => {
    const c = coverOf(a)
    return c ? state.coverLastUsed.get(c) ?? NEVER : NEVER
  }
  const pool = available.filter((a) => !excludeIds.includes(a.unit.propertyId))
  const from = pool.length > 0 ? pool : available
  const lead = from.reduce((best, a) => (score(a) < score(best) ? a : best), from[0])
  const k = available.indexOf(lead)
  return [...available.slice(k), ...available.slice(0, k)]
}

/** First variant whose opening line has not been used recently (else the least recent). */
export function pickOpening(variants: string[], state: PlanState, lookback = 15): string {
  const recent = state.openings.slice(-lookback)
  const fresh = variants.find((v) => !recent.includes(v))
  if (fresh) return fresh
  const lastIdx = (v: string) => recent.lastIndexOf(v)
  return variants.reduce((best, v) => (lastIdx(v) < lastIdx(best) ? v : best), variants[0])
}

function questionLines(caption: string): string[] {
  return caption
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.endsWith('?'))
}

/**
 * Settings with one question chosen for this post: the least recently used
 * line of the `caption_question` rotation (Alec, 2026-12-20).
 */
export function withRotatedQuestion(settings: CaptionSettings, state: PlanState): CaptionSettings {
  const list = questionList(settings.question)
  if (list.length <= 1) return settings
  return { ...settings, question: pickOpening(list, { ...state, openings: state.questions }) }
}

export function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

/** Whole months from `at` to the move-in date (rounded down). */
export function monthsUntil(at: Date, moveInIso: string): number {
  const m = new Date(`${moveInIso}T12:00:00Z`)
  let months = (m.getUTCFullYear() - at.getUTCFullYear()) * 12 + (m.getUTCMonth() - at.getUTCMonth())
  if (m.getUTCDate() < at.getUTCDate()) months -= 1
  return Math.max(0, months)
}

/** Mardi Gras (Fat Tuesday) for a year: 47 days before Western Easter. */
export function mardiGras(year: number): Date {
  // Anonymous Gregorian algorithm for Easter Sunday.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(Date.UTC(year, month - 1, day - 47))
}

/**
 * One line of seasonal context for a slot date, or null. Calendar-based and
 * deliberately general — no exam dates or school events are asserted.
 */
export function seasonalLine(at: Date): string | null {
  const y = at.getUTCFullYear(), mo = at.getUTCMonth() + 1, d = at.getUTCDate()
  const fat = mardiGras(y)
  const carnivalStart = Date.UTC(y, 0, 6) // Twelfth Night
  if (at.getTime() >= carnivalStart && at.getTime() <= fat.getTime() + 86_400_000 && mo <= 3) {
    return 'Happy Carnival season from Campus Rentals.'
  }
  if (mo === 12 && d <= 14) return 'Sorting out housing before the break? This one is worth a look.'
  if ((mo === 12 && d >= 15) || (mo === 1 && d <= 5)) return 'Away for the break? Tour requests still go through campusrentalsllc.com.'
  return null
}

// ---------------------------------------------------------------------------
// Captions. Same templates as captions.ts (admin-editable; all facts from the
// live listing), but the {opening} varies against history and a {seasonal}
// context line may be added.
// ---------------------------------------------------------------------------

export function plannedUnitCaption(
  p: { address: string; bedrooms: number; bathrooms: number; price: number; squareFeet: number | null; moveInLabel: string; moveIn: string },
  at: Date,
  state: PlanState,
  propertyId: number,
  settings: CaptionSettings = DEFAULT_CAPTION_SETTINGS,
): string {
  const months = monthsUntil(at, p.moveIn)
  const opening = pickOpening(
    [
      // Hook first, address second (Alec, 2026-12-20): the address is the
      // answer, not the headline.
      `Now pre-leasing for ${p.moveInLabel}: ${p.address}.`,
      ...(p.bedrooms > 0 ? [`${p.bedrooms} bedrooms, one lease, ${p.moveInLabel} move-in: ${p.address}.`] : []),
      `Next year’s housing, sorted early: ${p.address} is available ${p.moveInLabel}.`,
      `For the 2027–28 lease year: ${p.address}, available ${p.moveInLabel}.`,
      ...(months >= 2 ? [`About ${months} months until move-in, and ${p.address} is still available.`] : []),
    ],
    state,
  )
  const spec = specLine(p.bedrooms, p.bathrooms, p.squareFeet)
  const prev = state.unitLastRent.get(propertyId)
  const rentLine =
    prev && p.price < prev
      ? `${spec} — now ${money(p.price)}/month (was ${money(prev)}).`
      : `${spec} — ${money(p.price)}/month.`
  return renderCaptionFromTemplate(
    'campaignUnit',
    {
      opening,
      address: p.address,
      moveIn: p.moveInLabel,
      beds: String(p.bedrooms),
      baths: String(p.bathrooms),
      spec,
      rent: money(p.price),
      rentLine,
      perBedroom: perBedroom(p.price, p.bedrooms),
      seasonal: seasonalLine(at),
      keyword: dmKeyword(p.address),
    },
    withRotatedQuestion(settings, state),
  )
}

export function plannedFeatureCaption(
  p: { address: string; highlight: string; moveInLabel: string },
  at: Date,
  state: PlanState,
  settings: CaptionSettings = DEFAULT_CAPTION_SETTINGS,
): string {
  const opening = pickOpening(
    [
      `Here is what stands out at ${p.address}:`,
      `Worth a closer look for ${p.moveInLabel}: ${p.address}.`,
      `One detail we would point out on a tour of ${p.address}:`,
    ],
    state,
  )
  return renderCaptionFromTemplate(
    'campaignFeature',
    {
      opening,
      address: p.address,
      highlight: p.highlight,
      moveIn: p.moveInLabel,
      seasonal: seasonalLine(at),
      keyword: dmKeyword(p.address),
    },
    withRotatedQuestion(settings, state),
  )
}

export function plannedLineupCaption(
  units: Array<{ address: string; bedrooms: number; bathrooms: number; price: number }>,
  totalUnits: number,
  moveInLabel: string,
  at: Date,
  state: PlanState,
  settings: CaptionSettings = DEFAULT_CAPTION_SETTINGS,
): string {
  const n = units.length
  const homes = n === 1 ? 'one home' : `${n} homes`
  const variants = [
    ...(n < totalUnits ? [`${n} of ${totalUnits} homes are still open for ${moveInLabel}.`] : []),
    `Still open for ${moveInLabel}: ${homes} near Tulane.`,
    `Planning ahead? Here is everything we have for ${moveInLabel}.`,
    `The ${moveInLabel} lineup, as of this week: ${homes}.`,
  ]
  return renderCaptionFromTemplate(
    'campaignLineup',
    {
      opening: pickOpening(variants, state),
      units: lineupLines(units, settings),
      moveIn: moveInLabel,
      count: String(n),
      seasonal: seasonalLine(at),
      keyword: LINEUP_KEYWORD,
    },
    withRotatedQuestion(settings, state),
  )
}

/** Neighbouring slots' lead units, for the no-repeat rule. */
export function neighbours(planned: Array<{ slot: Slot; ids: number[] }>, take = 2): number[] {
  return planned.slice(-take).flatMap((p) => p.ids)
}
