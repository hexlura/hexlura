import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getOrganiserProfile } from '@/lib/get-organiser'

async function getOwnedListId(organiserId: string, listId: string): Promise<string | null> {
    const adminClient = createAdminClient()
    const { data } = await adminClient
        .from('organiser_email_lists')
        .select('id')
        .eq('id', listId)
        .eq('organiser_id', organiserId)
        .single()
    return data?.id ?? null
}

// Pulls distinct emails from an implied-consent relationship the organiser already
// has with these people (they bought a ticket, or chose to follow this organiser) —
// as opposed to manual/CSV entries, which carry no such relationship on their own.
// Anyone who opted out of marketing (profiles.email_marketing_opt_out) is excluded.
export async function POST(req: Request, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const organiser = await getOrganiserProfile(user.id)
    if (!organiser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const listId = await getOwnedListId(organiser.id, params.id)
    if (!listId) return NextResponse.json({ error: 'List not found.' }, { status: 404 })

    const body = await req.json().catch(() => null)
    const source = body?.source

    const adminClient = createAdminClient()
    const emails = new Set<string>()

    if (source === 'attendees') {
        const { data: events } = await adminClient
            .from('events')
            .select('id')
            .eq('organiser_id', organiser.id)
        const eventIds = (events || []).map(e => e.id)
        if (eventIds.length === 0) {
            return NextResponse.json({ added: 0, duplicates: 0, skipped: 0 })
        }

        const { data: bookings } = await adminClient
            .from('bookings')
            .select('id, user_id')
            .in('event_id', eventIds)
            .eq('status', 'confirmed')
        const bookingIds = (bookings || []).map(b => b.id)
        const buyerIds = Array.from(new Set((bookings || []).map(b => b.user_id).filter(Boolean))) as string[]

        if (bookingIds.length > 0) {
            const { data: items } = await adminClient
                .from('booking_items')
                .select('attendee_email')
                .in('booking_id', bookingIds)
            for (const row of items || []) {
                if (row.attendee_email) emails.add(row.attendee_email.toLowerCase().trim())
            }
        }

        // Attendee emails also come from buyers' account emails, for bookings whose
        // booking_items rows never got a separate attendee_email filled in.
        if (buyerIds.length > 0) {
            const { data: buyers } = await adminClient
                .from('profiles')
                .select('email, email_marketing_opt_out')
                .in('id', buyerIds)
                .eq('email_marketing_opt_out', false)
            for (const row of buyers || []) {
                if (row.email) emails.add(row.email.toLowerCase().trim())
            }
        }
    } else if (source === 'followers') {
        const { data: follows } = await adminClient
            .from('follows')
            .select('user_id')
            .eq('organiser_id', organiser.id)
        const followerIds = (follows || []).map(f => f.user_id).filter(Boolean) as string[]
        if (followerIds.length > 0) {
            const { data: followers } = await adminClient
                .from('profiles')
                .select('email, email_marketing_opt_out')
                .in('id', followerIds)
                .eq('email_marketing_opt_out', false)
            for (const row of followers || []) {
                if (row.email) emails.add(row.email.toLowerCase().trim())
            }
        }
    } else {
        return NextResponse.json({ error: 'Invalid source.' }, { status: 400 })
    }

    const emailList = Array.from(emails)
    if (emailList.length === 0) {
        return NextResponse.json({ added: 0, duplicates: 0, skipped: 0 })
    }

    const { data: inserted, error } = await adminClient
        .from('organiser_email_list_entries')
        .upsert(
            emailList.map(email => ({ list_id: listId, email, source })),
            { onConflict: 'list_id,email', ignoreDuplicates: true }
        )
        .select('id')

    if (error) return NextResponse.json({ error: 'Failed to import contacts.' }, { status: 500 })

    const added = inserted?.length ?? 0
    return NextResponse.json({ added, duplicates: emailList.length - added, skipped: 0 })
}
