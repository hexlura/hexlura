import { redirect } from 'next/navigation'

// DEV-23: /cookies and /cookie-policy were two copies of the same page.
// /cookies is the one linked from the footer and the cookie-consent banner,
// so it's kept as canonical and this one redirects to it.
export default function CookiePolicyPage() {
    redirect('/cookies')
}
