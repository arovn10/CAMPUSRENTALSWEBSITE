import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { buildCapitalAccount, buildFirmCapitalAccount } from '@/lib/ims/capitalAccount'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    const body = await request.json()
    
    const investmentType = body.investmentType || 'INVESTOR'
    const isSpectator = investmentType === 'SPECTATOR'
    
    // Validate required fields based on investment type
    if (!isSpectator) {
      if (!body.investorId || !body.projectId) {
        return NextResponse.json(
          { error: 'Investor ID and Property ID are required for investor investments' },
          { status: 400 }
        )
      }
    } else {
      // For spectators, only investorId and projectId are required
      if (!body.investorId || !body.projectId) {
        return NextResponse.json(
          { error: 'Investor ID and Property ID are required' },
          { status: 400 }
        )
      }
    }
    
    // Create new investment in database
    const investment = await prisma.investment.create({
      data: {
        userId: body.investorId,
        propertyId: body.projectId,
        investmentType: investmentType,
        investmentAmount: isSpectator ? null : (body.investmentAmount || 0),
        ownershipPercentage: isSpectator ? null : body.ownershipPercentage,
        status: body.status || 'ACTIVE',
        investmentDate: isSpectator ? null : (body.startDate ? new Date(body.startDate) : new Date()),
        preferredReturn: body.preferredReturn || null,
        percentOfProceeds: body.percentOfProceeds || null,
        preferredDistributionMethod: body.preferredDistributionMethod || null,
        paymentMethod: body.paymentMethod || null,
        externalSystem1: body.externalSystem1 || null,
        externalId: body.externalId || null,
        investmentDescription: body.investmentDescription || null,
        receivedDate: body.receivedDate ? new Date(body.receivedDate) : null,
      }
    })
    
    return NextResponse.json(investment, { status: 201 })
  } catch (error) {
    console.error('Error creating investment:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined },
      { status: 500 }
    )
  }
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    try {
      console.log('[INVESTORS/INVESTMENTS] Request start', JSON.stringify({ role: user.role, userId: user.id, email: (user as any).email || null }))
    } catch {}

    // Positions come from the capital-account engine (direct + entity-held), so Portfolio,
    // Performance and Properties match the Capital Account page and PDF statements.
    // Previously this read only direct Investment rows → $0 for LLC-held investors.
    // Admins see the firm-wide book (all investors merged per deal); everyone else their own.
    const account = user.role === 'ADMIN' ? await buildFirmCapitalAccount() : await buildCapitalAccount(user.id)
    const formattedInvestments = account.accounts.map((acc) => {
      const m = acc.metrics
      const distributions = acc.ledger.filter((l) => l.type === 'DISTRIBUTION')
      return {
        id: acc.linkId ?? acc.propertyId,
        propertyId: acc.propertyId,
        propertyName: acc.propertyName,
        propertyAddress: acc.address,
        investmentAmount: Math.round(m.totalContributed * 100) / 100,
        // Investor's share of equity (value − debt); see src/lib/valuation.ts
        currentValue: Math.round(m.currentValue * 100) / 100,
        totalReturn: Math.round((m.currentValue + m.totalDistributed - m.totalContributed) * 100) / 100,
        irr: m.irr != null ? Math.round(m.irr * 10000) / 100 : null,
        ownershipPercentage: acc.ownershipPercent,
        status: 'ACTIVE',
        dealStatus: acc.dealStatus,
        investmentDate: acc.investmentDate ? acc.investmentDate.toISOString() : null,
        // Kept for older clients that read inv.property.currentValue.
        property: { id: acc.propertyId, name: acc.propertyName, address: acc.address, currentValue: Math.round(m.currentValue * 100) / 100 },
        distributions: distributions.map((d, i) => ({
          id: `${acc.propertyId}-${i}`,
          amount: d.amount,
          distributionDate: new Date(d.date).toISOString(),
          distributionType: 'DISTRIBUTION',
          description: 'Distribution',
        })),
      }
    })

    try {
      console.log('[INVESTORS/INVESTMENTS] Response summary', JSON.stringify({ count: formattedInvestments.length, totalAmount: formattedInvestments.reduce((s, i: any) => s + (i.investmentAmount || 0), 0) }))
    } catch {}
    return NextResponse.json(formattedInvestments)
  } catch (error) {
    console.error('Error fetching investments:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined },
      { status: 500 }
    )
  }
} 