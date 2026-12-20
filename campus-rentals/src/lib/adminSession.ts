/**
 * One sign-in check for every /admin page (client side).
 *
 * Before this, /admin trusted a `currentUser` copy in sessionStorage, while
 * /admin/cache demanded BOTH a sessionStorage token and that copy, and
 * /admin/social asked the server. So the same session could open /admin and
 * /admin/social and still be told by /admin/cache to "sign in from the main
 * login" (friction log, Dec 7–18 2026). Here the server decides: the
 * sessionStorage token is sent when present, and the httpOnly `cr_auth`
 * cookie set at login covers a fresh tab that has no token.
 */

export interface AdminSessionUser {
  id: string
  email: string
  firstName?: string | null
  lastName?: string | null
  role: string
}

export function storedAuthToken(): string {
  if (typeof window === 'undefined') return ''
  return (
    sessionStorage.getItem('authToken') ||
    sessionStorage.getItem('token') ||
    localStorage.getItem('authToken') ||
    localStorage.getItem('token') ||
    ''
  )
}

/** Headers for an admin API call: Bearer token when we have one; the cookie rides along regardless. */
export function adminAuthHeaders(json = true): HeadersInit {
  const token = storedAuthToken()
  const h: Record<string, string> = json ? { 'Content-Type': 'application/json' } : {}
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

/** The signed-in user per the server, or null when nobody is signed in. */
export async function loadAdminSession(): Promise<AdminSessionUser | null> {
  try {
    const res = await fetch('/api/auth/me', { headers: adminAuthHeaders(), credentials: 'same-origin', cache: 'no-store' })
    if (!res.ok) return null
    const data = await res.json()
    const user = (data?.user ?? data) as AdminSessionUser | null
    if (!user?.id) return null
    try {
      sessionStorage.setItem('currentUser', JSON.stringify(user))
    } catch {
      /* storage full or blocked — the server answer still stands */
    }
    return user
  } catch {
    return null
  }
}

export function isAdminOrManager(user: AdminSessionUser | null): boolean {
  return user?.role === 'ADMIN' || user?.role === 'MANAGER'
}

/** "First Last", or the email when the account has no name on file. */
export function displayName(user: AdminSessionUser): string {
  const name = [user.firstName, user.lastName].filter((s) => s && String(s).trim()).join(' ').trim()
  return name || user.email
}

/** Where the sign-in link sends someone, coming back to `path` afterwards. */
export function adminLoginHref(path: string): string {
  return `/investors/login?next=${encodeURIComponent(path)}`
}

/** Only same-site relative paths are honoured as a post-login destination. */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null
  return raw
}
