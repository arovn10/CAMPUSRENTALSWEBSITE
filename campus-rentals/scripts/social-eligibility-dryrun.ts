/**
 * Dry run: which campaign units would draft generation include right now?
 *
 * Reads the LIVE Abodingo listings feed (public GET, read-only) and applies
 * the same eligibility rule generation uses (src/lib/social/eligibility.ts).
 * Touches no database: the exclusion list is the built-in default unless one
 * is passed as JSON in SOCIAL_EXCLUDED_UNITS_JSON (paste the saved
 * `excluded_units` value to mirror prod). Creates no drafts.
 *
 *   npx tsx scripts/social-eligibility-dryrun.ts
 */
import { fetchProperties } from '../src/utils/api'
import { JUNE_2027_PRELEASING } from '../src/lib/social/campaign'
import { DEFAULT_EXCLUDED_UNITS, classifyCampaignUnits, naiveAvailableBy, parseExcludedUnits } from '../src/lib/social/eligibility'

async function main() {
  const c = JUNE_2027_PRELEASING
  const fromEnv = process.env.SOCIAL_EXCLUDED_UNITS_JSON
  const excluded = fromEnv ? parseExcludedUnits(JSON.parse(fromEnv)) ?? [] : DEFAULT_EXCLUDED_UNITS
  const feed = await fetchProperties()
  if (feed.length === 0) throw new Error('listing feed returned nothing — not drawing conclusions')
  console.log(`Campaign ${c.slug} (move-in ${c.moveIn}); feed listings: ${feed.length}; exclusion list: ${JSON.stringify(excluded)}`)
  const rows = classifyCampaignUnits(c.units, feed, excluded)
  console.table(
    rows.map((r) => ({
      unit: r.unit.label,
      propertyId: r.unit.propertyId,
      feedLeaseTerms: r.listing?.leaseTerms ?? '(not in feed)',
      naiveAvailableByMoveIn: r.listing ? naiveAvailableBy(r.listing, c.moveIn) : false,
      decision: r.reason === 'eligible' ? 'INCLUDE' : `EXCLUDE (${r.reason})`,
    })),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
