import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { canAccessProperty } from '@/lib/access'
import { expenseData } from './shared'

export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

/** GET — the property's expense / receipt / invoice ledger with totals. */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireAuth(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!(await canAccessProperty(user, params.id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const rows = await prisma.propertyExpense.findMany({
    where: { propertyId: params.id },
    orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
  })
  const expenses = rows.map((r) => ({ ...r, amount: Number(r.amount) }))
  // Totals count confirmed (PAID) rows only; unverified and pending amounts are
  // reported separately so an unconfirmed figure never inflates "spent".
  const paid = expenses.filter((e) => e.status === 'PAID')
  const byKind: Record<string, number> = {}
  const byCategory: Record<string, number> = {}
  for (const e of paid) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + e.amount
    if (e.kind !== 'INCOME') byCategory[e.category] = (byCategory[e.category] ?? 0) + e.amount
  }
  const spend = paid.filter((e) => e.kind !== 'INCOME').reduce((s, e) => s + e.amount, 0)
  const sumWhere = (st: string) => expenses.filter((e) => e.status === st && e.kind !== 'INCOME').reduce((s, e) => s + e.amount, 0)
  const live = expenses.filter((e) => e.status !== 'CANCELLED')
  return NextResponse.json({
    expenses,
    totals: {
      spend,
      income: byKind.INCOME ?? 0,
      byKind,
      byCategory,
      unverified: live.filter((e) => e.status === 'UNVERIFIED').length,
      unverifiedAmount: sumWhere('UNVERIFIED'),
      pendingAmount: sumWhere('PENDING'),
      missingReceipt: live.filter((e) => e.kind !== 'INCOME' && !e.receiptFileId && !e.receiptUrl).length,
    },
  })
}

/** POST — admin/manager. Body is one expense or { expenses: [...] } for bulk import. */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireAuth(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'ADMIN' && user.role !== 'MANAGER') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const property = await prisma.property.findUnique({ where: { id: params.id }, select: { id: true } })
  if (!property) return NextResponse.json({ error: 'Property not found' }, { status: 404 })

  const body = await request.json().catch(() => null)
  const items: any[] = Array.isArray(body?.expenses) ? body.expenses : body ? [body] : []
  if (!items.length) return NextResponse.json({ error: 'No expenses in body' }, { status: 400 })
  const data = []
  for (const [i, raw] of items.entries()) {
    const parsed = expenseData(raw, false)
    if ('error' in parsed) return NextResponse.json({ error: `Row ${i + 1}: ${parsed.error}` }, { status: 400 })
    data.push({ ...parsed.data, propertyId: params.id, createdBy: user.id })
  }
  const created = await prisma.$transaction(data.map((d) => prisma.propertyExpense.create({ data: d as any })))
  return NextResponse.json({ created: created.length, ids: created.map((c) => c.id) }, { status: 201 })
}
