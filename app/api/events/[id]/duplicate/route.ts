import { randomUUID } from 'crypto'
import { isLinkedTicket, requiredTicketIds, perLinkedTicket } from '@/lib/linked-tickets'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revealVenue } from '@/lib/venue-private'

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

    const { data: sourceRow } = await supabase
        .from('events')
        .select('*')
        .eq('id', params.id)
        .eq('organiser_id', organiser.id)
        .single()
    // HX-19: a hidden address is stored privately; copy the real one (the insert hides it again)
    const source = await revealVenue(sourceRow?.id, sourceRow)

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
        // Ticket transfer settings (migration 098) — undefined before it is applied, so left out then.
        transfers_enabled: source.transfers_enabled,
        transfer_cutoff_minutes: source.transfer_cutoff_minutes,
        transfer_max: source.transfer_max,
        total_capacity: source.total_capacity,
        // Migration 100 (HX-19, HX-20): undefined before it is applied, so left out then.
        hide_address: source.hide_address,
        venue_area: source.venue_area,
        faqs: source.faqs,
        lineup: source.lineup,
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

    // A copy of a private event must stay private. The database resets is_unlisted to
    // false on every client insert (migration 085), so the copy came out public. Set it
    // here with the service role, the same way the "Private event" switch does (PATCH
    // /api/organiser/events/[id]). The source was loaded with this organiser's id, so
    // the copy is theirs. If this fails, remove the copy rather than leave a public one.
    if (source.is_unlisted) {
        const adminClient = createAdminClient()
        const { error: privateErr } = await adminClient
            .from('events')
            .update({ is_unlisted: true })
            .eq('id', newEvent.id)
            .eq('organiser_id', organiser.id)
        if (privateErr) {
            console.error('[duplicate-event] could not keep the copy private:', privateErr)
            await adminClient.from('events').delete().eq('id', newEvent.id).eq('organiser_id', organiser.id)
            return NextResponse.json({ error: 'Failed to duplicate event. Please try again.' }, { status: 500 })
        }
    }

    // Copy ticket types
    const { data: ticketTypes } = await supabase
        .from('ticket_types')
        .select('*')
        .eq('event_id', params.id)

    if (ticketTypes?.length) {
        // Linked tickets (e.g. a free Child Entry) point at other ticket types by id. The copy gets
        // new ids, so map each link onto the copied ticket — otherwise the copy's Child Entry would
        // point at the original event's tickets and nobody could unlock it. Events without linked
        // tickets are copied exactly as before.
        const hasLinked = ticketTypes.some(tt => isLinkedTicket(tt))
        const newIds: Record<string, string> = hasLinked
            ? Object.fromEntries(ticketTypes.map(tt => [tt.id, randomUUID()]))
            : {}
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
                ...(hasLinked ? (() => {
                    if (!isLinkedTicket(tt)) return { id: newIds[tt.id] }
                    const links = requiredTicketIds(tt).map(id => newIds[id]).filter(Boolean)
                    return {
                        id: newIds[tt.id],
                        requires_ticket_type_ids: links,
                        per_linked_ticket: perLinkedTicket(tt),
                        // Nothing left to unlock it: copy it hidden rather than as a standalone ticket
                        ...(links.length === 0 ? { requires_ticket_type_ids: null, is_visible: false } : {}),
                    }
                })() : {}),
            }))
        )
    }

    return NextResponse.json({ id: newEvent.id })
}
