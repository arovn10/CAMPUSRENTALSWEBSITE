import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

const TYPES = ['RENTAL_INCOME', 'SALE_PROCEEDS', 'REFINANCE', 'INSURANCE_SETTLEMENT', 'OTHER'] as const

/**
 * Admin-only book of record for per-owner distributions on an entity investment
 * (e.g. refinance cash-out paid to one owner). These rows feed capital accounts,
 * statements and per-deal XIRR. Before this there was no way to enter one.
 *
 * GET    ?entityInvestmentId=...       list
 * POST   { entityInvestmentId, userId, amount, distributionDate, distributionType?, description? }
 * DELETE ?id=...
 */
async function admin(request: NextRequest) {
  const user = await requireAuth(request)
  if (!user) return { error: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  if (user.role !== 'ADMIN') return { error: NextResponse.json({ error: 'Admin only' }, { status: 403 }) }
  return { user }
}

export async function GET(request: NextRequest) {
  const a = await admin(request)
  if (a.error) return a.error
  const id = new URL(request.url).searchParams.get('entityInvestmentId')
  const rows = await prisma.entityDistribution.findMany({
    where: id ? { entityInvestmentId: id } : {},
    orderBy: { distributionDate: 'asc' },
    include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
  })
  return NextResponse.json(rows)
}

export async function POST(request: NextRequest) {
  const a = await admin(request)
  if (a.error) return a.error
  let b: any
  try { b = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const amount = Number(b.amount)
  const date = b.distributionDate ? new Date(b.distributionDate) : null
  if (!b.entityInvestmentId || !b.userId) return NextResponse.json({ error: 'entityInvestmentId and userId are required' }, { status: 400 })
  if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'amount must be a positive number' }, { status: 400 })
  if (!date || isNaN(date.getTime())) return NextResponse.json({ error: 'distributionDate is required' }, { status: 400 })
  const type = TYPES.includes(b.distributionType) ? b.distributionType : 'OTHER'
  const [ei, u] = await Promise.all([
    prisma.entityInvestment.findUnique({ where: { id: b.entityInvestmentId } }),
    prisma.user.findUnique({ where: { id: b.userId } }),
  ])
  if (!ei) return NextResponse.json({ error: 'Entity investment not found' }, { status: 404 })
  if (!u) return NextResponse.json({ error: 'User not found' }, { status: 404 })
  const row = await prisma.entityDistribution.create({
    data: {
      entityInvestmentId: b.entityInvestmentId,
      userId: b.userId,
      amount: Math.round(amount * 100) / 100,
      distributionDate: date,
      distributionType: type as any,
      description: typeof b.description === 'string' ? b.description.slice(0, 1000) : null,
    },
  })
  return NextResponse.json(row, { status: 201 })
}

export async function DELETE(request: NextRequest) {
  const a = await admin(request)
  if (a.error) return a.error
  const id = new URL(request.url).searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  const existing = await prisma.entityDistribution.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  await prisma.entityDistribution.delete({ where: { id } })
  return NextResponse.json({ deleted: id })
}
