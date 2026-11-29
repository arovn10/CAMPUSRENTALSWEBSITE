import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { buildCapitalAccount, buildFirmCapitalAccount } from '@/lib/ims/capitalAccount'

export const dynamic = 'force-dynamic'

/**
 * GET /api/investors/capital-account[?userId=...]
 *
 * Returns the caller's derived capital account(s) + consolidated rollup +
 * institutional metric set (XIRR/MOIC/TVPI/DPI/RVPI/CoC). Derivation lives in
 * src/lib/ims/capitalAccount.ts so the screen and the PDF statement agree.
 *
 * Admin/manager may pass ?userId to view any investor; others see only themselves.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if (!auth) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const isAdmin = auth.role === 'ADMIN' || auth.role === 'MANAGER'
  const requestedUserId = new URL(request.url).searchParams.get('userId')
  const userId = isAdmin && requestedUserId ? requestedUserId : auth.id

  try {
    if (isAdmin && new URL(request.url).searchParams.get('debug') === '1') {
      const { prisma } = await import('@/lib/prisma')
      const rows = await prisma.entityInvestmentOwner.findMany({ where: { userId } })
      const dists = await prisma.entityDistribution.findMany({ where: { userId } })
      return NextResponse.json(
        { pid: process.pid, uptime: process.uptime(), db: (process.env.DATABASE_URL || '').replace(/\/\/[^@]*@/, '//***@').slice(0, 80), rows, dists },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }
    // An admin with no ?userId gets the firm-wide book (all investors merged per deal);
    // admins rarely hold personal positions, so their own account was always empty.
    const payload = auth.role === 'ADMIN' && !requestedUserId
      ? await buildFirmCapitalAccount()
      : await buildCapitalAccount(userId)
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store', 'x-pid': String(process.pid) } })
  } catch (error) {
    console.error('[capital-account] failed:', error)
    return NextResponse.json(
      {
        error: 'Failed to build capital account',
        details: process.env.NODE_ENV === 'development' ? String(error) : undefined,
      },
      { status: 500 }
    )
  }
}
