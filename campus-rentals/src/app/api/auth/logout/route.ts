import { NextResponse } from 'next/server';
import { AUTH_COOKIE } from '@/lib/auth';

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

export async function POST() {
  const response = NextResponse.json({ success: true });

  // Clear both the legacy and current httpOnly auth cookies.
  for (const name of ['auth-token', AUTH_COOKIE]) {
    response.cookies.set(name, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  }

  return response;
}