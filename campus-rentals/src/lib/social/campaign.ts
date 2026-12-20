/**
 * Leasing campaigns — a fixed set of units pushed toward one move-in date.
 *
 * While a campaign is active, the generator stops drafting from the general
 * sources (every listing, rotating editorial) and instead fills three dated
 * slots a week, each tied to campaign units:
 *
 *   Mon  LISTING        one unit, full carousel, rent + specs + move-in
 *   Wed  PHOTO_FEATURE  a different unit, its stand-out detail
 *   Fri  LISTING        the lineup — cover photo of every unit still open
 *
 * Unit facts (beds, baths, rent, photos) are read LIVE from the Abodingo
 * listings feed at generation time, never copied in here, so a rent change on
 * the listing is reflected in the next draft. A unit that is no longer in the
 * feed drops out of the rotation, and its unpublished drafts are withdrawn.
 *
 * Decided by Alec, 2026-11-20: three posts a week, pre-leasing for June 1,
 * 2027, these five units.
 */

export interface CampaignUnit {
  /** Abodingo property_id under landlord `campusrentalsnola`. */
  propertyId: number
  /** Short label for logs and the review screen. */
  label: string
  /**
   * The Wednesday feature line. Taken from the listing's own description —
   * edit here if the listing copy changes. Describes the property, never the
   * tenant (fair housing: see compliance.ts).
   */
  highlight: string
  /**
   * Curated carousel, by Abodingo photoId, cover first (max 10). Chosen by
   * looking at every listing photo, 2026-11-20: street-facing exteriors lead,
   * then kitchen/living, bedrooms, baths; weak shots (utility hookups, empty
   * closets, hallways) are left out. IDs no longer on the listing are skipped;
   * if fewer than two survive, the listing's own order is used instead.
   */
  photoIds?: number[]
}

export interface Campaign {
  slug: string
  /** ISO date the leases start. */
  moveIn: string
  /** How the date is written in captions. */
  moveInLabel: string
  /** Campaign stops drafting on this date (ISO). */
  endsOn: string
  units: CampaignUnit[]
}

export const JUNE_2027_PRELEASING: Campaign = {
  slug: 'june-2027',
  moveIn: '2027-06-01',
  moveInLabel: 'June 1, 2027',
  endsOn: '2027-06-01',
  units: [
    {
      propertyId: 1,
      label: '2422 Joseph St',
      highlight: 'A 10-minute walk to campus on a quiet, well-kept block, a few streets from the Freret Street shops.',
      // cover: full house from the street
      photoIds: [18, 20, 2, 3, 9, 13, 5, 15, 17, 19],
    },
    {
      propertyId: 10,
      label: '7700 Burthe St',
      highlight: 'A fully furnished upstairs unit in a quiet, picturesque part of Uptown.',
      // cover: whole building from above. NOT the front-porch shot — its door reads "7702".
      photoIds: [43, 36, 33, 34, 32, 39, 41, 44, 40],
    },
    {
      propertyId: 6,
      label: '7315 Freret St',
      highlight: 'Fully furnished, right on the Freret corridor, with campus close by.',
      // cover: staged front exterior
      photoIds: [30, 24, 25, 28, 29, 26],
    },
    {
      propertyId: 2,
      label: '2424 Joseph St',
      highlight: 'A 10-minute walk to campus on a quiet, well-kept block, a few streets from the Freret Street shops.',
      // cover: kitchen (2422 already uses the shared facade)
      photoIds: [96, 107, 102, 100, 98, 97, 105, 103],
    },
    {
      propertyId: 11,
      label: '7702 Burthe St',
      highlight: 'New construction on the corner of Burthe and Adams — roughly 12×12 bedrooms, each with a walk-in closet.',
      // cover: front porch — the door number reads 7702
      photoIds: [166, 164, 169, 165, 163, 175, 171, 170, 167, 172],
    },
  ],
}

/** The campaign in force at `now`, or null. One campaign at a time. */
export function activeCampaign(now = new Date()): Campaign | null {
  if ((process.env.SOCIAL_CAMPAIGN_ENABLED ?? 'true').trim().toLowerCase() === 'false') return null
  const c = JUNE_2027_PRELEASING
  return now.getTime() < Date.parse(`${c.endsOn}T00:00:00Z`) ? c : null
}

/** How many slots ahead the generator drafts. 15 = five weeks at three a week. */
export function draftHorizonSlots(): number {
  const n = Number.parseInt(process.env.SOCIAL_DRAFT_HORIZON_SLOTS ?? '', 10)
  return Number.isFinite(n) && n >= 1 && n <= 40 ? n : 15
}

export type SlotRole = 'unit' | 'feature' | 'lineup'

export interface Slot {
  role: SlotRole
  /** When the slot opens for publishing (UTC). */
  at: Date
  /** YYYY-MM-DD of `at`, used in the dedupe key. */
  day: string
  /** ISO-week number of `at`, used to rotate units. */
  week: number
}

/**
 * Mornings, Mon/Wed/Fri (Alec, 2026-11-22). The publish job runs hourly
 * through the day (social-pipeline.yml), so a slot goes out within the hour
 * after its time, in either CST or CDT.
 */

/** Drafts need time to be reviewed; a slot closer than this is not drafted for. */
const REVIEW_LEAD_HOURS = 12

/**
 * An admin-chosen publishing schedule (social_settings key `publish_schedule`).
 * `days` are JS weekdays (0 = Sunday … 6 = Saturday); `time` is HH:MM wall-clock
 * time in `timezone` (DST-aware, so 08:00 stays 08:00 CT all year).
 */
export interface PublishSchedule {
  days: number[]
  time: string
  timezone: string
}

export const SCHEDULE_SETTING = 'publish_schedule'
export const SCHEDULE_TIMEZONE = 'America/Chicago'

/** What /admin/social shows when nothing is saved: today's Mon/Wed/Fri morning cadence. */
export const DEFAULT_SCHEDULE: PublishSchedule = { days: [1, 3, 5], time: '08:00', timezone: SCHEDULE_TIMEZONE }

const SLOT_ROLES: SlotRole[] = ['unit', 'feature', 'lineup']

/** Days in week order Monday-first (Sunday last), de-duplicated. */
export function orderedDays(days: number[]): number[] {
  return Array.from(new Set(days)).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
}

/**
 * Role per chosen weekday. Rule: take the chosen days in week order, Monday
 * first and Sunday last, and assign unit → feature → lineup, cycling.
 *   Mon/Wed/Fri       → unit / feature / lineup (today's behaviour)
 *   Tue/Thu           → unit / feature (no lineup that week)
 *   Mon/Tue/Thu/Fri   → unit / feature / lineup / unit
 */
export function rolesForDays(days: number[]): Record<number, SlotRole> {
  const out: Record<number, SlotRole> = {}
  orderedDays(days).forEach((d, i) => {
    out[d] = SLOT_ROLES[i % SLOT_ROLES.length]
  })
  return out
}

/** Server-side validation for a schedule coming from the admin UI. Null = invalid. */
export function parseSchedule(raw: unknown): PublishSchedule | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.days) || r.days.length === 0 || r.days.length > 7) return null
  const days = r.days.map(Number)
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null
  if (typeof r.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return null
  // Only Central time is offered in the UI; anything else is rejected rather than guessed at.
  const timezone = r.timezone === undefined ? SCHEDULE_TIMEZONE : r.timezone
  if (timezone !== SCHEDULE_TIMEZONE) return null
  return { days: orderedDays(days), time: r.time, timezone }
}

/** Minutes `timeZone` is ahead of UTC at instant `t` (negative for the Americas). */
function tzOffsetMinutes(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60_000)
}

/** The UTC instant of wall-clock `y-m-d hh:mm` in `timeZone`. */
export function zonedTimeToUtc(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm)
  let t = guess - tzOffsetMinutes(guess, timeZone) * 60_000
  // Second pass settles instants near a DST change.
  t = guess - tzOffsetMinutes(t, timeZone) * 60_000
  return new Date(t)
}

/** Calendar date (Y, M, D) of instant `t` in `timeZone`. */
function zonedDate(t: Date, timeZone: string): [number, number, number] {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(t)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return [get('year'), get('month'), get('day')]
}

function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
}

/**
 * The next `count` publishing slots at least REVIEW_LEAD_HOURS away.
 * Default count is draftHorizonSlots() — five weeks, so a month is always
 * queued (Alec, 2026-11-28: plan the month ahead, not one week at a time).
 *
 * Pure: the caller loads the saved schedule (social_settings
 * `publish_schedule`) and passes it in. With no schedule — the default — this
 * is exactly the legacy Mon/Wed/Fri 14:00 UTC behaviour, so nothing changes
 * until an admin saves one. With a schedule, slots fall on the chosen weekdays
 * at the chosen wall-clock time in its timezone, roles per rolesForDays().
 */
export function upcomingSlots(now = new Date(), count = draftHorizonSlots(), schedule?: PublishSchedule | null): Slot[] {
  const earliest = now.getTime() + REVIEW_LEAD_HOURS * 3_600_000
  const out: Slot[] = []

  // No saved schedule = the default Mon/Wed/Fri 8:00 AM Central, DST-aware.
  // (Until 2026-12-20 the unsaved default was a fixed 14:00 UTC, which is
  // 8:00 in winter but 9:00 in daylight time while the screen said "8:00 AM
  // CT" — friction log, Dec 11 2026.)
  if (!schedule) schedule = DEFAULT_SCHEDULE

  const roles = rolesForDays(schedule.days)
  const perWeek = Math.max(1, Object.keys(roles).length)
  const [hh, mm] = schedule.time.split(':').map(Number)
  const [y, m, d0] = zonedDate(now, schedule.timezone)
  const maxDays = Math.ceil(count / perWeek) * 7 + 7
  for (let i = 0; i < maxDays && out.length < count; i++) {
    // A calendar date's weekday does not depend on timezone, so walk dates in UTC.
    const cal = new Date(Date.UTC(y, m - 1, d0 + i))
    const role = roles[cal.getUTCDay()]
    if (!role) continue
    if (isHolidayDate(cal.getUTCMonth() + 1, cal.getUTCDate())) continue
    const at = zonedTimeToUtc(cal.getUTCFullYear(), cal.getUTCMonth() + 1, cal.getUTCDate(), hh, mm, schedule.timezone)
    if (at.getTime() < earliest) continue
    out.push({ role, at, day: cal.toISOString().slice(0, 10), week: isoWeek(cal) })
  }
  return out
}

/**
 * No posts on Christmas Eve/Day or New Year's Eve/Day (Alec, 2026-12-20):
 * nobody is apartment-hunting, and a holiday post spends one of the week's
 * slots. Checked against the Central-time calendar date.
 */
const HOLIDAYS_MD = new Set(['12-24', '12-25', '12-31', '01-01'])

export function isHolidayDate(month: number, day: number): boolean {
  return HOLIDAYS_MD.has(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
}

/** True when the instant falls on a holiday in Central time. */
export function isHolidaySlot(at: Date): boolean {
  const [, m, d] = zonedDate(at, SCHEDULE_TIMEZONE)
  return isHolidayDate(m, d)
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "Mon/Wed/Fri at 8:00 AM CT" — for the admin screen. */
export function describeSchedule(s: PublishSchedule): string {
  const [hh, mm] = s.time.split(':').map(Number)
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  const time = `${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`
  return `${orderedDays(s.days).map((d) => DAY_NAMES[d]).join('/')} at ${time} CT`
}

/**
 * Which unit a slot features, among those still listed. Monday and Wednesday
 * are offset by two so the same week never shows one unit twice.
 */
export function unitForSlot<T>(available: T[], slot: Slot): T | null {
  if (available.length === 0) return null
  const offset = slot.role === 'feature' ? 2 : 0
  return available[(slot.week + offset) % available.length]
}

/**
 * The Friday lineup lists every open unit; rotate which one leads (and so
 * supplies the cover) by week, so Fridays don't all open on the same house
 * and never repeat the cover of the posts on either side.
 */
export function rotateForLineup<T>(available: T[], slot: Slot): T[] {
  if (available.length === 0) return available
  // Mon shows unit w, Wed w+2, next Mon w+1 — so lead with w+3, which is none of them.
  const k = (slot.week + 3) % available.length
  return [...available.slice(k), ...available.slice(0, k)]
}

/** Grace after a slot before an unpublished post for it is considered stale. */
export const SLOT_STALE_HOURS = 48
