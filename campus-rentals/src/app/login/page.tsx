import { redirect } from 'next/navigation'

/** /login is a common guess; the only sign-in is the Investor Portal's. */
export default function LoginRedirect() {
  redirect('/investors/login')
}
