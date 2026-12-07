/**
 * Which campaign units generation may draft for.
 *
 * The Abodingo listings feed carries NO leased/status field — only
 * `leaseTerms`, the next-availability date, which Abodingo derives from the
 * CURRENT lease. A renewal or new lease signed for the campaign term but not yet
 * entered in Abodingo is invisible to the feed (2424 Joseph St, Dec 7 2026: feed
 * still shows it available for June 1, 2027 though it is leased). And the date
 * is unreliable in the other direction too (7315 Freret shows 2028-06-01 while
 * it is open for 2027). So availability dates are NOT used to include or
 * exclude a unit; they only raise a data warning (see candidates.ts).
 *
 * The rule, applied to every campaign unit, in order:
 *   1. on the admin exclusion list (social_settings `excluded_units`)  → excluded, always
 *   2. not in the listings feed at all (unpublished in Abodingo)       → excluded
 *   3. listing missing price, beds or address                          → excluded
 *   4. otherwise                                                       → eligible
 *
 * Pure — no database, no fetch — so the rule is unit-tested against a
 * snapshot of the real feed (see __tests__/eligibility.test.ts).
 */

export const EXCLUDED_UNITS_SETTING = 'excluded_units'

export interface ExcludedUnit {
  /** Abodingo property_id, when known. */
  propertyId?: number
  /** Street address as written on the listing; matched loosely (see normalizeAddress). */
  address?: string
  /** Why — shown on /admin/social. */
  reason?: string
}

/**
 * Seeded default, used until an admin saves the list. 2424 Joseph St was leased
 * for the June 1, 2027 term on Dec 7, 2026; the lease is not in Abodingo yet,
 * so the feed alone would keep drafting it.
 */
export const DEFAULT_EXCLUDED_UNITS: ExcludedUnit[] = [
  { propertyId: 2, address: '2424 Joseph St', reason: 'Leased for June 1, 2027 (Dec 7, 2026) — lease not yet in Abodingo' },
]

/** "2424 Joseph St, New Orleans, LA 70115" → "2424 joseph st". Street line only, lower-case, single spaces. */
export function normalizeAddress(a: string): string {
  return (a.split(',')[0] ?? '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\bstreet\b/g, 'st')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Validate an exclusion list from the admin UI / settings. Invalid entries are dropped. */
export function parseExcludedUnits(raw: unknown): ExcludedUnit[] | null {
  if (!Array.isArray(raw)) return null
  const out: ExcludedUnit[] = []
  for (const e of raw.slice(0, 100)) {
    if (!e || typeof e !== 'object') continue
    const r = e as Record<string, unknown>
    const id = r.propertyId === undefined || r.propertyId === null || r.propertyId === '' ? undefined : Number(r.propertyId)
    const address = typeof r.address === 'string' && r.address.trim() ? r.address.trim().slice(0, 200) : undefined
    const reason = typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim().slice(0, 300) : undefined
    const validId = id !== undefined && Number.isInteger(id) && id > 0 ? id : undefined
    if (validId === undefined && !address) continue
    out.push({ ...(validId !== undefined ? { propertyId: validId } : {}), ...(address ? { address } : {}), ...(reason ? { reason } : {}) })
  }
  return out
}

/** True if a unit (by id and/or any of its addresses) is on the exclusion list. */
export function isExcluded(list: ExcludedUnit[], propertyId: number, addresses: string[]): boolean {
  const norm = addresses.filter(Boolean).map(normalizeAddress)
  return list.some(
    (e) =>
      (e.propertyId !== undefined && e.propertyId === propertyId) ||
      (e.address !== undefined && norm.includes(normalizeAddress(e.address))),
  )
}

/** The listing fields eligibility looks at. */
export interface FeedListing {
  property_id: number
  address: string
  bedrooms: number
  price: number
  leaseTerms?: string | null
}

export type EligibilityReason = 'eligible' | 'excluded-by-admin-list' | 'not-in-feed' | 'listing-incomplete'

export interface EligibilityRow<U> {
  unit: U
  listing: FeedListing | null
  reason: EligibilityReason
}

/** Price, beds and address present — the minimum for a truthful caption. */
export function isPostableListing(p: Pick<FeedListing, 'price' | 'bedrooms' | 'address'>): boolean {
  return Boolean(p.price > 0 && p.bedrooms > 0 && p.address)
}

/** Classify every campaign unit. Order of `units` is preserved. */
export function classifyCampaignUnits<U extends { propertyId: number; label: string }, L extends FeedListing>(
  units: U[],
  feed: L[],
  excluded: ExcludedUnit[],
): Array<EligibilityRow<U> & { listing: L | null }> {
  const byId = new Map(feed.map((p) => [p.property_id, p]))
  return units.map((unit) => {
    const listing = byId.get(unit.propertyId) ?? null
    if (isExcluded(excluded, unit.propertyId, [unit.label, listing?.address ?? ''])) {
      return { unit, listing, reason: 'excluded-by-admin-list' as const }
    }
    if (!listing) return { unit, listing, reason: 'not-in-feed' as const }
    if (!isPostableListing(listing)) return { unit, listing, reason: 'listing-incomplete' as const }
    return { unit, listing, reason: 'eligible' as const }
  })
}

/**
 * The naive check the amendment warns about: "available on or before move-in"
 * from the feed's leaseTerms date. NOT used to decide eligibility — kept so the
 * exclusion proof can show what the feed alone would conclude.
 */
export function naiveAvailableBy(listing: Pick<FeedListing, 'leaseTerms'>, moveInIso: string): boolean {
  const t = Date.parse(listing.leaseTerms ?? '')
  if (!Number.isFinite(t)) return false
  // Compare calendar days: the feed writes midnight Central as 05:00Z.
  return new Date(t).toISOString().slice(0, 10) <= moveInIso
}
