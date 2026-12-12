import type { Metadata } from 'next'

// DEV-55: tab title for this section (its page is a client component, so the
// title lives here instead of the page)
export const metadata: Metadata = { title: 'Account settings | Hexlura' }

export default function Layout({ children }: { children: React.ReactNode }) {
    return <>{children}</>
}
