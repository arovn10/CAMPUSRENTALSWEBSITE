'use client'

import { num, estimatePropertyValue } from '@/lib/valuation'
import { computeAccountMetrics } from '@/lib/ims/metrics'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  ChartBarIcon,
  DocumentTextIcon,
  CurrencyDollarIcon,
  BellIcon,
  ArrowTrendingUpIcon,
  BanknotesIcon,
  XMarkIcon,
  ArrowUpRightIcon
} from '@heroicons/react/24/outline'

interface Investment {
  id: string
  name?: string
  propertyName?: string
  propertyAddress: string
  propertyCity?: string
  propertyState?: string
  totalInvestment?: number
  investorId?: string
  investorEmail?: string
  investmentAmount: number
  ownershipPercentage: number
  startDate?: string
  expectedReturn?: number
  status: 'ACTIVE' | 'PENDING' | 'COMPLETED' | 'SOLD'
  distributions?: Distribution[]
  currentValue?: number
  totalReturn?: number
  irr?: number
  investmentType?: 'DIRECT' | 'ENTITY'
  entityName?: string
  entityType?: string
  bedrooms?: number
  bathrooms?: number
  squareFeet?: number
  acquisitionDate?: string
  monthlyRent?: number
  capRate?: number
  dealStatus?: 'STABILIZED' | 'UNDER_CONSTRUCTION' | 'UNDER_CONTRACT' | 'SOLD'
  fundingStatus?: 'FUNDED' | 'FUNDING'
  estimatedCurrentDebt?: number
  estimatedMonthlyDebtService?: number
  // Optional nested property details for NOI calculations
  property?: {
    monthlyRent?: number
    otherIncome?: number
    annualExpenses?: number
    capRate?: number
    totalCost?: number
    acquisitionPrice?: number
    constructionCost?: number
    currentValue?: number
  }
  totalOriginalDebt?: number
  totalProjectCost?: number
}

interface Distribution {
  id: string
  investmentId: string
  amount: number
  date: string
  type: 'RENTAL' | 'SALE' | 'REFINANCE' | 'INSURANCE_SETTLEMENT' | 'OTHER'
}

interface ActivityEntry {
  id: string
  type: 'CONTRIBUTION' | 'DISTRIBUTION'
  amount: number
  date: string
  propertyName: string
}

interface User {
  id: string
  email: string
  firstName: string
  lastName: string
  role: 'ADMIN' | 'INVESTOR' | 'MANAGER'
  company?: string
  phone?: string
  createdAt: string
  lastLogin: string
}

interface DashboardStats {
  totalInvested: number
  currentValue: number
  projectedValue: number
  totalEquity?: number
  totalEquityToday?: number
  totalEquityProjected?: number
  totalReturn: number
  totalIrr: number
  activeInvestments: number
  totalDistributions: number
  pendingDistributions: number
  documentsCount: number
  unreadNotifications: number
  totalProperties: number
  totalSquareFeet: number
  averageIRR: number
  monthlyRevenue: number
  monthlyDebtServiceAndCondoFees: number
  monthlyNOIBeforeDebt: number
  monthlyNOIAfterDebt: number
  yearlyNOIBeforeDebt: number
  yearlyNOIAfterDebt: number
  totalProjectCost: number
}

export default function InvestorDashboard() {
  const router = useRouter()
  const [currentUser, setCurrentUser] = useState<User | null>(null)
  const [investments, setInvestments] = useState<Investment[]>([])
  const [stats, setStats] = useState<DashboardStats>({
    totalInvested: 0,
    currentValue: 0,
    projectedValue: 0,
    totalEquity: 0,
    totalEquityToday: 0,
    totalEquityProjected: 0,
    totalReturn: 0,
    totalIrr: 0,
    activeInvestments: 0,
    totalDistributions: 0,
    pendingDistributions: 0,
    documentsCount: 0,
    unreadNotifications: 0,
    totalProperties: 0,
    totalSquareFeet: 0,
    averageIRR: 0,
    monthlyRevenue: 0,
    monthlyDebtServiceAndCondoFees: 0,
    monthlyNOIBeforeDebt: 0,
    monthlyNOIAfterDebt: 0,
    yearlyNOIBeforeDebt: 0,
    yearlyNOIAfterDebt: 0,
    totalProjectCost: 0
  })
  const [loading, setLoading] = useState(true)
  const [recentActivity, setRecentActivity] = useState<ActivityEntry[]>([])
  // Headline numbers come from the capital-account engine so Overview, Banking and
  // Capital Account always agree (contributions, distributions, equity value, XIRR).
  const [ledgerTotals, setLedgerTotals] = useState<{ contributed: number; distributed: number; unreturned: number; value: number; irr: number | null } | null>(null)
  const [showInvestedBreakdown, setShowInvestedBreakdown] = useState(false)
  const [investedBreakdown, setInvestedBreakdown] = useState<{ property: string; amount: number }[]>([])
  // Legacy: keep a single "overview" view so any stray reference to activeView (e.g. from sessionStorage or links) does not throw
  const activeView = 'overview'

  useEffect(() => {
    const user = sessionStorage.getItem('currentUser')
    if (user) {
      const userData = JSON.parse(user)
      setCurrentUser(userData)
      
      // Restore active tab from sessionStorage if available
      fetchDashboardData(userData)
    } else {
      router.push('/investors/login')
    }
  }, [router])

  // Recent activity feed — latest ledger entries from the capital account
  // (same source of truth as /investors/banking). Additive; independent of the
  // existing dashboard data flow.
  useEffect(() => {
    const token = sessionStorage.getItem('authToken') || sessionStorage.getItem('token')
    if (!token) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/investors/capital-account', {
          headers: { Authorization: `Bearer ${token}` }
        })
        if (!res.ok) return
        const data = await res.json()
        const entries: ActivityEntry[] = (data.accounts ?? []).flatMap((a: any) =>
          (a.ledger ?? []).map((e: any, i: number) => ({
            id: `${a.propertyId}-${e.type}-${e.date}-${i}`,
            type: e.type,
            amount: e.amount ?? 0,
            date: e.date,
            propertyName: a.propertyName ?? '—'
          }))
        )
        entries.sort((x, y) => new Date(y.date).getTime() - new Date(x.date).getTime())
        if (!cancelled) setRecentActivity(entries.slice(0, 6))
        const c = data.consolidated
        if (c && !cancelled) {
          setLedgerTotals({
            contributed: Number(c.totalContributed ?? 0),
            distributed: Number(c.totalDistributed ?? 0),
            unreturned: Number(c.unreturnedCapital ?? 0),
            value: Number(c.currentValue ?? 0),
            irr: c.irr != null ? Number(c.irr) * 100 : null,
          })
        }
      } catch {
        // Non-fatal — the feed simply stays hidden
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const fetchDashboardData = async (user: User) => {
    try {
      setLoading(true)
      
      const token = sessionStorage.getItem('authToken') || user.email
      const investmentsResponse = await fetch('/api/investors/properties', {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      })
      
      if (investmentsResponse.ok) {
        const investmentsData = await investmentsResponse.json()
        try {
          // High-signal client-side logs to compare with server logs
          console.log('[DASHBOARD] Raw API investments', {
            role: user.role,
            count: investmentsData.length,
            totalAmount: investmentsData.reduce((s: number, i: any) => s + (i.investmentAmount || 0), 0),
            sample: investmentsData.slice(0, 3).map((i: any) => ({ property: i.propertyName, type: i.investmentType, amount: i.investmentAmount }))
          })
        } catch {}
        // For investors, if they're auto-filtered, we need to recalculate stats
        // But first, just calculate with all returned investments (API already filters for investors)
        // The useEffect will handle the person filter recalculation
        if (user.role === 'INVESTOR') {
          // For investors, the API already filters to their investments
          // Extract individual amounts from entity owners (for overview stats calculation)
          // NOTE: We do NOT scale property values here - scaling only applies to Analytics table
          const investorName = `${user.firstName || ''} ${user.lastName || ''}`.trim()
          const investorInvestments = investmentsData.map((inv: any) => {
            if (inv.investmentType === 'ENTITY' && inv.entityOwners && Array.isArray(inv.entityOwners)) {
              // Find the owner that matches this investor (case-insensitive)
              const targetNameLower = investorName.toLowerCase()
              const investorId = user.id
              
              // First, try to find direct owner match
              let matchingOwner = inv.entityOwners.find((owner: any) => {
                const ownerId = owner.userId || null
                const ownerName = (owner.userName || '').trim()
                return (
                  (ownerId && investorId && String(ownerId) === String(investorId)) ||
                  (ownerName.toLowerCase() === targetNameLower)
                )
              })
              
              if (matchingOwner && matchingOwner.investmentAmount) {
                // Direct owner match found
                return {
                  ...inv,
                  investmentAmount: parseFloat(matchingOwner.investmentAmount) || 0,
                  entityOwners: inv.entityOwners // Preserve for filtering
                }
              }
              
              // If no direct match, check if investor is nested in an entity owner's breakdown
              // (e.g., Campus Rentals LLC inside Campus Rentals 2 LLC)
              const entityOwnerWithBreakdown = inv.entityOwners.find((owner: any) => {
                return !!owner.investorEntityId && Array.isArray(owner.breakdown) && owner.breakdown.length > 0
              })
              
              if (entityOwnerWithBreakdown && Array.isArray(entityOwnerWithBreakdown.breakdown)) {
                // Search breakdown array for the investor
                const breakdownMatch = entityOwnerWithBreakdown.breakdown.find((item: any) => {
                  const itemId = item.id || null
                  const itemLabel = (item.label || '').trim().toLowerCase()
                  return (
                    (itemId && investorId && String(itemId) === String(investorId)) ||
                    (itemLabel === targetNameLower)
                  )
                })
                
                if (breakdownMatch && breakdownMatch.amount) {
                  // Found investor in nested entity breakdown
                  return {
                    ...inv,
                    investmentAmount: parseFloat(breakdownMatch.amount) || 0,
                    entityOwners: inv.entityOwners // Preserve for filtering
                  }
                }
              }
              
              // If no match found (direct or nested), use API's calculated amount (API already handles nested entities correctly)
              // Only set to 0 if API also returned 0
              return {
                ...inv,
                investmentAmount: inv.investmentAmount || 0, // Preserve API's calculated amount
                entityOwners: inv.entityOwners // Preserve for filtering
              }
            }
            // For direct investments, add investorName field for filtering
            return {
              ...inv,
              investorName: inv.user ? `${inv.user.firstName || ''} ${inv.user.lastName || ''}`.trim() : investorName
            }
          })
          
          // CRITICAL: Set investments state with processed data that has entityOwners preserved
          setInvestments(investorInvestments)
          
          // Debug: Log raw API response to see what entityOwners data we're getting
          const entityInvestmentsFromAPI = investmentsData.filter((inv: any) => inv.investmentType === 'ENTITY')
          console.log('Investor stats calculation:', {
            investorName,
            totalInvestments: investmentsData.length,
            entityInvestmentsCount: entityInvestmentsFromAPI.length,
            processedInvestments: investorInvestments.length,
            totalInvested: investorInvestments.reduce((sum: number, inv: any) => sum + (inv.investmentAmount || 0), 0),
            rawAPISample: investmentsData[0] ? {
              property: investmentsData[0].propertyName,
              type: investmentsData[0].investmentType,
              hasEntityOwners: !!(investmentsData[0] as any).entityOwners,
              entityOwnersCount: (investmentsData[0] as any).entityOwners?.length || 0,
              entityOwnerNames: (investmentsData[0] as any).entityOwners?.map((o: any) => o.userName) || []
            } : null,
            processedSample: investorInvestments[0] ? {
              property: investorInvestments[0].propertyName,
              amount: investorInvestments[0].investmentAmount,
              type: investorInvestments[0].investmentType,
              hasEntityOwners: !!(investorInvestments[0] as any).entityOwners,
              entityOwnersCount: (investorInvestments[0] as any).entityOwners?.length || 0,
              entityOwners: (investorInvestments[0] as any).entityOwners?.map((o: any) => ({
                name: o.userName,
                amount: o.investmentAmount
              })) || [],
              investorName: (investorInvestments[0] as any).investorName
            } : null,
            sampleEntityInvestment: investorInvestments.find((inv: any) => inv.investmentType === 'ENTITY') ? {
              property: investorInvestments.find((inv: any) => inv.investmentType === 'ENTITY')?.propertyName,
              hasEntityOwners: !!(investorInvestments.find((inv: any) => inv.investmentType === 'ENTITY') as any)?.entityOwners,
              entityOwnersCount: (investorInvestments.find((inv: any) => inv.investmentType === 'ENTITY') as any)?.entityOwners?.length || 0,
              entityOwnerNames: (investorInvestments.find((inv: any) => inv.investmentType === 'ENTITY') as any)?.entityOwners?.map((o: any) => o.userName) || []
            } : null
          })
          
          calculateStats(investorInvestments)
        } else {
          setInvestments(investmentsData || [])
          calculateStats(investmentsData || [])
        }
      }
    } catch (error) {
      // Silent error handling for smooth UX
    } finally {
      setLoading(false)
    }
  }

  const calculateStats = (investmentData: Investment[]) => {
    // Exclude UNDER_CONSTRUCTION for equity and project cost metrics
    const notUnderConstruction = investmentData.filter(inv => inv.dealStatus !== 'UNDER_CONSTRUCTION')
    const irrIncluded = notUnderConstruction

    // Overview: Total Invested = sum of investments for FUNDED deals (any status)
    const totalInvestedOverview = investmentData
      .filter(inv => inv.fundingStatus === 'FUNDED')
      .reduce((sum, inv) => sum + (inv.investmentAmount ?? 0), 0)
    // Helpers to estimate value from NOI calculator
    // Money fields arrive as strings (Prisma Decimal → JSON). The old inline version added
    // them as strings ("12400" + "0" = "124000"), inflating Current Value ~10× ($124M vs ~$9.7M).
    const estimateValue = (inv: Investment) =>
      inv.property ? estimatePropertyValue(inv.property) : num(inv.currentValue)
    // Current value: sum of estimated values for active (stabilized) properties
    const currentValue = investmentData
      .filter(inv => inv.dealStatus === 'STABILIZED')
      .reduce((sum: number, inv: Investment) => sum + estimateValue(inv), 0)
    // Projected value: sum for all not SOLD projects (includes under construction)
    const projectedValue = investmentData
      .filter(inv => inv.dealStatus !== 'SOLD')
      .reduce((sum: number, inv: Investment) => sum + estimateValue(inv), 0)
    // Total current value (all FUNDED) for return calc: same formula as API (currentValue + distributions - invested)
    const fundedForReturn = investmentData.filter(inv => inv.fundingStatus === 'FUNDED')
    const totalCurrentValueAll = fundedForReturn.reduce((sum: number, inv: Investment) => {
      // Equity basis (value − debt, entity share), computed server-side in /api/investors/properties.
      const val = (inv as any).equityValue ?? estimateValue(inv)
      return sum + num(val)
    }, 0)
    // Totals for FUNDED
    const totalFundedDebt = investmentData
      .filter(inv => inv.fundingStatus === 'FUNDED')
      .reduce((sum, inv) => sum + (inv.estimatedCurrentDebt ?? 0), 0)
    const totalFundedAndStabilizedDebt = investmentData
      .filter(inv => inv.fundingStatus === 'FUNDED' && inv.dealStatus === 'STABILIZED')
      .reduce((sum, inv) => sum + (inv.estimatedCurrentDebt ?? 0), 0)
    const totalInvestedFundedAndStabilized = investmentData
      .filter(inv => inv.fundingStatus === 'FUNDED' && inv.dealStatus === 'STABILIZED')
      .reduce((sum, inv) => sum + (inv.investmentAmount ?? 0), 0)

    // Equity (Today): currentValue (stabilized) - invested (FUNDED & STABILIZED) - current debt (FUNDED & STABILIZED)
    const totalEquityToday = currentValue - totalInvestedFundedAndStabilized - totalFundedAndStabilizedDebt
    // Equity (Projected): projectedValue (all non-sold) - invested (FUNDED) - current debt (FUNDED)
    const totalEquityProjected = projectedValue - totalInvestedOverview - totalFundedDebt
    const totalEquity = totalEquityToday

    const totalDistributions = investmentData.reduce((sum, inv) =>
      sum + (inv.distributions?.reduce((distSum, dist) => distSum + num(dist.amount), 0) ?? 0) + num((inv as any).waterfallDistributed), 0
    )
    // Total return = current value + distributions - invested (consistent with API and reports)
    const totalReturn = totalCurrentValueAll + totalDistributions - totalInvestedOverview
    const activeInvestments = investmentData.filter(inv => inv.status === 'ACTIVE').length
    // Portfolio IRR: ONE XIRR over every deal's dated contributions, distributions and
    // today's equity value (same method as capital accounts / statements). A capital-weighted
    // average of per-deal IRRs is distorted by small-equity outliers (e.g. Freret, whose
    // capital was fully returned in the Dec 2025 refinance). Under construction excluded.
    const pooled = irrIncluded.filter(inv => (inv as any).cashFlows && num(inv.investmentAmount) > 0)
    const pooledMetrics = pooled.length > 0
      ? computeAccountMetrics({
          contributions: pooled.flatMap(inv => (inv as any).cashFlows.contributions.map((c: any) => ({ amount: num(c.amount), date: new Date(c.date) }))),
          distributions: pooled.flatMap(inv => (inv as any).cashFlows.distributions.map((d: any) => ({ amount: num(d.amount), date: new Date(d.date) }))),
          currentValue: pooled.reduce((s, inv) => s + num((inv as any).equityValue), 0),
          asOf: new Date(),
        })
      : null
    const averageIRR = pooledMetrics?.irr != null ? pooledMetrics.irr * 100 : 0
    const totalProperties = investmentData.length
    const totalSquareFeet = investmentData.reduce((sum, inv) => sum + (inv.squareFeet || 0), 0)

    // Filter for stabilized, funded properties only (used for revenue/NOI calculations)
    const stabilizedFunded = investmentData.filter(inv => inv.dealStatus === 'STABILIZED' && inv.fundingStatus === 'FUNDED')

    // Monthly Revenue (from stabilized, funded properties only) - sum of rent + other income
    const monthlyRevenue = stabilizedFunded.reduce((sum: number, inv: Investment) => {
      const rent = num(inv.property?.monthlyRent)
      const other = num(inv.property?.otherIncome)
      return sum + (rent + other)
    }, 0)

    // Monthly Debt Service and Condo Fees (from stabilized, funded properties only)
    const monthlyDebtServiceAndCondoFees = stabilizedFunded.reduce((sum: number, inv: Investment) => {
      const debtSvc = inv.estimatedMonthlyDebtService || 0
      // TODO: Add condo fees if available in property data
      return sum + debtSvc
    }, 0)

    // NOI aggregates (from stabilized, funded properties only)
    // Monthly NOI Before Debt = Revenue (rent + other income) - Operating Expenses
    const monthlyNOIBeforeDebt = stabilizedFunded.reduce((sum: number, inv: Investment) => {
      const rent = num(inv.property?.monthlyRent)
      const other = num(inv.property?.otherIncome)
      const annualExp = num(inv.property?.annualExpenses)
      const monthlyExp = annualExp / 12
      return sum + Math.max((rent + other) - monthlyExp, 0)
    }, 0)

    // Monthly NOI After Debt = Monthly NOI Before Debt - Monthly Debt Service
    const monthlyNOIAfterDebt = monthlyNOIBeforeDebt - monthlyDebtServiceAndCondoFees

    const yearlyNOIBeforeDebt = monthlyNOIBeforeDebt * 12
    const yearlyNOIAfterDebt = monthlyNOIAfterDebt * 12

    // Total Original Debt (FUNDED + STABILIZED)
    const totalOriginalDebtFundedStabilized = investmentData
      .filter(inv => inv.fundingStatus === 'FUNDED' && inv.dealStatus === 'STABILIZED')
      .reduce((sum, inv) => sum + (inv.totalOriginalDebt || 0), 0)

    // Total Project Cost (current) = Total Original Debt (FUNDED+STABILIZED) + Total Equity Today
    const totalProjectCost = totalOriginalDebtFundedStabilized + totalEquityToday
    const portfolioYieldOnCost = totalProjectCost > 0 ? (yearlyNOIBeforeDebt / totalProjectCost) * 100 : 0

    setStats({
      totalInvested: totalInvestedOverview,
      currentValue,
      projectedValue,
      totalEquity,
      totalEquityToday,
      totalEquityProjected,
      totalReturn,
      totalIrr: averageIRR,
      activeInvestments,
      totalDistributions,
      pendingDistributions: 0,
      documentsCount: 0,
      unreadNotifications: 0,
      totalProperties,
      totalSquareFeet,
      averageIRR,
      monthlyRevenue,
      monthlyDebtServiceAndCondoFees,
      monthlyNOIBeforeDebt,
      monthlyNOIAfterDebt,
      yearlyNOIBeforeDebt,
      yearlyNOIAfterDebt,
      totalProjectCost
    })
  }

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount)
  }

  const formatPercentage = (value: number) => {
    return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-ink-50 flex items-center justify-center">
        <div className="text-center">
          <div className="relative">
            <div className="h-16 w-16 rounded-full border-4 border-ink-100"></div>
            <div className="absolute top-0 left-0 h-16 w-16 rounded-full border-4 border-accent border-t-transparent animate-spin"></div>
          </div>
          <p className="mt-6 text-ink-600 font-medium">Loading your portfolio...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-ink-50" style={{ fontFamily: 'var(--font-sans)' }}>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <header className="mb-10 sm:mb-12">
          <h1 className="text-2xl sm:text-3xl font-semibold text-ink-900 tracking-tight">Overview</h1>
          <p className="mt-1 text-[15px] text-ink-500">Your portfolio at a glance</p>
        </header>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5 mb-10">
          <div
            role="button"
            tabIndex={0}
            onClick={() => router.push('/investors/cash-flows?view=contributions')}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).click()}
            className="bg-white rounded-2xl p-5 sm:p-6 shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all cursor-pointer"
          >
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 bg-accent/10 rounded-xl">
                <CurrencyDollarIcon className="h-5 w-5 text-accent" />
              </div>
              <span className="text-xs font-medium uppercase tracking-[0.15em] text-ink-500">Total Invested</span>
            </div>
            <p className="text-2xl sm:text-3xl font-semibold text-ink-900">{formatCurrency(ledgerTotals ? ledgerTotals.contributed : stats.totalInvested)}</p>
            <p className="text-sm text-ink-500 font-medium mt-1">
              {formatCurrency(ledgerTotals ? ledgerTotals.unreturned : investments
                .filter(inv => inv.fundingStatus === 'FUNDED')
                .reduce((s, inv) => s + Math.max(num(inv.investmentAmount) - num((inv as any).capitalReturned), 0), 0))} not yet returned
            </p>
          </div>

          <div role="button" tabIndex={0} onClick={() => router.push('/investors/properties')} onKeyDown={(e) => e.key === 'Enter' && router.push('/investors/properties')} className="bg-white rounded-2xl p-5 sm:p-6 shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all cursor-pointer">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 bg-accent/10 rounded-xl">
                <ChartBarIcon className="h-5 w-5 text-accent" />
              </div>
              <span className="text-xs font-medium uppercase tracking-[0.15em] text-ink-500">Current Value</span>
            </div>
            <p className="text-2xl sm:text-3xl font-semibold text-ink-900">{formatCurrency(ledgerTotals ? ledgerTotals.value : stats.currentValue)}</p>
            <p className="text-sm text-ink-500 font-medium mt-1">{ledgerTotals ? 'Equity value (after debt)' : 'Stabilized portfolio'}</p>
          </div>

          <div role="button" tabIndex={0} onClick={() => router.push('/investors/cash-flows?view=distributions')} onKeyDown={(e) => e.key === 'Enter' && router.push('/investors/cash-flows?view=distributions')} className="bg-white rounded-2xl p-5 sm:p-6 shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all cursor-pointer">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 bg-accent/10 rounded-xl">
                <BanknotesIcon className="h-5 w-5 text-accent" />
              </div>
              <span className="text-xs font-medium uppercase tracking-[0.15em] text-ink-500">Distributions</span>
            </div>
            <p className="text-2xl sm:text-3xl font-semibold text-ink-900">{formatCurrency(ledgerTotals ? ledgerTotals.distributed : stats.totalDistributions)}</p>
            <p className="text-sm text-ink-500 font-medium mt-1">Cash received</p>
          </div>

          <div role="button" tabIndex={0} onClick={() => router.push('/investors/analytics')} onKeyDown={(e) => e.key === 'Enter' && router.push('/investors/analytics')} className="bg-white rounded-2xl p-5 sm:p-6 shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all cursor-pointer">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2 bg-accent/10 rounded-xl">
                <ArrowTrendingUpIcon className="h-5 w-5 text-accent" />
              </div>
              <span className="text-xs font-medium uppercase tracking-[0.15em] text-ink-500">{ledgerTotals ? 'Portfolio IRR' : 'Average IRR'}</span>
            </div>
            <p className="text-2xl sm:text-3xl font-semibold text-ink-900">{formatPercentage(ledgerTotals && ledgerTotals.irr != null ? ledgerTotals.irr : stats.averageIRR)}</p>
            <p className="text-sm text-ink-500 font-medium mt-1">{ledgerTotals ? 'XIRR on actual cash flows' : 'Performance'}</p>
          </div>
        </div>

        {recentActivity.length > 0 && (
          <section className="mb-10">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-medium text-ink-500 uppercase tracking-wider">Recent activity</h2>
              <Link href="/investors/banking" className="text-sm font-semibold text-accent hover:text-[#4b9ba2] transition-colors">
                View all
              </Link>
            </div>
            <div className="rounded-2xl bg-white shadow-soft ring-1 ring-ink-900/5 divide-y divide-ink-100 overflow-hidden">
              {recentActivity.map((entry) => (
                <Link
                  key={entry.id}
                  href="/investors/banking"
                  className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-ink-50 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-[15px] font-medium text-ink-900 truncate">
                      {formatCurrency(entry.amount)} {entry.type === 'DISTRIBUTION' ? 'distribution' : 'contribution'} — {entry.propertyName}
                    </p>
                    <p className="text-xs text-ink-500 mt-0.5">
                      {new Date(entry.date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span
                      className={`inline-flex items-center rounded-lg px-2 py-1 text-xs font-medium ${
                        entry.type === 'DISTRIBUTION'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-accent/10 text-ink-700'
                      }`}
                    >
                      {entry.type === 'DISTRIBUTION' ? 'Distribution' : 'Contribution'}
                    </span>
                    <ArrowUpRightIcon className="h-4 w-4 text-ink-500" />
                  </div>
                </Link>
              ))}
            </div>
          </section>
        )}

        <section className="border-t border-ink-100 pt-8">
          <h2 className="text-sm font-medium text-ink-500 uppercase tracking-wider mb-4">Quick access</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Link
              href="/investors/documents"
              className="flex items-center gap-4 p-4 bg-white rounded-xl shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all"
            >
              <div className="p-2 bg-accent/10 rounded-lg flex-shrink-0">
                <DocumentTextIcon className="h-5 w-5 text-accent" />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-ink-900">Documents</p>
                <p className="text-xs text-ink-500">Tax, PPM, statements</p>
              </div>
              <ArrowUpRightIcon className="h-4 w-4 text-ink-500 ml-auto flex-shrink-0" />
            </Link>
            <Link
              href="/investors/updates"
              className="flex items-center gap-4 p-4 bg-white rounded-xl shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all"
            >
              <div className="p-2 bg-accent/10 rounded-lg flex-shrink-0">
                <BellIcon className="h-5 w-5 text-accent" />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-ink-900">Updates</p>
                <p className="text-xs text-ink-500">Announcements & notices</p>
              </div>
              <ArrowUpRightIcon className="h-4 w-4 text-ink-500 ml-auto flex-shrink-0" />
            </Link>
            <Link
              href="/investors/performance"
              className="flex items-center gap-4 p-4 bg-white rounded-xl shadow-soft ring-1 ring-ink-900/5 hover:shadow-lift transition-all"
            >
              <div className="p-2 bg-accent/10 rounded-lg flex-shrink-0">
                <ChartBarIcon className="h-5 w-5 text-accent" />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-ink-900">Performance</p>
                <p className="text-xs text-ink-500">Reports & export</p>
              </div>
              <ArrowUpRightIcon className="h-4 w-4 text-ink-500 ml-auto flex-shrink-0" />
            </Link>
          </div>
        </section>
      </div>

      {showInvestedBreakdown && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-start justify-center overflow-y-auto py-4 sm:py-10 px-4">
          <div className="bg-white rounded-2xl shadow-lift w-full max-w-lg ring-1 ring-ink-900/5 my-4">
            <div className="flex items-center justify-between p-4 sm:p-6 border-b border-ink-100">
              <h3 className="text-lg sm:text-xl font-bold text-ink-900 break-words pr-2">Total Invested Breakdown</h3>
              <button onClick={() => setShowInvestedBreakdown(false)} className="p-2 text-ink-700 hover:text-ink-900 hover:bg-ink-100 rounded-lg flex-shrink-0 font-medium">
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>
            <div className="p-4 sm:p-6 divide-y divide-ink-100">
              {investedBreakdown.length > 0 ? (
                investedBreakdown.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between py-3">
                    <span className="text-ink-700 font-medium">{item.property}</span>
                    <span className="text-ink-900 font-semibold">{formatCurrency(item.amount)}</span>
                  </div>
                ))
              ) : (
                <p className="text-ink-500">No funded investments found.</p>
              )}
              <div className="flex items-center justify-between pt-4 mt-2">
                <span className="text-ink-600 font-medium">Total</span>
                <span className="text-ink-900 font-bold">{formatCurrency(investedBreakdown.reduce((s, i) => s + (i.amount || 0), 0))}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
} 