import type { Metadata } from 'next'

// DEV-55: tab title for the booking success page (its page is a client component,
// so the title lives here instead of the page).
export const metadata: Metadata = { title: 'Booking confirmed | Hexlura' }

export default function CheckoutSuccessLayout({ children }: { children: React.ReactNode }) {
    return children
}
