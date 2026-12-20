/**
 * Draft generation.
 *
 * Builds candidate posts from the four content sources and writes them to the
 * review queue as DRAFT. Nothing here publishes; nothing here can publish.
 *
 * Two invariants:
 *   1. `sourceKey` is unique and deterministic, so a re-run queues nothing
 *      twice — the generator is safe to call on any cadence.
 *   2. A candidate whose caption fails `validateCaption` is DISCARDED, not
 *      queued with a warning. The compliance gate fails closed everywhere.
 */
import { prisma } from '@/lib/prisma'
import type { SocialMediaFormat, SocialPostKind } from '@prisma/client'
import { fetchProperties, fetchPropertyPhotos, s3ToCloudFrontUrl, type Property } from '@/utils/api'
import { validateCaption } from './compliance'
import {
  listingCaption,
  photoFeatureCaption,
  developmentCaption,
  neighborhoodCaption,
  pickHashtags,
  poolsFor,
  DEFAULT_CAPTION_SETTINGS,
  type CaptionSettings,
} from './captions'
import { DEVELOPMENT_TOPICS, NEIGHBORHOOD_TOPICS } from './editorial'
import { maxOpenDrafts } from './config'
import { activeCampaign, upcomingSlots, SLOT_STALE_HOURS, type Campaign, type PublishSchedule, type Slot } from './campaign'
import { classifyCampaignUnits, isPostableListing, type ExcludedUnit } from './eligibility'
import { loadCaptionSettings, loadExcludedUnits, loadSchedule } from './controls'
import {
  loadPlanState,
  recordPlanned,
  pickLeadUnit,
  orderPhotos,
  rotateLineupByHistory,
  neighbours,
  plannedUnitCaption,
  plannedFeatureCaption,
  plannedLineupCaption,
} from './planner'

export interface Candidate {
  kind: SocialPostKind
  format: SocialMediaFormat
  caption: string
  hashtags: string[]
  mediaUrls: string[]
  altText?: string
  sourceKey: string
  sourceRef?: string
  /** Campaign slot this draft is for; the publisher will not send it earlier. */
  scheduledFor?: Date
}

export interface GenerationResult {
  considered: number
  queued: number
  skippedDuplicate: number
  skippedCompliance: Array<{ sourceKey: string; reasons: string[] }>
  skippedNoMedia: number
  capped: boolean
  /** Set when a leasing campaign drove this run. */
  campaign?: string
  /** Unpublished campaign posts withdrawn (unit no longer listed, or slot passed). */
  withdrawn?: number
  /** Listing-feed facts that disagree with the campaign — fix them in Abodingo. */
  dataWarnings?: string[]
  /** Campaign units left out because they are on the admin exclusion list. */
  excludedUnits?: string[]
}

/** Year-week stamp, so the same listing can recur in a later week but not twice in one. */
function weekStamp(d = new Date()): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** Amenity flags on the listing payload are a comma-ish string; normalise it. */
function amenityList(p: Property): string[] {
  if (!p.amenities) return []
  return p.amenities
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1 && s.length < 40)
}

async function listingCandidates(settings: CaptionSettings, excluded: ExcludedUnit[]): Promise<Candidate[]> {
  const properties = await fetchProperties().catch((e) => {
    console.error('[social] listing fetch failed:', e)
    return [] as Property[]
  })
  const week = weekStamp()
  const out: Candidate[] = []

  for (const p of properties) {
    if (!isPostableListing(p)) continue
    if (classifyCampaignUnits([{ propertyId: p.property_id, label: p.address }], [p], excluded)[0].reason !== 'eligible') continue

    const photos = await fetchPropertyPhotos(p.property_id).catch(() => [])
    const urls = photos
      .slice()
      .sort((a, b) => (a.photoOrder ?? 999) - (b.photoOrder ?? 999))
      .map((ph) => s3ToCloudFrontUrl(ph.photoLink))
      .filter((u) => u.startsWith('https://'))
      .slice(0, 10)

    if (urls.length === 0) continue

    const caption = listingCaption({
      name: p.name,
      address: p.address,
      bedrooms: p.bedrooms,
      bathrooms: p.bathrooms,
      price: p.price,
      squareFeet: p.squareFeet || null,
      school: p.school,
      amenities: amenityList(p),
    }, settings)
    const sourceKey = `listing:${p.property_id}:${week}`
    out.push({
      kind: 'LISTING',
      format: urls.length >= 2 ? 'CAROUSEL' : 'IMAGE',
      caption,
      hashtags: pickHashtags(sourceKey, poolsFor('LISTING', p.school)),
      mediaUrls: urls.length >= 2 ? urls.slice(0, 10) : urls.slice(0, 1),
      altText: `${p.bedrooms} bedroom rental at ${p.address}, New Orleans`,
      sourceKey,
      sourceRef: String(p.property_id),
    })
  }
  return out
}

async function photoFeatureCandidates(settings: CaptionSettings, excluded: ExcludedUnit[]): Promise<Candidate[]> {
  const properties = await fetchProperties().catch(() => [] as Property[])
  const week = weekStamp()
  const out: Candidate[] = []

  // One feature per run, rotated by week so the same property is not featured
  // every cycle. Only properties with a real photo set are eligible.
  const eligible = properties.filter(
    (p) =>
      p.address &&
      p.photo &&
      classifyCampaignUnits([{ propertyId: p.property_id, label: p.address }], [p], excluded)[0].reason !== 'excluded-by-admin-list',
  )
  if (eligible.length === 0) return out

  const index = Number.parseInt(week.slice(-2), 10) % eligible.length
  const p = eligible[index]
  const photos = await fetchPropertyPhotos(p.property_id).catch(() => [])
  const urls = photos
    .slice()
    .sort((a, b) => (a.photoOrder ?? 999) - (b.photoOrder ?? 999))
    .map((ph) => s3ToCloudFrontUrl(ph.photoLink))
    .filter((u) => u.startsWith('https://'))
    .slice(0, 6)
  if (urls.length < 2) return out

  const sourceKey = `photo:${p.property_id}:${week}`
  out.push({
    kind: 'PHOTO_FEATURE',
    format: 'CAROUSEL',
    caption: photoFeatureCaption({
      name: p.name,
      address: p.address,
      highlight: `${p.bedrooms} bedrooms, ${p.bathrooms} baths, and the light these Uptown houses get in the afternoon.`,
      school: p.school,
    }, settings),
    hashtags: pickHashtags(sourceKey, poolsFor('PHOTO_FEATURE', p.school)),
    mediaUrls: urls,
    altText: `Interior and exterior photos of ${p.address}`,
    sourceKey,
    sourceRef: String(p.property_id),
  })
  return out
}

/**
 * Editorial candidates carry no media — the reviewer attaches it. They are
 * queued so the copy is ready and waiting rather than written under time
 * pressure, and the publish path refuses any post with no media.
 */
function editorialCandidates(settings: CaptionSettings): Candidate[] {
  const week = weekStamp()
  const weekNum = Number.parseInt(week.slice(-2), 10)

  const dev = DEVELOPMENT_TOPICS[weekNum % DEVELOPMENT_TOPICS.length]
  const hood = NEIGHBORHOOD_TOPICS[weekNum % NEIGHBORHOOD_TOPICS.length]

  const devKey = `development:${dev.slug}:${week}`
  const hoodKey = `neighborhood:${hood.slug}:${week}`

  return [
    {
      kind: 'DEVELOPMENT' as const,
      format: 'IMAGE' as const,
      caption: developmentCaption({ title: dev.title, update: dev.body }, settings),
      hashtags: pickHashtags(devKey, poolsFor('DEVELOPMENT')),
      mediaUrls: [],
      sourceKey: devKey,
      sourceRef: dev.slug,
    },
    {
      kind: 'NEIGHBORHOOD' as const,
      format: 'IMAGE' as const,
      caption: neighborhoodCaption({ title: hood.title, body: hood.body }, settings),
      hashtags: pickHashtags(hoodKey, poolsFor('NEIGHBORHOOD')),
      mediaUrls: [],
      sourceKey: hoodKey,
      sourceRef: hood.slug,
    },
  ]
}

/**
 * Ordered CloudFront photo URLs for a listing. With `curated` photo IDs, those
 * photos in that order (cover first); otherwise the listing's own order.
 */
async function listingPhotoUrls(propertyId: number, max: number, curated?: number[]): Promise<string[]> {
  const photos = await fetchPropertyPhotos(propertyId).catch(() => [])
  const toUrl = (ph: (typeof photos)[number]) => s3ToCloudFrontUrl(ph.photoLink)
  const valid = (u: string) => u.startsWith('https://')

  if (curated && curated.length > 0) {
    const byId = new Map(photos.map((ph) => [ph.photoId, ph]))
    const picked = curated
      .map((id) => byId.get(id))
      .filter((ph): ph is (typeof photos)[number] => Boolean(ph))
      .map(toUrl)
      .filter(valid)
    if (picked.length >= 2) return picked.slice(0, max)
  }

  return photos
    .slice()
    .sort((a, b) => (a.photoOrder ?? 999) - (b.photoOrder ?? 999))
    .map(toUrl)
    .filter(valid)
    .slice(0, max)
}

interface CampaignBuild {
  candidates: Candidate[]
  /** Campaign units (by property id) still in the listings feed and not excluded. */
  listedIds: Set<number>
  /** Campaign units on the admin exclusion list. */
  excludedIds: Set<number>
  dataWarnings: string[]
  excludedLabels: string[]
}

export interface CampaignControls {
  schedule: PublishSchedule | null
  captions: CaptionSettings
  excluded: ExcludedUnit[]
}

const DEFAULT_CONTROLS: CampaignControls = { schedule: null, captions: DEFAULT_CAPTION_SETTINGS, excluded: [] }

/**
 * Drafts for the coming publishing slots of a leasing campaign (five weeks).
 * Every fact in the copy comes from the live listing; the campaign only
 * decides which units, which day, and the move-in date. Eligibility (admin
 * exclusion list first, then presence in the feed) is eligibility.ts.
 *
 * `beforePlan` runs after eligibility is known and before any slot is
 * planned — generateDrafts withdraws drafts for excluded/delisted units there,
 * so their slots are refilled in the same run.
 */
async function campaignCandidates(
  c: Campaign,
  now: Date,
  controls: CampaignControls = DEFAULT_CONTROLS,
  beforePlan?: (listedIds: Set<number>, excludedIds: Set<number>) => Promise<void>,
): Promise<CampaignBuild> {
  const properties = await fetchProperties().catch((e) => {
    console.error('[social] listing fetch failed:', e)
    return null
  })
  const classifiedNoFeed = classifyCampaignUnits(c.units, [], controls.excluded)
  const excludedIds = new Set(classifiedNoFeed.filter((r) => r.reason === 'excluded-by-admin-list').map((r) => r.unit.propertyId))
  const excludedLabels = c.units.filter((u) => excludedIds.has(u.propertyId)).map((u) => u.label)
  // A failed fetch must not read as "every unit leased" — withdraw nothing
  // except what the admin explicitly excluded.
  if (!properties || properties.length === 0) {
    const listedIds = new Set(c.units.map((u) => u.propertyId).filter((id) => !excludedIds.has(id)))
    if (beforePlan) await beforePlan(listedIds, excludedIds)
    return { candidates: [], listedIds, excludedIds, excludedLabels, dataWarnings: ['listing feed unreachable; nothing drafted'] }
  }

  const dataWarnings: string[] = []
  const available = classifyCampaignUnits(c.units, properties, controls.excluded).flatMap((row) => {
    const u = row.unit
    if (row.reason === 'listing-incomplete') {
      dataWarnings.push(`${u.label}: listing is missing price, beds or address — skipped`)
    }
    if (row.reason !== 'eligible' || !row.listing) return []
    const p = row.listing
    // Availability dates are informational only — see eligibility.ts for why
    // they cannot decide inclusion.
    const terms = (p.leaseTerms ?? '').slice(0, 10)
    if (terms !== c.moveIn) {
      dataWarnings.push(`${u.label}: listing says available ${terms || '(blank)'}, campaign says ${c.moveIn}`)
    }
    return [{ unit: u, p }]
  })
  const listedIds = new Set(available.map((a) => a.unit.propertyId))
  if (beforePlan) await beforePlan(listedIds, excludedIds)

  // Plan the whole horizon as one sequence, informed by every past and queued
  // post (planner.ts): least-recently-featured unit leads, photos the last post
  // didn't show come first, openings don't repeat, context lines by date.
  const state = await loadPlanState()
  const planned: Array<{ slot: Slot; ids: number[] }> = []
  const candidates: Candidate[] = []
  const photoCache = new Map<number, string[]>()
  const photosFor = async (a: (typeof available)[number]) => {
    const id = a.p.property_id
    if (!photoCache.has(id)) photoCache.set(id, await listingPhotoUrls(id, 10, a.unit.photoIds))
    return photoCache.get(id) ?? []
  }

  for (const slot of upcomingSlots(now, undefined, controls.schedule)) {
    const base = `campaign:${c.slug}:${slot.role}:${slot.day}`

    // Already planned for this slot (queued, approved or sent): keep it, and
    // let it count as a neighbour. Its photos/opening are already in `state`.
    const existing = await prisma.socialPost.findFirst({
      // Matched on the slot time too: a draft a reviewer re-dated (e.g. posted
      // early from /admin/social) no longer holds this slot, so it is refilled.
      where: {
        sourceKey: { startsWith: base },
        scheduledFor: slot.at,
        status: { in: ['DRAFT', 'APPROVED', 'PUBLISHING', 'PUBLISHED'] },
      },
      select: { sourceRef: true, sourceKey: true },
    })
    if (existing) {
      const ids = (existing.sourceRef ?? '').split(',').map(Number).filter(Number.isFinite)
      planned.push({ slot, ids: slot.role === 'lineup' ? ids.slice(0, 1) : ids })
      continue
    }

    if (slot.role === 'lineup') {
      if (available.length < 2) continue // a carousel needs two images; Monday covers a lone unit
      const coverById = new Map<number, string>()
      for (const a of available) {
        const [cover] = await photosFor(a)
        if (cover) coverById.set(a.p.property_id, cover)
      }
      const lineup = rotateLineupByHistory(available, (a) => coverById.get(a.p.property_id), state, neighbours(planned, 1))
      const covers = lineup.map((a) => coverById.get(a.p.property_id)).filter((u): u is string => Boolean(u))
      if (covers.length < 2) continue
      const caption = plannedLineupCaption(
        lineup.map((a) => ({ address: a.unit.label, bedrooms: a.p.bedrooms, bathrooms: a.p.bathrooms, price: a.p.price })),
        // Homes in the campaign that are not admin-excluded: an excluded
        // (leased) unit is not a home "still open", so "4 of 5" was wrong
        // when 2424 Joseph was excluded (friction log, Dec 14 2026).
        c.units.length - excludedIds.size,
        c.moveInLabel,
        slot.at,
        state,
        controls.captions,
      )
      const mediaUrls = covers.slice(0, 10)
      candidates.push({
        kind: 'LISTING',
        format: 'CAROUSEL',
        caption,
        hashtags: pickHashtags(base, poolsFor('LISTING', 'Tulane University')),
        mediaUrls,
        altText: `Exterior photos of ${available.length} homes near Tulane available ${c.moveInLabel}`,
        // Keyed by the homes listed too, so a lineup withdrawn because one of
        // its homes was excluded can be replaced for the same day (sourceKey is unique).
        sourceKey: `${base}:${lineup.map((a) => a.p.property_id).join('-')}`,
        sourceRef: lineup.map((a) => a.p.property_id).join(','),
        scheduledFor: slot.at,
      })
      recordPlanned(state, slot.at, mediaUrls, caption)
      planned.push({ slot, ids: [lineup[0].p.property_id] })
      continue
    }

    const pick = pickLeadUnit(available, state, neighbours(planned, 2), slot.role === 'feature' ? 'feature' : 'unit')
    if (!pick) continue
    const { unit, p } = pick
    const urls = orderPhotos(await photosFor(pick), state, slot.role === 'feature' ? 6 : 10)
    if (urls.length === 0) continue
    const sourceKey = `${base}:${p.property_id}`

    if (slot.role === 'unit') {
      const caption = plannedUnitCaption(
        {
          address: unit.label,
          bedrooms: p.bedrooms,
          bathrooms: p.bathrooms,
          price: p.price,
          squareFeet: p.squareFeet || null,
          moveInLabel: c.moveInLabel,
          moveIn: c.moveIn,
        },
        slot.at,
        state,
        p.property_id,
        controls.captions,
      )
      candidates.push({
        kind: 'LISTING',
        format: urls.length >= 2 ? 'CAROUSEL' : 'IMAGE',
        caption,
        hashtags: pickHashtags(sourceKey, poolsFor('LISTING', p.school)),
        mediaUrls: urls,
        altText: `${p.bedrooms} bedroom rental at ${unit.label}, New Orleans`,
        sourceKey,
        sourceRef: String(p.property_id),
        scheduledFor: slot.at,
      })
      recordPlanned(state, slot.at, urls, caption, { propertyId: p.property_id, rent: p.price, role: 'unit' })
    } else {
      if (urls.length < 2) continue
      const caption = plannedFeatureCaption({ address: unit.label, highlight: unit.highlight, moveInLabel: c.moveInLabel }, slot.at, state, controls.captions)
      candidates.push({
        kind: 'PHOTO_FEATURE',
        format: 'CAROUSEL',
        caption,
        hashtags: pickHashtags(sourceKey, poolsFor('PHOTO_FEATURE', p.school)),
        mediaUrls: urls,
        altText: `Interior and exterior photos of ${unit.label}, New Orleans`,
        sourceKey,
        sourceRef: String(p.property_id),
        scheduledFor: slot.at,
      })
      recordPlanned(state, slot.at, urls, caption, { propertyId: p.property_id, rent: p.price, role: 'feature' })
    }
    planned.push({ slot, ids: [p.property_id] })
  }

  return { candidates, listedIds, excludedIds, excludedLabels, dataWarnings }
}

/**
 * Withdraw unpublished campaign posts that should no longer go out: the unit
 * left the listings feed (leased), an admin put it on the exclusion list (any
 * post that shows it — lineups included), or the slot passed without
 * publishing. Withdrawn posts become REJECTED with the reason, so the queue
 * says why.
 */
async function withdrawStaleCampaignPosts(
  c: Campaign,
  listedIds: Set<number>,
  now: Date,
  excludedIds: Set<number> = new Set(),
): Promise<number> {
  const open = await prisma.socialPost.findMany({
    where: { status: { in: ['DRAFT', 'APPROVED'] }, sourceKey: { startsWith: `campaign:${c.slug}:` } },
    select: { id: true, sourceRef: true, scheduledFor: true },
  })
  const staleBefore = now.getTime() - SLOT_STALE_HOURS * 3_600_000
  let withdrawn = 0
  for (const post of open) {
    const ids = (post.sourceRef ?? '').split(',').map(Number).filter(Number.isFinite)
    const excluded = ids.some((id) => excludedIds.has(id))
    const goneUnit = ids.length === 1 && !listedIds.has(ids[0])
    const lapsed = post.scheduledFor !== null && post.scheduledFor.getTime() < staleBefore
    if (!excluded && !goneUnit && !lapsed) continue
    const res = await prisma.socialPost.updateMany({
      where: { id: post.id, status: { in: ['DRAFT', 'APPROVED'] } },
      data: {
        status: 'REJECTED',
        rejectionReason: excluded
          ? 'Withdrawn automatically: shows a unit on the /admin/social exclusion list (leased).'
          : goneUnit
            ? 'Withdrawn automatically: unit is no longer listed (leased or unpublished).'
            : 'Withdrawn automatically: its campaign slot passed without publishing.',
      },
    })
    withdrawn += res.count
  }
  return withdrawn
}

/**
 * Build candidates from every source and queue the new, compliant ones.
 *
 * While a leasing campaign is active, the campaign is the only source: it
 * fills dated Mon/Wed/Fri slots and the general sources are paused so they
 * cannot crowd the review queue.
 *
 * `kinds` restricts the run to a subset of sources — used by the admin UI to
 * regenerate one kind without touching the others.
 */
export async function generateDrafts(kinds?: SocialPostKind[]): Promise<GenerationResult> {
  const want = (k: SocialPostKind) => !kinds || kinds.includes(k)

  const now = new Date()
  const campaign = activeCampaign(now)
  const candidates: Candidate[] = []
  let withdrawn: number | undefined
  let dataWarnings: string[] | undefined

  // Admin controls from /admin/social (social_settings); defaults = legacy behaviour.
  const [schedule, captions, exclusion] = await Promise.all([loadSchedule(), loadCaptionSettings(), loadExcludedUnits()])
  let excludedUnits: string[] | undefined

  if (campaign) {
    const build = await campaignCandidates(
      campaign,
      now,
      { schedule, captions, excluded: exclusion.units },
      async (listedIds, excludedIds) => {
        withdrawn = await withdrawStaleCampaignPosts(campaign, listedIds, now, excludedIds)
      },
    )
    candidates.push(...build.candidates.filter((c) => want(c.kind)))
    dataWarnings = build.dataWarnings
    excludedUnits = build.excludedLabels
  } else {
    if (want('LISTING')) candidates.push(...(await listingCandidates(captions, exclusion.units)))
    if (want('PHOTO_FEATURE')) candidates.push(...(await photoFeatureCandidates(captions, exclusion.units)))
    candidates.push(...editorialCandidates(captions).filter((c) => want(c.kind)))
  }

  const result: GenerationResult = {
    considered: candidates.length,
    queued: 0,
    skippedDuplicate: 0,
    skippedCompliance: [],
    skippedNoMedia: 0,
    capped: false,
    ...(campaign ? { campaign: campaign.slug, withdrawn, dataWarnings, excludedUnits } : {}),
  }

  const openDrafts = await prisma.socialPost.count({ where: { status: 'DRAFT' } })
  let room = Math.max(0, maxOpenDrafts() - openDrafts)
  if (room === 0) {
    result.capped = true
    return result
  }

  for (const c of candidates) {
    if (room === 0) {
      result.capped = true
      break
    }

    const check = validateCaption(c.caption, c.hashtags)
    if (!check.ok) {
      result.skippedCompliance.push({
        sourceKey: c.sourceKey,
        reasons: check.violations.map((v) => `${v.code}${v.match ? ` (${v.match})` : ''}`),
      })
      continue
    }

    try {
      await prisma.socialPost.create({
        data: {
          kind: c.kind,
          format: c.format,
          status: 'DRAFT',
          caption: c.caption,
          hashtags: c.hashtags,
          mediaUrls: c.mediaUrls,
          altText: c.altText ?? null,
          sourceKey: c.sourceKey,
          sourceRef: c.sourceRef ?? null,
          scheduledFor: c.scheduledFor ?? null,
        },
      })
      result.queued += 1
      room -= 1
    } catch (e) {
      // Unique violation on sourceKey = already queued. Any other error is real.
      if (e instanceof Error && e.message.includes('Unique constraint')) {
        result.skippedDuplicate += 1
      } else {
        console.error(`[social] could not queue ${c.sourceKey}:`, e)
      }
    }
  }

  return result
}
