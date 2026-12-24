import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveManagingOrganiserId } from '@/lib/organiser-access'
import { codeFromLabel, TRACKING_CODE_RE } from '@/lib/tracking-links'

// HX-27: an organiser's per-channel links for one event. Owner or managing team member only
// (not door staff). Visits, tickets and ticket revenue per link; no fees (organiser view).
const MAX_LINKS = 25

async function authorise(eventId: string) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
    const organiserId = await resolveManagingOrganiserId(user.id).catch(() => null)
    if (!organiserId) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
    const svc = createServiceClient()
    const { data: event } = await svc.from('events').select('id, organiser_id').eq('id', eventId).maybeSingle()
    if (!event || event.organiser_id !== organiserId) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
    return { svc, organiserId }
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
    const a = await authorise(params.id)
    if ('error' in a) return a.error
    const { data: links, error } = await a.svc.from('tracking_links')
        .select('id, label, code, visits, created_at').eq('event_id', params.id).order('created_at')
    if (error) return NextResponse.json({ links: [], unavailable: true })

    const { data: bookings } = await a.svc.from('bookings')
        .select('id, tracking_link_id, ticket_subtotal_pence, discount_pence, booking_items(quantity)')
        .eq('event_id', params.id).eq('status', 'confirmed').not('tracking_link_id', 'is', null)
    const stats: Record<string, { orders: number; tickets: number; revenue_pence: number }> = {}
    for (const b of (bookings || []) as { tracking_link_id: string; ticket_subtotal_pence: number | null; discount_pence: number | null; booking_items: { quantity: number | null }[] | null }[]) {
        const s = (stats[b.tracking_link_id] ||= { orders: 0, tickets: 0, revenue_pence: 0 })
        s.orders += 1
        s.tickets += (b.booking_items || []).reduce((n, i) => n + (i.quantity || 1), 0)
        s.revenue_pence += Math.max(0, (b.ticket_subtotal_pence || 0) - (b.discount_pence || 0))
    }
    return NextResponse.json({
        links: (links || []).map(l => ({ ...l, ...(stats[l.id] || { orders: 0, tickets: 0, revenue_pence: 0 }) })),
    })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
    const a = await authorise(params.id)
    if ('error' in a) return a.error
    const body = await req.json().catch(() => null) as { label?: string } | null
    const label = (body?.label || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!label) return NextResponse.json({ error: 'Give the link a name, like "IG bio".' }, { status: 400 })
    const code = codeFromLabel(label)
    if (!TRACKING_CODE_RE.test(code)) return NextResponse.json({ error: 'Use at least two letters or numbers in the name.' }, { status: 400 })

    const { count } = await a.svc.from('tracking_links').select('id', { count: 'exact', head: true }).eq('event_id', params.id)
    if ((count ?? 0) >= MAX_LINKS) return NextResponse.json({ error: `Up to ${MAX_LINKS} links per event.` }, { status: 400 })

    const { data, error } = await a.svc.from('tracking_links')
        .insert({ event_id: params.id, organiser_id: a.organiserId, label, code })
        .select('id, label, code, visits, created_at').single()
    if (error) {
        if (error.code === '23505') return NextResponse.json({ error: 'You already have a link with that name.' }, { status: 409 })
        console.error('tracking link create failed:', error.message)
        return NextResponse.json({ error: 'Could not create the link. Please try again.' }, { status: 500 })
    }
    return NextResponse.json({ link: { ...data, orders: 0, tickets: 0, revenue_pence: 0 } })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
    const a = await authorise(params.id)
    if ('error' in a) return a.error
    const linkId = req.nextUrl.searchParams.get('link') || ''
    // Bookings keep their sale; only the link (and its row in this table) goes (ON DELETE SET NULL)
    const { error } = await a.svc.from('tracking_links').delete().eq('id', linkId).eq('event_id', params.id)
    if (error) return NextResponse.json({ error: 'Could not delete the link.' }, { status: 500 })
    return NextResponse.json({ ok: true })
}
