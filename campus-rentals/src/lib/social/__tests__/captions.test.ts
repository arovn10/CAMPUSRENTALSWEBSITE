/**
 * Template rendering: defaults carry the per-bedroom price, the question and
 * the DM CTA; overrides keep them; everything still passes compliance and the
 * planner's no-repeat-openings rule.
 * Run: npm run test:social
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CAPTION_SETTINGS,
  DEFAULT_QUESTION,
  dmKeyword,
  perBedroom,
  renderTemplate,
  templateProblems,
  listingCaption,
  type CaptionSettings,
} from '../captions'
import { plannedUnitCaption, plannedFeatureCaption, plannedLineupCaption, recordPlanned, type PlanState } from '../planner'
import { validateCaption } from '../compliance'

const emptyState = (): PlanState => ({
  unitLastLed: new Map(),
  unitLastLedByRole: new Map([
    ['unit', new Map()],
    ['feature', new Map()],
  ]),
  unitLastRent: new Map(),
  photoLastUsed: new Map(),
  coverLastUsed: new Map(),
  questions: [],
  openings: [],
  reachByKind: {},
})

const AT = new Date('2027-02-01T14:00:00Z')
const UNIT = {
  address: '2422 Joseph St',
  bedrooms: 4,
  bathrooms: 2,
  price: 4000,
  squareFeet: 1400,
  moveInLabel: 'June 1, 2027',
  moveIn: '2027-06-01',
}
const TAGS = ['CampusRentals', 'NOLA', 'TulaneHousing']

test('keyword rule: house number; per-bedroom = rent ÷ beds', () => {
  assert.equal(dmKeyword('2422 Joseph St'), '2422')
  assert.equal(dmKeyword('7315 Freret St , New Orleans , LA 70118'), '7315')
  assert.equal(dmKeyword('Maple Street Plaza'), 'MAPLE')
  assert.equal(perBedroom(4000, 4), '$1,000')
  assert.equal(perBedroom(3750, 3), '$1,250')
  assert.equal(perBedroom(4000, 0), '')
})

test('default unit caption has per-bedroom line, question and DM CTA, and passes compliance', () => {
  const c = plannedUnitCaption(UNIT, AT, emptyState(), 1)
  console.log('\n--- default unit caption ---\n' + c)
  assert.match(c, /^Now pre-leasing for June 1, 2027: 2422 Joseph St\./)
  assert.match(c, /4 bedrooms · 2 baths · 1,400 sq ft — \$4,000\/month\./)
  assert.match(c, /That works out to \$1,000 per bedroom each month\./)
  assert.ok(c.includes(DEFAULT_QUESTION))
  assert.ok(c.includes("DM '2422' and we'll send the tour link."))
  assert.deepEqual(validateCaption(c, TAGS).violations, [])
})

test('lineup shows per-bedroom price per unit, question and lineup CTA', () => {
  const c = plannedLineupCaption(
    [
      { address: '2422 Joseph St', bedrooms: 4, bathrooms: 2, price: 4000 },
      { address: '7702 Burthe St', bedrooms: 4, bathrooms: 2, price: 7200 },
    ],
    5,
    'June 1, 2027',
    AT,
    emptyState(),
  )
  console.log('\n--- default lineup caption ---\n' + c)
  assert.ok(c.includes('2422 Joseph St — 4 bd / 2 ba — $4,000/month ($1,000/bedroom)'))
  assert.ok(c.includes('7702 Burthe St — 4 bd / 2 ba — $7,200/month ($1,800/bedroom)'))
  assert.ok(c.includes(DEFAULT_QUESTION))
  assert.ok(c.includes("DM 'TOUR' and we'll send the tour link."))
  assert.deepEqual(validateCaption(c, TAGS).violations, [])
})

test('feature caption carries question + CTA', () => {
  const c = plannedFeatureCaption({ address: '7702 Burthe St', highlight: 'New construction on the corner of Burthe and Adams.', moveInLabel: 'June 1, 2027' }, AT, emptyState())
  assert.ok(c.includes(DEFAULT_QUESTION))
  assert.ok(c.includes("DM '7702'"))
  assert.deepEqual(validateCaption(c, TAGS).violations, [])
})

test('override: edited template, custom question and CTA; dropped tokens are still appended', () => {
  const settings: CaptionSettings = {
    templates: { campaignUnit: '{opening}\n\n{beds} bedrooms at {rent}/month — {perBedroom} per bedroom.\n\nSee it on campusrentalsllc.com.' },
    question: 'Corner bedroom or the one by the yard?',
    cta: "DM '{keyword}' for a tour.",
  }
  const c = plannedUnitCaption(UNIT, AT, emptyState(), 1, settings)
  console.log('\n--- overridden unit caption ---\n' + c)
  assert.ok(c.includes('4 bedrooms at $4,000/month — $1,000 per bedroom.'))
  assert.ok(c.endsWith("Corner bedroom or the one by the yard?\n\nDM '2422' for a tour."))
  assert.deepEqual(validateCaption(c, TAGS).violations, [])
})

test('blank question/CTA turn them off; empty token drops its whole line', () => {
  const c = plannedUnitCaption(UNIT, AT, emptyState(), 1, { templates: {}, question: '', cta: '' })
  assert.ok(!c.includes('DM '))
  assert.ok(!c.includes(DEFAULT_QUESTION))
  assert.equal(renderTemplate('A {x}\n\nB is {y} here\n\nC', { x: 'one', y: '' }), 'A one\n\nC')
})

test('unknown tokens fail closed (compliance) and are rejected on save', () => {
  const c = plannedUnitCaption(UNIT, AT, emptyState(), 1, { ...DEFAULT_CAPTION_SETTINGS, templates: { campaignUnit: '{opening}\n\nOnly {price} a month!' } })
  assert.equal(validateCaption(c, TAGS).ok, false)
  assert.ok(validateCaption(c, TAGS).violations.some((v) => v.code === 'UNSUBSTITUTED_TEMPLATE'))
  assert.deepEqual(templateProblems('campaignUnit', '{opening}\n\nOnly {price} a month!'), ['unknown token: {price}'])
  assert.equal(templateProblems('campaignUnit', 'Hello {address}').length, 1) // must start with {opening}
  assert.deepEqual(templateProblems('listing', 'Hello {address}'), [])
})

test('no-repeat openings still hold with templates', () => {
  const state = emptyState()
  const first = plannedUnitCaption(UNIT, AT, state, 1)
  recordPlanned(state, AT, [], first, { propertyId: 1, rent: 4000, role: 'unit' })
  const second = plannedUnitCaption(UNIT, new Date('2027-02-08T14:00:00Z'), state, 1)
  assert.notEqual(first.split('\n')[0], second.split('\n')[0])
})

test('non-campaign listing caption also carries the three elements', () => {
  const c = listingCaption({ name: 'x', address: '2422 Joseph St', bedrooms: 4, bathrooms: 2, price: 4000, school: 'Tulane University' })
  assert.ok(c.includes('$1,000 per bedroom'))
  assert.ok(c.includes(DEFAULT_QUESTION))
  assert.ok(c.includes("DM '2422'"))
  assert.deepEqual(validateCaption(c, TAGS).violations, [])
})

test('appended hashtag line skips tags the caption already has, and repeats', async () => {
  const { appendedHashtags, renderCaption } = await import('../compliance')
  const body = 'Now pre-leasing 2422 Joseph St. #TulaneHousing #OffCampusHousing'
  const tags = ['OffCampusHousing', 'NOLA', 'tulanehousing', '#NOLA', 'NewOrleans']
  assert.deepEqual(appendedHashtags(body, tags), ['NOLA', 'NewOrleans'])
  const out = renderCaption(body, tags)
  assert.equal((out.match(/#TulaneHousing/gi) ?? []).length, 1)
  assert.equal((out.match(/#OffCampusHousing/gi) ?? []).length, 1)
  assert.ok(out.endsWith('#NOLA #NewOrleans'))
})

test('closing question rotates across planned posts and every rotation question passes compliance', async () => {
  const { DEFAULT_QUESTIONS } = await import('../captions')
  const state = emptyState()
  const seen: string[] = []
  for (let i = 0; i < DEFAULT_QUESTIONS.length; i++) {
    const at = new Date(AT.getTime() + i * 2 * 86_400_000)
    const c = plannedUnitCaption(UNIT, at, state, 1)
    assert.ok(validateCaption(c).ok, c)
    const q = DEFAULT_QUESTIONS.find((x) => c.includes(x))
    assert.ok(q, 'a rotation question is present')
    assert.equal(c.split('\n').filter((l) => DEFAULT_QUESTIONS.includes(l.trim())).length, 1, 'exactly one question')
    seen.push(q!)
    recordPlanned(state, at, [], c)
  }
  assert.equal(new Set(seen).size, DEFAULT_QUESTIONS.length, 'no question repeats until all are used')
})

test('unit openings after the first lead with a hook, not the street address', () => {
  const state = emptyState()
  for (let i = 0; i < 4; i++) {
    const at = new Date(AT.getTime() + i * 2 * 86_400_000)
    const c = plannedUnitCaption(UNIT, at, state, 1)
    assert.ok(!c.startsWith('2422 Joseph'), c.split('\n')[0])
    recordPlanned(state, at, [], c)
  }
})
