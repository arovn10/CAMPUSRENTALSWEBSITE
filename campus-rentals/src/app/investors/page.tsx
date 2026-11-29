import { redirect } from 'next/navigation'

// The main-site nav links to /investors, which had no page (404 in production).
// The dashboard bounces unauthenticated visitors to /investors/login.
export default function InvestorsIndex() {
  redirect('/investors/dashboard')
}
