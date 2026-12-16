import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveDoorStaffContext, isEventAssigned } from '@/lib/checkin/authorize'
import { redirect, notFound } from 'next/navigation'
import { CheckinClient } from './checkin-client'
import type { Metadata } from 'next'

interface PageProps {
    params: { id: string }
}

// DEV-55: the scanner had the site-wide 'Hexlura | Discover Events' tab title.
// Name the event so door staff with several tabs open can tell them apart.
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const generic: Metadata = { title: 'Check-in | Hexlura', robots: { index: false, follow: false } }
    // Only name the event to someone allowed to scan it, so a private event's name
    // never shows to a signed-out visitor.
    const { data: { user } } = await createClient().auth.getUser()
    if (!user) return generic
    const { data: event } = await createServiceClient()
        .from('events')
        .select('title, organiser_id')
        .eq('id', params.id)
        .maybeSingle()
    if (!event) return generic
    const ctx = await resolveDoorStaffContext(user.id)
    if (!isEventAssigned(ctx, event.organiser_id)) return generic
    const name = (event.title || '').trim()
    return name ? { ...generic, title: `Check-in: ${name} | Hexlura` } : generic
}

export default async function CheckinPage({ params }: PageProps) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const serviceClient = createServiceClient()

    const { data: event } = await serviceClient
        .from('events')
        .select('id, title, start_at, organiser_id')
        .eq('id', params.id)
        .single()
    if (!event) notFound()

    // Single source of truth for door-staff authorization — resolves all three systems
    // (legacy profile role, legacy door_staff table, organiser_team) instead of an ad-hoc check.
    const ctx = await resolveDoorStaffContext(user.id)
    if (!isEventAssigned(ctx, event.organiser_id)) redirect('/checkin')

    // Get total tickets and checked in count
    const { data: bookings } = await serviceClient
        .from('bookings')
        .select('id')
        .eq('event_id', params.id)
        .eq('status', 'confirmed')

    const bookingIds = (bookings || []).map(b => b.id)
    const { data: items } = bookingIds.length
        ? await serviceClient.from('booking_items').select('id, quantity').in('booking_id', bookingIds)
        : { data: [] }

    const itemIds = (items || []).map(i => i.id)
    const { data: checkins } = itemIds.length
        ? await serviceClient.from('checkins').select('booking_item_id').in('booking_item_id', itemIds)
        : { data: [] }

    const totalTickets = (items || []).reduce((s, i) => s + i.quantity, 0)
    const checkedInCount = (checkins || []).length

    return (
        <CheckinClient
            eventId={params.id}
            eventTitle={event.title}
            eventDate={new Date(event.start_at).toLocaleDateString('en-GB', {
                weekday: 'short', day: 'numeric', month: 'short'
            })}
            totalTickets={totalTickets}
            initialCheckedIn={checkedInCount}
        />
    )
}
