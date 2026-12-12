import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

function toSlug(title: string) {
    return title.toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    // Optional overrides, used by the "Repeat on more dates" flow to clone the same
    // event onto a different date/time instead of the usual "(Copy)" duplicate.
    const body = await req.json().catch(() => null)
    const startAtOverride = typeof body?.startAt === 'string' ? body.startAt : null
    const endAtOverride = typeof body?.endAt === 'string' ? body.endAt : null

    const { data: organiser } = await supabase
        .from('organiser_profiles').select('id').eq('user_id', user.id).single()
    if (!organiser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { data: source } = await supabase
        .from('events')
        .select('*')
        .eq('id', params.id)
        .eq('organiser_id', organiser.id)
        .single()

    if (!source) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const newTitle = startAtOverride ? source.title : `${source.title} (Copy)`
    // Built from the new title (e.g. "chathan-copy"), not the source's slug + a timestamp -
    // the organiser can still edit it, or the title, before publishing. While the copy is a
    // draft, renaming it also updates the link (EventForm), unless they typed their own slug.
    let slug = toSlug(newTitle) || `event-${Date.now().toString(36)}`

    const insertPayload = {
        organiser_id: organiser.id,
        title: newTitle,
        description: source.description,
        category: source.category,
        tags: source.tags,
        venue_name: source.venue_name,
        venue_address: source.venue_address,
        // NEW-4: the city wasn't copied, so every copy / repeat date opened with an empty
        // (required) City while the address still showed the area.
        venue_city: source.venue_city,
        venue_postcode: source.venue_postcode,
        start_at: startAtOverride || source.start_at,
        end_at: endAtOverride || source.end_at,
        banner_url: source.banner_url,
        status: 'draft',
        min_age: source.min_age,
        max_tickets_per_order: source.max_tickets_per_order,
        refund_policy: source.refund_policy,
        total_capacity: source.total_capacity,
    }

    let { data: newEvent, error } = await supabase
        .from('events')
        .insert({ ...insertPayload, slug })
        .select('id')
        .single()

    if (error?.code === '23505') {
        slug = `${slug}-${Date.now().toString(36)}`
        const retry = await supabase.from('events').insert({ ...insertPayload, slug }).select('id').single()
        newEvent = retry.data
        error = retry.error
    }

    if (error || !newEvent) return NextResponse.json({ error: error?.message || 'Failed to duplicate event' }, { status: 500 })

    // Copy ticket types
    const { data: ticketTypes } = await supabase
        .from('ticket_types')
        .select('*')
        .eq('event_id', params.id)

    if (ticketTypes?.length) {
        await supabase.from('ticket_types').insert(
            ticketTypes.map(tt => ({
                event_id: newEvent.id,
                name: tt.name,
                description: tt.description,
                price_pence: tt.price_pence,
                quantity_total: tt.quantity_total,
                quantity_sold: 0,
                min_per_order: tt.min_per_order,
                max_per_order: tt.max_per_order,
                sort_order: tt.sort_order,
                is_visible: tt.is_visible,
            }))
        )
    }

    return NextResponse.json({ id: newEvent.id })
}
