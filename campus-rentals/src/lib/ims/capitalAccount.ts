import { prisma } from '@/lib/prisma'
import {
  computeAccountMetrics,
  consolidate,
  type AccountFlows,
  type AccountMetrics,
  type CashFlow,
} from '@/lib/ims/metrics'
import { estimatePropertyValue, propertyCurrentDebt, type ValuableProperty } from '@/lib/valuation'

/**
 * Capital-account derivation — the single source of truth for an investor's
 * positions, derived live from the existing book of record (no materialized
 * tables). Used by GET /api/investors/capital-account AND by PDF statements,
 * so the portal screen and the mailed statement can never disagree.
 *
 * Sources, per property the investor touches:
 *  - Contributions: direct Investment.investmentAmount @ investmentDate, plus the
 *    investor's share of each EntityInvestment (owner contribution, dated at the
 *    entity's investment date).
 *  - Distributions: direct Distribution(userId) + EntityDistribution(userId)
 *    + WaterfallTierDistribution(userId). The portal's waterfall engine writes ONLY
 *    tier rows (never Distribution/EntityDistribution), so until 2026-11-28 every
 *    waterfall payout — e.g. the $237,948 Freret refinance (Dec 2025) — was missing
 *    from capital accounts, banking and statements. Tier rows are skipped when a
 *    Distribution/EntityDistribution already exists for the same property + day
 *    (imported data), so money is never counted twice.
 *  - Current value: the investor's share of property EQUITY —
 *      (NOI ÷ cap rate − current debt) × ownership fraction  (src/lib/valuation.ts).
 *    Until 2026-11-28 this was gross property.currentValue × ownership, which ignored
 *    the mortgage and overstated every position (and its MOIC/IRR) by the debt.
 *    Under-construction deals are carried at contributed cost (no unrealized gain)
 *    because NOI ÷ cap rate there is a stabilized projection, not a current value.
 */

export interface LedgerEntry {
  type: 'CONTRIBUTION' | 'DISTRIBUTION'
  amount: number
  date: Date
  /** Contribution source or DistributionType (RENTAL_INCOME, REFINANCE, SALE_PROCEEDS, ...). */
  category?: string
  note?: string | null
  /** Distributions only: the part that returned contributed capital vs. profit above it. */
  returnOfCapital?: number
  profit?: number
  investorId?: string
  investorName?: string
}

export interface CapitalAccountDeal {
  propertyId: string
  /** Investment or EntityInvestment id — what /investors/investments/[id] resolves. */
  linkId: string | null
  investmentDate: Date | null
  propertyName: string
  address: string | null
  dealStatus: string | null
  ownershipPercent: number
  metrics: AccountMetrics
  ledger: LedgerEntry[]
}

export interface CapitalAccountPayload {
  asOf: Date
  userId: string
  consolidated: AccountMetrics
  accounts: CapitalAccountDeal[]
}

export async function buildCapitalAccount(userId: string): Promise<CapitalAccountPayload> {
  const asOf = new Date()
  const investor = await prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } })
  const investorName = investor ? [investor.firstName, investor.lastName].filter(Boolean).join(' ') || investor.email : userId

  type Acc = {
    propertyId: string
    propertyName: string
    address: string | null
    dealStatus: string | null
    property: ValuableProperty
    linkId: string | null
    ownershipFraction: number
    contributions: CashFlow[]
    distributions: CashFlow[]
  }
  const byProperty = new Map<string, Acc>()
  const ensure = (p: {
    id: string
    name: string
    address: string | null
    dealStatus: string | null
    currentValue: unknown
  } & ValuableProperty): Acc => {
    let a = byProperty.get(p.id)
    if (!a) {
      a = {
        propertyId: p.id,
        propertyName: p.name,
        address: p.address,
        dealStatus: p.dealStatus,
        property: p,
        linkId: null,
        ownershipFraction: 0,
        contributions: [],
        distributions: [],
      }
      byProperty.set(p.id, a)
    }
    return a
  }

  // Entity-held positions first (source of truth when an LLC owns the deal).
  // Prefer per-deal EntityInvestmentOwner rows when present; otherwise fall back to
  // global EntityOwner × each EntityInvestment (legacy path).
  const dealOwnerRows = await prisma.entityInvestmentOwner.findMany({
    where: { userId },
    include: { entityInvestment: { include: { property: true } } },
  })
  const dealCoveredInvestmentIds = new Set<string>()
  const entityCoveredPropertyIds = new Set<string>()
  for (const row of dealOwnerRows) {
    const ei = row.entityInvestment
    if (!ei?.property) continue
    dealCoveredInvestmentIds.add(ei.id)
    entityCoveredPropertyIds.add(ei.property.id)
    const a = ensure(ei.property)
    a.linkId ??= ei.id
    a.ownershipFraction += Number(row.ownershipPercentage ?? 0) / 100
    const amount = Number(row.investmentAmount ?? 0)
    if (amount > 0) {
      a.contributions.push({ amount, date: ei.investmentDate ?? ei.createdAt, category: 'DEAL_OWNERSHIP' })
    }
  }

  // Look-through: deals owned by an LLC that THIS investor owns part of
  // (e.g. Campus Rentals LLC holds 66.67% of 7313-15 Freret via Campus Rentals 2 LLC).
  // Previously these positions were invisible on the investor's capital account.
  const myEntityStakes = await prisma.entityOwner.findMany({
    where: { userId, isActive: true },
    select: { entityId: true, ownershipPercentage: true },
  })
  if (myEntityStakes.length) {
    const stakeByEntity = new Map(myEntityStakes.map((st) => [st.entityId, Number(st.ownershipPercentage ?? 0) / 100]))
    const nestedRows = await prisma.entityInvestmentOwner.findMany({
      where: { investorEntityId: { in: Array.from(stakeByEntity.keys()) } },
      include: { entityInvestment: { include: { property: true } } },
    })
    for (const row of nestedRows) {
      const ei = row.entityInvestment
      if (!ei?.property || !row.investorEntityId) continue
      const stake = stakeByEntity.get(row.investorEntityId) ?? 0
      if (stake <= 0) continue
      dealCoveredInvestmentIds.add(ei.id)
      entityCoveredPropertyIds.add(ei.property.id)
      const a = ensure(ei.property)
      a.linkId ??= ei.id
      a.ownershipFraction += (Number(row.ownershipPercentage ?? 0) / 100) * stake
      // Per-member contribution from the row's breakdown when recorded, else pro rata.
      const items = Array.isArray(row.breakdown) ? (row.breakdown as any[]) : []
      const mine = items.find((it) => it && String(it.id ?? '') === userId)
      const amount = mine ? Number(mine.amount ?? 0) : Number(row.investmentAmount ?? 0) * stake
      if (amount > 0) a.contributions.push({ amount, date: ei.investmentDate ?? ei.createdAt, category: 'VIA_ENTITY' })
    }
  }

  const ownerStakes = await prisma.entityOwner.findMany({
    where: { userId },
    include: {
      entity: { include: { entityInvestments: { include: { property: true } } } },
    },
  })
  for (const stake of ownerStakes) {
    const ownerPct = Number(stake.ownershipPercentage ?? 0) / 100
    const ownerContribution = Number(stake.investmentAmount ?? 0)
    const entityInvs = (stake.entity?.entityInvestments ?? []).filter(
      (ei) => !dealCoveredInvestmentIds.has(ei.id)
    )
    const totalEntityInvested = entityInvs.reduce((s, ei) => s + Number(ei.investmentAmount ?? 0), 0)
    for (const ei of entityInvs) {
      if (!ei.property) continue
      entityCoveredPropertyIds.add(ei.property.id)
      const a = ensure(ei.property)
      a.linkId ??= ei.id
      a.ownershipFraction += ownerPct * (Number(ei.ownershipPercentage ?? 0) / 100)
      const share =
        totalEntityInvested > 0
          ? (Number(ei.investmentAmount ?? 0) / totalEntityInvested) * ownerContribution
          : ownerContribution / Math.max(entityInvs.length, 1)
      if (share > 0) {
        a.contributions.push({ amount: share, date: ei.investmentDate ?? ei.createdAt, category: 'ENTITY_MEMBER' })
      }
    }
  }

  // Direct investments — skip properties already covered by entity ownership so
  // legacy 100% "direct" rows don't double-count with deal/entity owners.
  const directInvestments = await prisma.investment.findMany({
    where: { userId },
    include: { property: true, distributions: true },
  })
  for (const inv of directInvestments) {
    if (!inv.property) continue
    if (entityCoveredPropertyIds.has(inv.property.id)) {
      // Still attribute personal distribution rows tied to the direct investment.
      const a = ensure(inv.property)
      for (const d of inv.distributions) {
        a.distributions.push({ amount: Number(d.amount), date: d.distributionDate, category: d.distributionType, note: d.description })
      }
      continue
    }
    const a = ensure(inv.property)
    a.linkId ??= inv.id
    a.ownershipFraction += Number(inv.ownershipPercentage ?? 0) / 100
    if (inv.investmentAmount != null) {
      a.contributions.push({
        category: 'DIRECT',
        amount: Number(inv.investmentAmount),
        date: inv.investmentDate ?? inv.createdAt,
      })
    }
    for (const d of inv.distributions) {
      a.distributions.push({ amount: Number(d.amount), date: d.distributionDate, category: d.distributionType, note: d.description })
    }
  }

  // 3) Entity distributions paid to this investor
  const entityDistributions = await prisma.entityDistribution.findMany({
    where: { userId },
    include: { entityInvestment: { include: { property: true } } },
  })
  for (const ed of entityDistributions) {
    const property = ed.entityInvestment?.property
    if (!property) continue
    const a = ensure(property)
    a.distributions.push({ amount: Number(ed.amount), date: ed.distributionDate, category: ed.distributionType, note: ed.description })
  }

  // Batch-load active loans for every property in the account (one query).
  const propertyIds = Array.from(byProperty.keys())
  const loans = propertyIds.length
    ? await prisma.propertyLoan.findMany({ where: { propertyId: { in: propertyIds }, isActive: true } })
    : []
  const loansByProperty = new Map<string, typeof loans>()
  for (const l of loans) {
    const list = loansByProperty.get(l.propertyId) || []
    list.push(l)
    loansByProperty.set(l.propertyId, list)
  }

  // 4) Waterfall tier payouts to this investor (the only rows the portal's waterfall writes).
  const dayKey = (propertyId: string, d: Date) => `${propertyId}|${new Date(d).toISOString().slice(0, 10)}`
  const recordedDays = new Set<string>()
  for (const a of byProperty.values()) {
    for (const d of a.distributions) recordedDays.add(dayKey(a.propertyId, d.date))
  }
  const tierPayouts = await prisma.waterfallTierDistribution.findMany({
    where: { userId },
    include: { waterfallTier: { include: { waterfallStructure: { include: { property: true } } } } },
  })
  for (const t of tierPayouts) {
    const property = t.waterfallTier?.waterfallStructure?.property
    if (!property) continue
    if (recordedDays.has(dayKey(property.id, t.distributionDate))) continue
    const a = ensure(property)
    a.distributions.push({ amount: Number(t.distributionAmount), date: t.distributionDate, category: 'WATERFALL' })
  }

  const accountFlows: AccountFlows[] = []
  const accounts: CapitalAccountDeal[] = Array.from(byProperty.values()).map((a) => {
    const flows: AccountFlows = {
      contributions: a.contributions,
      distributions: a.distributions,
      currentValue: positionValue(a, loansByProperty.get(a.propertyId) || []),
      asOf,
    }
    accountFlows.push(flows)
    const metrics = computeAccountMetrics(flows)
    // Split each distribution into return of capital vs. profit: walking the deal's
    // cash flows in date order, distributions repay contributed capital first.
    const chrono = [
      ...a.contributions.map((c) => ({ type: 'CONTRIBUTION' as const, amount: c.amount, date: c.date, category: c.category, note: c.note })),
      ...a.distributions.map((d) => ({ type: 'DISTRIBUTION' as const, amount: d.amount, date: d.date, category: d.category, note: d.note })),
    ].sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime() || (x.type === 'CONTRIBUTION' ? -1 : 1))
    let unreturned = 0
    const ledger: LedgerEntry[] = chrono
      .map((e) => {
        if (e.type === 'CONTRIBUTION') {
          unreturned += e.amount
          return { ...e, investorId: userId, investorName: investorName }
        }
        const roc = Math.min(e.amount, Math.max(unreturned, 0))
        unreturned -= roc
        return { ...e, returnOfCapital: roc, profit: e.amount - roc, investorId: userId, investorName: investorName }
      })
      .sort((x, y) => new Date(y.date).getTime() - new Date(x.date).getTime())
    const firstContribution = a.contributions.reduce<Date | null>(
      (d, c) => (!d || c.date < d ? c.date : d),
      null
    )
    return {
      propertyId: a.propertyId,
      linkId: a.linkId,
      investmentDate: firstContribution,
      propertyName: a.propertyName,
      address: a.address,
      dealStatus: a.dealStatus,
      ownershipPercent: Math.round(a.ownershipFraction * 10000) / 100,
      metrics,
      ledger,
    }
  })

  const consolidated = consolidate(accountFlows)
  return { asOf, userId, consolidated, accounts }
}


/** Investor's share of property equity; under-construction deals held at cost. */
function positionValue(
  a: { property: ValuableProperty; dealStatus: string | null; ownershipFraction: number; contributions: CashFlow[] },
  loans: Parameters<typeof propertyCurrentDebt>[1]
): number {
  if (a.dealStatus === 'UNDER_CONSTRUCTION') {
    return a.contributions.reduce((s, c) => s + c.amount, 0)
  }
  const fraction = Math.min(Math.max(a.ownershipFraction, 0), 1)
  const equity = Math.max(estimatePropertyValue(a.property) - propertyCurrentDebt(a.property, loans), 0)
  return equity * fraction
}

/**
 * Firm-wide view for admins: every investor's capital account merged per property.
 * Admin users usually hold no personal positions, so the per-user engine gave them
 * an empty Portfolio / Performance / Analytics / Properties screen. Summing every
 * natural-person investor's look-through account reproduces total investor capital
 * per deal on the same basis (contributions, distributions, equity value, XIRR).
 */
export async function buildFirmCapitalAccount(): Promise<CapitalAccountPayload> {
  const asOf = new Date()
  const [direct, eio, eo] = await Promise.all([
    prisma.investment.findMany({ select: { userId: true } }),
    prisma.entityInvestmentOwner.findMany({ where: { userId: { not: null } }, select: { userId: true } }),
    prisma.entityOwner.findMany({ where: { userId: { not: null } }, select: { userId: true } }),
  ])
  const userIds = Array.from(
    new Set([...direct, ...eio, ...eo].map((r: any) => r.userId).filter(Boolean) as string[])
  )
  const payloads = await Promise.all(userIds.map((id) => buildCapitalAccount(id)))

  type Merge = { deal: CapitalAccountDeal; flows: AccountFlows }
  const byProperty = new Map<string, Merge>()
  for (const p of payloads) {
    for (const acc of p.accounts) {
      const contributions = acc.ledger.filter((l) => l.type === 'CONTRIBUTION').map((l) => ({ amount: l.amount, date: new Date(l.date), category: l.category, note: l.note }))
      const distributions = acc.ledger.filter((l) => l.type === 'DISTRIBUTION').map((l) => ({ amount: l.amount, date: new Date(l.date), category: l.category, note: l.note }))
      const existing = byProperty.get(acc.propertyId)
      if (!existing) {
        byProperty.set(acc.propertyId, {
          deal: { ...acc, ledger: [...acc.ledger] },
          flows: { contributions, distributions, currentValue: acc.metrics.currentValue, asOf },
        })
      } else {
        existing.flows.contributions.push(...contributions)
        existing.flows.distributions.push(...distributions)
        existing.flows.currentValue += acc.metrics.currentValue
        existing.deal.ledger.push(...acc.ledger)
        existing.deal.ownershipPercent = Math.round((existing.deal.ownershipPercent + acc.ownershipPercent) * 100) / 100
        if (acc.investmentDate && (!existing.deal.investmentDate || acc.investmentDate < existing.deal.investmentDate)) {
          existing.deal.investmentDate = acc.investmentDate
        }
      }
    }
  }
  const accountFlows: AccountFlows[] = []
  const accounts = Array.from(byProperty.values()).map(({ deal, flows }) => {
    accountFlows.push(flows)
    return {
      ...deal,
      ledger: deal.ledger.sort((x, y) => new Date(y.date).getTime() - new Date(x.date).getTime()),
      metrics: computeAccountMetrics(flows),
    }
  })
  return { asOf, userId: 'FIRM', consolidated: consolidate(accountFlows), accounts }
}
