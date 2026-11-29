import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { expenseData } from '../shared'

export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

async function guard(request: NextRequest, params: { id: string; expenseId: string }) {
  const user = await requireAuth(request)
  if (!user) return { res: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  if (user.role !== 'ADMIN' && user.role !== 'MANAGER') return { res: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const row = await prisma.propertyExpense.findUnique({ where: { id: params.expenseId } })
  if (!row || row.propertyId !== params.id) return { res: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  return { user }
}

export async function PUT(request: NextRequest, { params }: { params: { id: string; expenseId: string } }) {
  const g = await guard(request, params)
  if ('res' in g) return g.res
  const parsed = expenseData(await request.json().catch(() => null), true)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const updated = await prisma.propertyExpense.update({ where: { id: params.expenseId }, data: parsed.data as any })
  return NextResponse.json({ ...updated, amount: Number(updated.amount) })
}

export async function DELETE(request: NextRequest, { params }: { params: { id: string; expenseId: string } }) {
  const g = await guard(request, params)
  if ('res' in g) return g.res
  await prisma.propertyExpense.delete({ where: { id: params.expenseId } })
  return NextResponse.json({ ok: true })
}
