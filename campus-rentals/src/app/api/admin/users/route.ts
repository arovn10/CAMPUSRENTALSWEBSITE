import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import bcrypt from 'bcryptjs'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user || (user.role !== 'ADMIN' && user.role !== 'MANAGER')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Explicit select — findMany without one returned every scalar column to the
    // client, including the bcrypt password hash and tax IDs (admin-gated, but
    // still an unnecessary exposure). Only what the console actually renders/edits.
    const users = await prisma.user.findMany({
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        company: true,
        role: true,
        createdAt: true,
        address: true,
        city: true,
        state: true,
        zipCode: true,
        country: true,
        mailingAddress: true,
        mailingCity: true,
        mailingState: true,
        mailingZipCode: true,
        mailingCountry: true,
        propertyAccess: true,
      },
      orderBy: { createdAt: 'desc' }
    })
    return NextResponse.json(users)
  } catch (e) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const { email, firstName, lastName, role = 'INVESTOR', password } = body
    if (!email || !firstName || !lastName || !password) {
      return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
    }

    const hashed = await bcrypt.hash(password, 10)

    const created = await prisma.user.create({
      data: {
        email,
        firstName,
        lastName,
        role,
        password: hashed,
        emailVerified: true
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        createdAt: true,
        emailVerified: true,
      },
    })
    return NextResponse.json(created, { status: 201 })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Internal server error' }, { status: 500 })
  }
}

