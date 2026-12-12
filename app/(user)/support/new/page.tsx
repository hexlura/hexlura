import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { UserNewTicketForm } from './user-new-ticket-form'
import type { Metadata } from 'next'

// DEV-55: tab title for this page (was the site-wide default)
export const metadata: Metadata = { title: 'New support ticket | Hexlura' }

export const dynamic = 'force-dynamic'

export default async function NewSupportTicketPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login?next=/support/new')

    const { data: bookingsRaw } = await supabase
        .from('bookings')
        .select('id, booking_ref, created_at, event:events(title)')
        .eq('user_id', user.id)
        .eq('status', 'confirmed')
        .order('created_at', { ascending: false })
        .limit(50)

    const bookings = (bookingsRaw || []).map(b => ({
        id: b.id as string,
        booking_ref: b.booking_ref as string,
        event_title: (b.event as unknown as { title: string } | null)?.title || 'Event',
    }))

    return (
        <section className="max-w-2xl mx-auto">
            <Link href="/support" className="text-sm text-muted hover:text-accent mb-2 inline-block">← Back to Support</Link>
            <h1 className="font-heading text-3xl tracking-wide mb-6">NEW SUPPORT TICKET</h1>
            <UserNewTicketForm bookings={bookings} />
        </section>
    )
}
