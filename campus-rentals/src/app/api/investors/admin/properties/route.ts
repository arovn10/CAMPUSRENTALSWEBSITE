import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

/**
 * POST /api/investors/admin/properties
 * Admin-only. Creates a new deal: the Property row, optionally the holding
 * entity's EntityInvestment, and any PropertyLoans — in one transaction.
 * There was previously no way to add a property to the portal at all.
 */
export async function POST(request: NextRequest) {
  const user = await requireAuth(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  let body: any
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const address = typeof body.address === 'string' ? body.address.trim() : ''
  if (!name || !address) return NextResponse.json({ error: 'name and address are required' }, { status: 400 })

  const num = (v: any) => (v === undefined || v === null || v === '' ? undefined : Number(v))
  const date = (v: any) => (v ? new Date(v) : undefined)
  for (const [k, v] of Object.entries({ acquisitionPrice: body.acquisitionPrice, totalCost: body.totalCost })) {
    if (v !== undefined && v !== null && !Number.isFinite(Number(v))) {
      return NextResponse.json({ error: `${k} must be a number` }, { status: 400 })
    }
  }

  const existing = await prisma.property.findFirst({ where: { address } })
  if (existing) return NextResponse.json({ error: 'A property with this address already exists', id: existing.id }, { status: 409 })

  if (body.entityId) {
    const entity = await prisma.entity.findUnique({ where: { id: body.entityId } })
    if (!entity) return NextResponse.json({ error: 'Entity not found' }, { status: 404 })
  }

  const loans: any[] = Array.isArray(body.loans) ? body.loans : []
  const debt = loans.filter((l) => l.isActive !== false).reduce((s, l) => s + (Number(l.currentBalance ?? l.originalAmount) || 0), 0)

  try {
    const result = await prisma.$transaction(async (tx) => {
      const max = await tx.property.aggregate({ _max: { propertyId: true } })
      const property = await tx.property.create({
        data: {
          propertyId: (max._max.propertyId || 0) + 1,
          name,
          address,
          description: body.description || null,
          bedrooms: Number(body.bedrooms) || 0,
          bathrooms: Number(body.bathrooms) || 0,
          price: num(body.acquisitionPrice) ?? 0,
          squareFeet: num(body.squareFeet) ?? null,
          propertyType: (['SINGLE_FAMILY','MULTI_FAMILY','COMMERCIAL','MIXED_USE','LAND'].includes(body.propertyType) ? body.propertyType : 'SINGLE_FAMILY') as any,
          acquisitionDate: date(body.acquisitionDate),
          acquisitionPrice: num(body.acquisitionPrice),
          constructionCost: num(body.constructionCost) ?? 0,
          totalCost: num(body.totalCost) ?? num(body.acquisitionPrice),
          debtAmount: debt || num(body.debtAmount) || 0,
          debtDetails: loans.length ? loans.map((l) => `${l.lenderName}: $${Number(l.currentBalance ?? l.originalAmount).toLocaleString('en-US')}`).join('; ') : body.debtDetails || null,
          currentValue: num(body.currentValue),
          occupancyRate: num(body.occupancyRate),
          monthlyRent: num(body.monthlyRent),
          otherIncome: num(body.otherIncome),
          annualExpenses: num(body.annualExpenses),
          capRate: num(body.capRate),
          dealStatus: body.dealStatus || 'STABILIZED',
          fundingStatus: body.fundingStatus || 'FUNDED',
        },
      })

      let entityInvestment = null
      if (body.entityId) {
        entityInvestment = await tx.entityInvestment.create({
          data: {
            entityId: body.entityId,
            propertyId: property.id,
            investmentAmount: num(body.investmentAmount) ?? 0,
            ownershipPercentage: num(body.ownershipPercentage) ?? 100,
            investmentDate: date(body.investmentDate) ?? date(body.acquisitionDate) ?? new Date(),
          },
        })
      }

      const createdLoans = []
      for (const l of loans) {
        createdLoans.push(
          await tx.propertyLoan.create({
            data: {
              propertyId: property.id,
              lenderName: String(l.lenderName || 'Unknown lender'),
              accountNumber: l.accountNumber || null,
              originalAmount: Number(l.originalAmount) || 0,
              currentBalance: Number(l.currentBalance ?? l.originalAmount) || 0,
              interestRate: num(l.interestRate) ?? null,
              loanDate: date(l.loanDate) ?? null,
              balanceAsOf: date(l.balanceAsOf) ?? new Date(),
              maturityDate: date(l.maturityDate) ?? null,
              monthlyPayment: num(l.monthlyPayment) ?? null,
              loanType: l.loanType || null,
              paymentType: l.paymentType === 'IO' ? 'IO' : 'AMORTIZING',
              amortizationYears: num(l.amortizationYears) ?? null,
              isActive: l.isActive !== false,
              notes: l.notes || null,
              createdBy: user.id,
            },
          })
        )
      }
      return { property, entityInvestment, loans: createdLoans }
    })
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    console.error('Error creating property:', error)
    return NextResponse.json({ error: 'Failed to create property' }, { status: 500 })
  }
}
