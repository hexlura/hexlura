import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolveOrganiserId } from '@/lib/organiser-access'
import { logAuditAction } from '@/lib/audit'

// Toggles an event's listing visibility (DEV-60's "private/unlisted event").
// events.is_unlisted is admin-protected against direct client writes (migration 085 —
// originally for demo/App Store-review events only), so an organiser can't set it via
// the browser's anon client. This route is the one authorised path: it runs as the
// service role (not subject to that trigger's anon/authenticated check) after
// verifying the caller owns the event. Behaviour is identical either way — the event
// stays fully bookable by direct link, just excluded from public listings/search.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const adminClient = createAdminClient()

    const { data: ownerProfile } = await adminClient
        .from('organiser_profiles')
        .select('user_id')
        .eq('id', organiserId)
        .single()

    if (ownerProfile?.user_id !== user.id) {
        const { data: teamRow } = await adminClient
            .from('organiser_team')
            .select('privilege')
            .eq('user_id', user.id)
            .eq('organiser_id', organiserId)
            .eq('status', 'active')
            .maybeSingle()

        if (!teamRow || teamRow.privilege === 'door_staff') {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
    }

    const body = await req.json().catch(() => null)
    if (typeof body?.is_unlisted !== 'boolean') {
        return NextResponse.json({ error: 'is_unlisted must be a boolean.' }, { status: 400 })
    }

    const { data: event } = await adminClient
        .from('events')
        .select('id, organiser_id')
        .eq('id', params.id)
        .single()

    if (!event) return NextResponse.json({ error: 'Event not found.' }, { status: 404 })
    if (event.organiser_id !== organiserId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { error } = await adminClient
        .from('events')
        .update({ is_unlisted: body.is_unlisted })
        .eq('id', event.id)

    if (error) return NextResponse.json({ error: 'Failed to update visibility.' }, { status: 500 })

    return NextResponse.json({ success: true, is_unlisted: body.is_unlisted })
}

// Hard-deletes a draft event that has never had a single booking, with no admin
// review needed - there is nothing to review (no money, no attendees). Any event
// that has taken even one booking, or isn't a draft, must go through
// request-deletion instead. See supabase/migrations/062_event_deletion_requests.sql
// for why that one is reviewed rather than immediate.
export async function DELETE(req: Request, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const adminClient = createAdminClient()

    // Door staff must be explicitly excluded - deleting an event is owner/manager-level,
    // and resolveOrganiserId() also resolves door_staff team members.
    const { data: ownerProfile } = await adminClient
        .from('organiser_profiles')
        .select('user_id')
        .eq('id', organiserId)
        .single()

    if (ownerProfile?.user_id !== user.id) {
        const { data: teamRow } = await adminClient
            .from('organiser_team')
            .select('privilege')
            .eq('user_id', user.id)
            .eq('organiser_id', organiserId)
            .eq('status', 'active')
            .maybeSingle()

        if (!teamRow || teamRow.privilege === 'door_staff') {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
    }

    const { data: event } = await adminClient
        .from('events')
        .select('id, status, organiser_id')
        .eq('id', params.id)
        .single()

    if (!event) return NextResponse.json({ error: 'Event not found.' }, { status: 404 })
    if (event.organiser_id !== organiserId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (event.status !== 'draft') {
        return NextResponse.json(
            { error: 'Only draft events can be deleted directly. Use the delete request for a published event.' },
            { status: 409 }
        )
    }

    const { count: bookingCount } = await adminClient
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('event_id', event.id)

    if (bookingCount && bookingCount > 0) {
        return NextResponse.json(
            { error: 'This event has bookings and can only be deleted via admin review.' },
            { status: 409 }
        )
    }

    const { error: ticketTypesError } = await adminClient.from('ticket_types').delete().eq('event_id', event.id)
    if (ticketTypesError) {
        return NextResponse.json({ error: 'Failed to delete event.' }, { status: 500 })
    }

    const { error: deleteError } = await adminClient.from('events').delete().eq('id', event.id)
    if (deleteError) {
        return NextResponse.json({ error: 'Failed to delete event.' }, { status: 500 })
    }

    await logAuditAction({
        actorId: user.id,
        action: 'organiser_deleted_empty_draft',
        entityType: 'event',
        entityId: event.id,
    })

    return NextResponse.json({ success: true })
}
