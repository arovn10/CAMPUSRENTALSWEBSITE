import { redirect } from 'next/navigation'

/**
 * There is no separate admin login: admins sign in through the Investor Portal
 * and their ADMIN/MANAGER role unlocks /admin. This route used to 404, which
 * read as "no way in" (friction log, Dec 7 2026).
 */
export default function AdminLoginRedirect() {
  redirect('/investors/login?next=%2Fadmin')
}
