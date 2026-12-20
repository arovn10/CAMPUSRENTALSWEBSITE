/**
 * Caption construction for @campusrentalsllc.
 *
 * Shape of a caption, in order: a hook aimed at the reader's situation, one
 * concrete detail that could not be pasted onto a different property, the
 * practical facts (beds/baths, price, distance to campus), then a plain call to
 * action pointing at the site — never "link in bio" alone, because the site is
 * where the enquiry form lives.
 *
 * Two rules the generator must not break, both enforced downstream by
 * `compliance.validateCaption`:
 *   - never describe the ideal TENANT, only the property ("two blocks from
 *     campus", not "perfect for a single professional");
 *   - never instruct the reader to like, save, tag or share.
 */
import type { SocialPostKind } from '@prisma/client'

/** Hashtag pools, rotated per post so the account does not repeat one set. */
const HASHTAG_POOLS: Record<string, string[]> = {
  core: ['CampusRentals', 'NewOrleans', 'NOLA'],
  tulane: ['TulaneUniversity', 'TulaneHousing', 'UptownNOLA', 'LoyolaNewOrleans'],
  fau: ['FAU', 'BocaRaton', 'FAUHousing', 'OwlNation'],
  housing: ['StudentHousing', 'OffCampusHousing', 'CollegeHousing', 'ApartmentHunting'],
  neighborhood: ['UptownNewOrleans', 'FreretStreet', 'MagazineStreet', 'NOLALife'],
  development: ['MapleStreetPlaza', 'NewConstruction', 'NOLADevelopment'],
}

/**
 * Pick hashtags deterministically from a seed so the same draft always renders
 * the same tags (a reviewer approving a caption approves its tags too), while
 * different drafts get different rotations.
 */
export function pickHashtags(seed: string, pools: string[], count = 6): string[] {
  const candidates = pools.flatMap((p) => HASHTAG_POOLS[p] ?? [])
  const unique = Array.from(new Set(candidates))
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  const out: string[] = []
  const pool = [...unique]
  while (out.length < Math.min(count, unique.length) && pool.length > 0) {
    h = (h * 1103515245 + 12345) >>> 0
    out.push(pool.splice(h % pool.length, 1)[0])
  }
  return out
}

/** Which hashtag pools suit a given school/kind. */
export function poolsFor(kind: SocialPostKind, school?: string | null): string[] {
  const campus = (school ?? '').toLowerCase().includes('fau') ? 'fau' : 'tulane'
  switch (kind) {
    case 'DEVELOPMENT':
      return ['core', 'development', 'neighborhood']
    case 'NEIGHBORHOOD':
      return ['core', 'neighborhood', campus]
    case 'PHOTO_FEATURE':
      return ['core', 'housing', campus]
    case 'LISTING':
    default:
      return ['core', 'housing', campus]
  }
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

// ── Editable templates ──────────────────────────────────────────────────────
//
// Every caption below is rendered from a template. The built-in text is the
// default; an admin can override any template at /admin/social (stored in
// social_settings `caption_templates`, JSON keyed by TemplateKey). Templates
// use {token} placeholders — each template's tokens are listed in
// TEMPLATE_DEFS and shown in the admin UI.
//
// Rendering rules:
//   - a token whose value is empty (e.g. no seasonal line this week) leaves its
//     line out, and empty paragraphs collapse, so templates need no conditionals;
//   - an UNKNOWN token is left in place, which `validateCaption` rejects
//     (UNSUBSTITUTED_TEMPLATE) — a typo fails closed, it never reaches Instagram;
//   - listing-type captions always carry the question and the DM call to action
//     (settings `caption_question`, `caption_cta`): if an override drops the
//     {question} / {cta} token, the line is appended at the end anyway. An admin
//     turns either off by saving it blank.

export type TemplateKey =
  | 'campaignUnit'
  | 'campaignFeature'
  | 'campaignLineup'
  | 'campaignLineupUnit'
  | 'listing'
  | 'photoFeature'
  | 'development'
  | 'neighborhood'

export interface TemplateDef {
  label: string
  /** token → what it renders as. */
  tokens: Record<string, string>
  default: string
  /** Gets the question + DM CTA. */
  listingType: boolean
  /** Must begin with {opening}, so the planner's no-repeat-openings rule keeps working. */
  requiresOpening: boolean
}

const Q_CTA = {
  question: 'the question line (setting below; blank = none)',
  cta: 'the DM call to action (setting below; blank = none)',
}

export const TEMPLATE_DEFS: Record<TemplateKey, TemplateDef> = {
  campaignUnit: {
    label: 'Campaign — unit post (full listing)',
    listingType: true,
    requiresOpening: true,
    tokens: {
      opening: 'opening line, varied by the planner so it never repeats recent posts',
      address: 'street address, e.g. 2422 Joseph St',
      moveIn: 'move-in date, e.g. June 1, 2027',
      beds: 'bedroom count, e.g. 4',
      baths: 'bath count, e.g. 2',
      spec: '"4 bedrooms · 2 baths · 1,800 sq ft"',
      rent: 'monthly rent, e.g. $4,000',
      rentLine: '"4 bedrooms · 2 baths — $4,000/month." (adds "now … (was …)" after a price drop)',
      perBedroom: 'rent ÷ bedrooms, e.g. $1,000',
      seasonal: 'seasonal context line when one applies, else nothing',
      keyword: 'the unit DM keyword (its house number, e.g. 2422)',
      ...Q_CTA,
    },
    default: [
      '{opening}',
      '{rentLine}\nThat works out to {perBedroom} per bedroom each month.',
      '{seasonal}',
      '{question}',
      'Photos, details and tour requests are on campusrentalsllc.com.',
      '{cta}',
    ].join('\n\n'),
  },
  campaignFeature: {
    label: 'Campaign — feature post (one stand-out detail)',
    listingType: true,
    requiresOpening: true,
    tokens: {
      opening: 'opening line, varied by the planner so it never repeats recent posts',
      address: 'street address',
      highlight: "the unit's feature line (campaign.ts)",
      moveIn: 'move-in date',
      seasonal: 'seasonal context line when one applies, else nothing',
      keyword: 'the unit DM keyword (its house number)',
      ...Q_CTA,
    },
    default: ['{opening}', '{highlight}', '{seasonal}', '{question}', 'Available {moveIn}. See it on campusrentalsllc.com.', '{cta}'].join(
      '\n\n',
    ),
  },
  campaignLineup: {
    label: 'Campaign — lineup post (every open home)',
    listingType: true,
    requiresOpening: true,
    tokens: {
      opening: 'opening line, varied by the planner so it never repeats recent posts',
      units: 'one line per open home, rendered with the "lineup line" template',
      moveIn: 'move-in date',
      count: 'number of homes listed',
      seasonal: 'seasonal context line when one applies, else nothing',
      keyword: 'the lineup DM keyword (TOUR)',
      ...Q_CTA,
    },
    default: ['{opening}', '{units}', '{seasonal}', '{question}', 'Tours and applications through campusrentalsllc.com.', '{cta}'].join(
      '\n\n',
    ),
  },
  campaignLineupUnit: {
    label: 'Campaign — lineup line (one per home)',
    listingType: false,
    requiresOpening: false,
    tokens: {
      address: 'street address',
      beds: 'bedrooms',
      baths: 'baths',
      rent: 'monthly rent',
      perBedroom: 'rent ÷ bedrooms',
    },
    default: '{address} — {beds} bd / {baths} ba — {rent}/month ({perBedroom}/bedroom)',
  },
  listing: {
    label: 'Listing post (no campaign running)',
    listingType: true,
    requiresOpening: false,
    tokens: {
      campus: 'Tulane or FAU',
      address: 'street address',
      spec: '"4 bedrooms · 2 baths · 1,800 sq ft"',
      rent: 'monthly rent',
      perBedroom: 'rent ÷ bedrooms',
      amenities: 'up to three amenities, e.g. "Pool, Driveway." (blank when none)',
      keyword: 'the unit DM keyword (its house number)',
      ...Q_CTA,
    },
    default: [
      'Looking at housing near {campus} for next year? {address} is open.',
      '{spec} — {rent}/month.\nThat works out to {perBedroom} per bedroom each month.',
      '{amenities}',
      '{question}',
      'Full photos, floor plan and availability are on the site — tour requests go straight to us.',
      '{cta}',
    ].join('\n\n'),
  },
  photoFeature: {
    label: 'Photo feature (no campaign running)',
    listingType: true,
    requiresOpening: false,
    tokens: { address: 'street address', highlight: 'feature line', keyword: 'the unit DM keyword (its house number)', ...Q_CTA },
    default: ['A closer look at {address}.', '{highlight}', '{question}', 'More of this one, and everything else currently available, on the site.', '{cta}'].join(
      '\n\n',
    ),
  },
  development: {
    label: 'Maple Street Plaza update',
    listingType: false,
    requiresOpening: false,
    tokens: { title: 'topic title', update: 'topic body' },
    default: ['Maple Street Plaza — {title}.', '{update}', 'Floor plans and the waitlist are on the site.'].join('\n\n'),
  },
  neighborhood: {
    label: 'Neighborhood / leasing-season post',
    listingType: false,
    requiresOpening: false,
    tokens: { title: 'topic title', body: 'topic body' },
    default: ['{title}', '{body}', 'We lease across Uptown New Orleans — current availability is on the site.'].join('\n\n'),
  },
}

export const TEMPLATE_KEYS = Object.keys(TEMPLATE_DEFS) as TemplateKey[]

/** A room-choice question: about the property, never about who should live there. */
export const DEFAULT_QUESTION = 'Which bedroom would you pick first?'

/**
 * Closing questions the campaign planner rotates through, least recently used
 * first (Alec, 2026-12-20: every draft asked the same question). Each is about
 * the home or the search, never about who should live there (compliance.ts).
 * The `caption_question` setting holds one question per line; each post uses one.
 */
export const DEFAULT_QUESTIONS = [
  DEFAULT_QUESTION,
  'Porch, kitchen or backyard: which one would you use most?',
  'What is the first thing you check on a tour?',
  'Walk or bike to class from here?',
  'When do you start looking for next year’s lease?',
]

/** The question lines in a `caption_question` value ('' = none). */
export function questionList(question: string): string[] {
  return question
    .split('\n')
    .map((q) => q.trim())
    .filter(Boolean)
}
/** {keyword} is the unit's DM keyword. */
export const DEFAULT_CTA = "DM '{keyword}' and we'll send the tour link."
/** Keyword for lineup posts, which cover several homes at once. */
export const LINEUP_KEYWORD = 'TOUR'

export interface CaptionSettings {
  templates: Partial<Record<TemplateKey, string>>
  /** '' = no question line. */
  question: string
  /** '' = no CTA line. */
  cta: string
}

export const DEFAULT_CAPTION_SETTINGS: CaptionSettings = { templates: {}, question: DEFAULT_QUESTIONS.join('\n'), cta: DEFAULT_CTA }

/**
 * DM keyword for a unit. Rule: the house number from the street address
 * ("2422 Joseph St" → "2422"). Chosen over the street name because street
 * names repeat across the portfolio (2422/2424 Joseph, 7700/7702 Burthe), so a
 * street keyword could not tell the homes apart. Deterministic: same address,
 * same keyword. Falls back to the first word of the address, upper-cased.
 */
export function dmKeyword(address: string): string {
  const num = address.trim().match(/^(\d+[A-Za-z]?)\b/)
  if (num) return num[1].toUpperCase()
  return (address.trim().split(/[\s,]+/)[0] ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
}

/** Rent ÷ bedrooms as money; '' when beds are unknown. */
export function perBedroom(price: number, bedrooms: number): string {
  return bedrooms > 0 && price > 0 ? money(price / bedrooms) : ''
}

/** Tokens a template uses, e.g. ['opening', 'rent']. */
export function templateTokens(template: string): string[] {
  return Array.from(new Set(Array.from(template.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g), (m) => m[1])))
}

/** Problems with a template override, for the settings route. Empty = fine. */
export function templateProblems(key: TemplateKey, template: string): string[] {
  const def = TEMPLATE_DEFS[key]
  const problems: string[] = []
  const unknown = templateTokens(template).filter((t) => !(t in def.tokens))
  if (unknown.length > 0) problems.push(`unknown token${unknown.length > 1 ? 's' : ''}: ${unknown.map((t) => `{${t}}`).join(', ')}`)
  if (def.requiresOpening && !template.trimStart().startsWith('{opening}')) {
    problems.push('must start with {opening} — the planner varies it so posts never open the same way twice running')
  }
  if (template.length > 2000) problems.push('longer than 2,000 characters')
  return problems
}

/**
 * Fill a template. Known tokens with empty values drop their line; unknown
 * tokens stay visible (and fail compliance). Paragraphs are re-joined with one
 * blank line.
 */
export function renderTemplate(template: string, values: Record<string, string | null | undefined>): string {
  const lines = template.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    let emptied = false
    const filled = line.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (whole, name: string) => {
      if (!(name in values)) return whole
      const v = values[name]
      if (v === null || v === undefined || v === '') {
        emptied = true
        return ''
      }
      return v
    })
    // A line that uses a token with no value is left out whole, so a sentence
    // is never published with a hole in it.
    if (emptied) continue
    out.push(filled.replace(/[ \t]+$/g, ''))
  }
  return out
    .join('\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Render a caption from its template (override or default), adding the
 * question and DM CTA to listing-type captions when the template omits them.
 */
export function renderCaptionFromTemplate(
  key: TemplateKey,
  values: Record<string, string | null | undefined>,
  settings: CaptionSettings = DEFAULT_CAPTION_SETTINGS,
): string {
  const def = TEMPLATE_DEFS[key]
  const template = settings.templates[key]?.trim() ? (settings.templates[key] as string) : def.default
  if (!def.listingType) return renderTemplate(template, values)

  const keyword = values.keyword ?? ''
  // Several questions = a rotation list; callers that rotate (planner.ts) pass
  // the chosen one. Anyone else gets the first.
  const question = questionList(settings.question)[0] ?? ''
  const cta = settings.cta.trim() ? renderTemplate(settings.cta.trim(), { keyword }) : ''
  const used = templateTokens(template)
  let body = renderTemplate(template, { ...values, question, cta })
  if (question && !used.includes('question')) body = `${body}\n\n${question}`
  if (cta && !used.includes('cta')) body = `${body}\n\n${cta}`
  return body
}

function specLine(bedrooms: number, bathrooms: number, squareFeet?: number | null): string {
  const beds = bedrooms === 1 ? '1 bedroom' : `${bedrooms} bedrooms`
  const baths = bathrooms === 1 ? '1 bath' : `${bathrooms} baths`
  return [beds, baths, squareFeet ? `${squareFeet.toLocaleString('en-US')} sq ft` : null].filter(Boolean).join(' · ')
}

/** "4 bedrooms · 2 baths" — shared with planner.ts. */
export { specLine }

export interface ListingCaptionInput {
  name: string
  address: string
  bedrooms: number
  bathrooms: number
  price: number
  squareFeet?: number | null
  school?: string | null
  amenities?: string[] | null
}

/**
 * Caption for an available unit. Describes the property and the location; says
 * nothing about who should live there.
 */
export function listingCaption(p: ListingCaptionInput, settings?: CaptionSettings): string {
  const campus = (p.school ?? '').toLowerCase().includes('fau') ? 'FAU' : 'Tulane'
  const amenities = (p.amenities ?? []).filter(Boolean).slice(0, 3)
  return renderCaptionFromTemplate(
    'listing',
    {
      campus,
      address: p.address,
      spec: specLine(p.bedrooms, p.bathrooms, p.squareFeet),
      rent: money(p.price),
      perBedroom: perBedroom(p.price, p.bedrooms),
      amenities: amenities.length > 0 ? `${amenities.join(', ')}.` : '',
      keyword: dmKeyword(p.address),
    },
    settings,
  )
}

export interface PhotoFeatureInput {
  name: string
  address: string
  highlight: string
  school?: string | null
}

/** Caption for a photo showcase of a property already in the portfolio. */
export function photoFeatureCaption(p: PhotoFeatureInput, settings?: CaptionSettings): string {
  return renderCaptionFromTemplate(
    'photoFeature',
    { address: p.address, highlight: p.highlight, keyword: dmKeyword(p.address) },
    settings,
  )
}

export interface DevelopmentInput {
  title: string
  update: string
}

/** Caption for a Maple Street Plaza construction or design update. */
export function developmentCaption(p: DevelopmentInput, settings?: CaptionSettings): string {
  return renderCaptionFromTemplate('development', { title: p.title, update: p.update }, settings)
}

export interface NeighborhoodInput {
  title: string
  body: string
}

/** Caption for evergreen area and leasing-season content. */
export function neighborhoodCaption(p: NeighborhoodInput, settings?: CaptionSettings): string {
  return renderCaptionFromTemplate('neighborhood', { title: p.title, body: p.body }, settings)
}

// ── Leasing-campaign captions (see campaign.ts) ─────────────────────────────
//
// The generator uses the history-aware versions in planner.ts, which pick the
// {opening} against past posts; these fixed-opening versions render the same
// templates and are kept for previews and tests.

/** Monday: one campaign unit, with its move-in date up front. */
export function campaignUnitCaption(p: ListingCaptionInput & { moveInLabel: string }, settings?: CaptionSettings): string {
  const spec = specLine(p.bedrooms, p.bathrooms, p.squareFeet)
  return renderCaptionFromTemplate(
    'campaignUnit',
    {
      opening: `Now pre-leasing for ${p.moveInLabel}: ${p.address}.`,
      address: p.address,
      moveIn: p.moveInLabel,
      beds: String(p.bedrooms),
      baths: String(p.bathrooms),
      spec,
      rent: money(p.price),
      rentLine: `${spec} — ${money(p.price)}/month.`,
      perBedroom: perBedroom(p.price, p.bedrooms),
      seasonal: '',
      keyword: dmKeyword(p.address),
    },
    settings,
  )
}

/** Wednesday: one stand-out detail of a campaign unit. */
export function campaignFeatureCaption(
  p: { address: string; highlight: string; moveInLabel: string },
  settings?: CaptionSettings,
): string {
  return renderCaptionFromTemplate(
    'campaignFeature',
    {
      opening: `A closer look at ${p.address}.`,
      address: p.address,
      highlight: p.highlight,
      moveIn: p.moveInLabel,
      seasonal: '',
      keyword: dmKeyword(p.address),
    },
    settings,
  )
}

export interface LineupUnit {
  address: string
  bedrooms: number
  bathrooms: number
  price: number
}

/** One lineup line per home, from the `campaignLineupUnit` template. */
export function lineupLines(units: LineupUnit[], settings: CaptionSettings = DEFAULT_CAPTION_SETTINGS): string {
  return units
    .map((u) =>
      renderCaptionFromTemplate(
        'campaignLineupUnit',
        {
          address: u.address,
          beds: String(u.bedrooms),
          baths: String(u.bathrooms),
          rent: money(u.price),
          perBedroom: perBedroom(u.price, u.bedrooms),
        },
        settings,
      ).replace(/\n+/g, ' '),
    )
    .join('\n')
}

/** Friday hooks, rotated by week so the lineup post does not open the same way twice running. */
const LINEUP_HOOKS = [
  (d: string, n: number) => `Still open for ${d} — ${n === 1 ? 'one home' : `${n} homes`} near Tulane.`,
  (d: string, n: number) => `Planning for next year? Here is everything we have for ${d}.`,
  (d: string, n: number) => `The ${d} lineup, as of this week: ${n === 1 ? 'one home' : `${n} homes`} left.`,
]

/** Friday: every campaign unit still listed, one line each. Counts come from the live feed. */
export function campaignLineupCaption(units: LineupUnit[], moveInLabel: string, week: number, settings?: CaptionSettings): string {
  return renderCaptionFromTemplate(
    'campaignLineup',
    {
      opening: LINEUP_HOOKS[week % LINEUP_HOOKS.length](moveInLabel, units.length),
      units: lineupLines(units, settings),
      moveIn: moveInLabel,
      count: String(units.length),
      seasonal: '',
      keyword: LINEUP_KEYWORD,
    },
    settings,
  )
}
