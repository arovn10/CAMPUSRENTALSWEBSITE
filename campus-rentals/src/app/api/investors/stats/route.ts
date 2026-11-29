import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { buildCapitalAccount, buildFirmCapitalAccount } from '@/lib/ims/capitalAccount'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    console.log('Investor stats API called')
    
    const user = await requireAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    console.log('User authenticated:', user.email, user.role)

    // Same engine as the Capital Account page and PDF statements, so every screen agrees.
    // (Previously only direct Investment rows counted — anyone holding through an LLC,
    // which is every current investor, saw $0 here.)
    // Admins see the firm-wide book (all investors merged per deal); everyone else their own.
    const account = user.role === 'ADMIN' ? await buildFirmCapitalAccount() : await buildCapitalAccount(user.id)
    const c = account.consolidated
    const totalInvested = c.totalContributed
    const totalCurrentValue = c.currentValue
    const totalDistributions = c.totalDistributed
    const totalReturn = totalCurrentValue + totalDistributions - totalInvested
    const totalIrr = c.irr != null ? c.irr * 100 : 0
    const activeInvestments = account.accounts.length

    // Pending = booked distributions in the last 30 days (not a rent guess).
    const thirtyDaysAgo = new Date()
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
    const pendingAgg = await prisma.distribution.aggregate({
      where: { userId: user.id, distributionDate: { gte: thirtyDaysAgo } },
      _sum: { amount: true },
    })
    const pendingDistributions = Number(pendingAgg._sum.amount ?? 0)

    const propertyIds = account.accounts.map((acc) => acc.propertyId)
    const [documentsCount, unreadResult] = await Promise.all([
      prisma.document.count({
        where: {
          isPublic: true,
          visibleToInvestor: true,
          OR: [
            { uploadedBy: user.id },
            ...(propertyIds.length > 0 ? [{ entityType: 'PROPERTY' as const, entityId: { in: propertyIds } }] : []),
          ],
        },
      }),
      prisma.notification.count({ where: { userId: user.id, isRead: false } }),
    ])

    const stats = {
      totalInvested: Math.round(totalInvested),
      currentValue: Math.round(totalCurrentValue),
      totalReturn: Math.round(totalReturn),
      totalIrr: Math.round(totalIrr * 100) / 100,
      activeInvestments,
      totalDistributions: Math.round(totalDistributions),
      pendingDistributions: Math.round(pendingDistributions),
      documentsCount,
      unreadNotifications: unreadResult,
    }

    console.log('Returning real stats for user:', user.email, stats)
    return NextResponse.json(stats)
  } catch (error) {
    console.error('Error fetching investor stats:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined },
      { status: 500 }
    )
  }
} 