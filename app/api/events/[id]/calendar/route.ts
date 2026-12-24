import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buildIcs } from '@/lib/calendar'
import { isAddressHidden, publicArea } from '@/lib/venue-privacy'
import { revealVenue } from '@/lib/venue-private'

// HX-01: "Add to calendar" (.ics) for an event. Reads with the visitor's own session, so RLS
// decides what they can see: published/ended events for anyone, nothing for drafts.
export async function GET(_request: Request, { params }: { params: { id: string } }) {
    if (!/^[0-9a-f-]{36}$/i.test(params.id)) {
        return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }
    const supabase = createClient()
    const { data: ev } = await supabase
        .from('events')
        .select('id, title, slug, status, start_at, end_at, venue_name, venue_address, venue_postcode, venue_city, venue_area, hide_address')
        .eq('id', params.id)
        .maybeSingle()

    if (!ev || !['published', 'ended'].includes(ev.status as string)) {
        return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }

    // HX-19: a hidden address goes only to someone with a confirmed booking for this event
    if (isAddressHidden(ev)) {
        const { data: { user } } = await supabase.auth.getUser()
        let booked = false
        if (user) {
            const { count } = await supabase.from('bookings').select('id', { count: 'exact', head: true })
                .eq('event_id', ev.id).eq('user_id', user.id).eq('status', 'confirmed')
            booked = (count ?? 0) > 0
        }
        if (booked) {
            // The full address is stored privately while hidden (migration 101)
            Object.assign(ev, await revealVenue(ev.id as string, ev))
        } else {
            ev.venue_address = publicArea(ev) || null
            ev.venue_postcode = null
        }
    }

    const safeName = (ev.title as string).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'event'
    return new NextResponse(buildIcs(ev as Parameters<typeof buildIcs>[0]), {
        headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${safeName}.ics"`,
            'Cache-Control': 'private, max-age=300',
        },
    })
}
