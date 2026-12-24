import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { returnExpiredTransfers } from '@/lib/tickets/transfer-server'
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

    // Sent tickets nobody claimed in time come back before we list anything (ticket transfer).
    await returnExpiredTransfers()

    const { data: bookingsRaw } = await supabase
        .from('bookings')
        .select('*, event:events(title, start_at, end_at, venue_name, venue_address, banner_url, category, status)')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })

    const ownBookings = (bookingsRaw || []) as Booking[]

    // Tickets someone else sent to this user (ticket transfer, migration 098). Shown with the
    // order's reference but none of the buyer's payment details. Read with the service role
    // because the order isn't this user's; filtered to tickets this user holds.
    const { data: heldItems, error: heldErr } = await createAdminClient()
        .from('booking_items')
        .select('*, booking:bookings(id, booking_ref, user_id, status, created_at, event:events(title, start_at, end_at, venue_name, venue_address, banner_url, category, status))')
        .eq('holder_user_id', user.id)
    // 42703 = column missing (migration 098 not applied yet): nobody can have sent this user a ticket.
    if (heldErr && heldErr.code !== '42703') console.error('[bookings] sent-to-you tickets read failed:', heldErr.message)
    const receivedMap = new Map<string, Booking>()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const item of (heldItems || []) as any[]) {
        const b = item.booking
        if (!b || b.user_id === user.id) continue
        const existing = receivedMap.get(b.id)
        if (existing) { existing.items = [...(existing.items || []), item]; continue }
        receivedMap.set(b.id, {
            id: b.id, booking_ref: b.booking_ref, status: b.status, created_at: b.created_at, event: b.event,
            total_pence: null, items: [item], received: true,
        } as unknown as Booking)
    }
    const bookings = [...ownBookings, ...Array.from(receivedMap.values())]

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
