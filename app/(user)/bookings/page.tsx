import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { Booking } from '@/types'
import BookingTabs from './booking-tabs'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'My Bookings | Hexlura' }

export default async function BookingsPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
        redirect('/auth/login?next=/bookings')
    }

    const { data: bookingsRaw } = await supabase
        .from('bookings')
        .select('*, event:events(title, start_at, end_at, venue_name, venue_address, banner_url, category, status)')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })

    const bookings = (bookingsRaw || []) as Booking[]

    const now = new Date().toISOString()

    // DEV-59: a paid booking on a cancelled event stays 'confirmed' until it is refunded
    // (so the refund can still run), but the buyer should see it as cancelled.
    const eventCancelled = (b: Booking) => b.event?.status === 'cancelled'

    const upcoming = bookings.filter(
        (b) => b.status === 'confirmed' && !eventCancelled(b) && b.event && b.event.start_at > now
    )
    const past = bookings.filter(
        (b) => b.status === 'confirmed' && !eventCancelled(b) && b.event && b.event.start_at <= now
    )
    const cancelled = bookings.filter(
        (b) => b.status === 'cancelled' || b.status === 'refunded' || (b.status === 'confirmed' && eventCancelled(b))
    )

    return (
        <section className="max-w-4xl mx-auto">
            <h1 className="font-heading text-3xl tracking-wide mb-6">MY BOOKINGS</h1>
            <BookingTabs upcoming={upcoming} past={past} cancelled={cancelled} />
        </section>
    )
}
