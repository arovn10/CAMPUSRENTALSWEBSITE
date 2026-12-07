/**
 * Leased-unit exclusion, against a snapshot of the real listings feed
 * (fixtures/feed-2026-12-07.json, captured read-only on Dec 7, 2026).
 * Run: npm run test:social
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JUNE_2027_PRELEASING } from '../campaign'
import { DEFAULT_EXCLUDED_UNITS, classifyCampaignUnits, isExcluded, naiveAvailableBy, parseExcludedUnits, type FeedListing } from '../eligibility'

const feed: FeedListing[] = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'feed-2026-12-07.json'), 'utf8')).listings
const c = JUNE_2027_PRELEASING

function report(rows: ReturnType<typeof classifyCampaignUnits>) {
  return rows.map((r) => ({
    unit: r.unit.label,
    feedLeaseTerms: r.listing?.leaseTerms ?? '(not in feed)',
    naiveAvailableByMoveIn: r.listing ? naiveAvailableBy(r.listing, c.moveIn) : false,
    decision: r.reason,
  }))
}

test('2424 Joseph St passes the naive feed availability check — the feed alone would include it', () => {
  const p2424 = feed.find((p) => p.property_id === 2)!
  assert.ok(p2424, '2424 Joseph St is still in the feed')
  assert.equal(naiveAvailableBy(p2424, c.moveIn), true)
  // The amendment's reading of the feed (available May 27, 2027 from the current lease) passes too.
  assert.equal(naiveAvailableBy({ leaseTerms: '2027-05-27T05:00:00.000Z' }, c.moveIn), true)
  // Without the exclusion list, generation would draft it.
  const noList = classifyCampaignUnits(c.units, feed, [])
  assert.equal(noList.find((r) => r.unit.propertyId === 2)!.reason, 'eligible')
})

test('the exclusion list removes 2424; the other four June 1, 2027 homes stay in', () => {
  const rows = classifyCampaignUnits(c.units, feed, DEFAULT_EXCLUDED_UNITS)
  console.log('\nJune 1, 2027 campaign — eligibility against the Dec 7, 2026 feed (default exclusion list):')
  console.table(report(rows))
  const included = rows.filter((r) => r.reason === 'eligible').map((r) => r.unit.label).sort()
  const excluded = rows.filter((r) => r.reason !== 'eligible').map((r) => [r.unit.label, r.reason])
  assert.deepEqual(included, ['2422 Joseph St', '7315 Freret St', '7700 Burthe St', '7702 Burthe St'])
  assert.deepEqual(excluded, [['2424 Joseph St', 'excluded-by-admin-list']])
})

test('availability dates are not a usable filter (7315 Freret shows 2028 but is open for 2027)', () => {
  const freret = feed.find((p) => p.property_id === 6)!
  assert.equal(naiveAvailableBy(freret, c.moveIn), false)
  assert.equal(classifyCampaignUnits(c.units, feed, DEFAULT_EXCLUDED_UNITS).find((r) => r.unit.propertyId === 6)!.reason, 'eligible')
})

test('exclusion matches by address alone too (feed address with city/zip), and is general', () => {
  const list = parseExcludedUnits([{ address: '2424 Joseph Street' }])!
  assert.equal(isExcluded(list, 999, ['2424 Joseph St, New Orleans, LA 70115']), true)
  const rows = classifyCampaignUnits(c.units, feed, parseExcludedUnits([{ propertyId: 11 }, { address: '7315 Freret St' }])!)
  assert.deepEqual(
    rows.filter((r) => r.reason === 'excluded-by-admin-list').map((r) => r.unit.label).sort(),
    ['7315 Freret St', '7702 Burthe St'],
  )
})

test('a unit missing from the feed is excluded; bad list entries are dropped', () => {
  const rows = classifyCampaignUnits(c.units, feed.filter((p) => p.property_id !== 10), [])
  assert.equal(rows.find((r) => r.unit.propertyId === 10)!.reason, 'not-in-feed')
  assert.deepEqual(parseExcludedUnits([{ propertyId: 'abc' }, {}, { address: '  ' }, { propertyId: 2 }]), [{ propertyId: 2 }])
  assert.equal(parseExcludedUnits('2424'), null)
})
