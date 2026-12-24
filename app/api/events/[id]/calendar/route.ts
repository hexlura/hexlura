import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buildIcs } from '@/lib/calendar'

// HX-01: "Add to calendar" (.ics) for an event. Reads with the visitor's own session, so RLS
// decides what they can see: published/ended events for anyone, nothing for drafts.
export async function GET(_request: Request, { params }: { params: { id: string } }) {
    if (!/^[0-9a-f-]{36}$/i.test(params.id)) {
        return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }
    const supabase = createClient()
    const { data: ev } = await supabase
        .from('events')
        .select('id, title, slug, status, start_at, end_at, venue_name, venue_address, venue_postcode')
        .eq('id', params.id)
        .maybeSingle()

    if (!ev || !['published', 'ended'].includes(ev.status as string)) {
        return NextResponse.json({ error: 'Event not found' }, { status: 404 })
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
