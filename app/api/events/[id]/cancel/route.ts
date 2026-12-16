import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendEventCancelledEmail } from '@/lib/email'
import { logAuditAction } from '@/lib/audit'
import { isFreeBooking } from '@/lib/payment-intent'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: organiser } = await adminClient
        .from('organiser_profiles').select('id').eq('user_id', user.id).single()
    if (!organiser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { data: event } = await adminClient
        .from('events')
        .select('id, title, slug, start_at, end_at, status')
        .eq('id', params.id)
        .eq('organiser_id', organiser.id)
        .single()
    if (!event) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // An event that already ran (or was already cancelled/deleted) must never be
    // cancelled: it would email every attendee a bogus cancellation and refund promise.
    const blockedReason = ['ended', 'cancelled', 'deleted'].includes(event.status)
        ? `event is ${event.status}`
        : new Date(event.end_at ?? event.start_at).getTime() < Date.now()
            ? 'event has already taken place'
            : null
    if (blockedReason) {
        await logAuditAction({
            actorId: user.id,
            action: 'cancel_event_blocked',
            entityType: 'event',
            entityId: event.id,
            metadata: { source: 'organiser', eventTitle: event.title, reason: blockedReason },
        })
        return NextResponse.json({ error: `Cannot cancel: ${blockedReason}` }, { status: 409 })
    }

    const { error: cancelError } = await adminClient.from('events').update({ status: 'cancelled' }).eq('id', params.id)
    if (cancelError) {
        console.error('Failed to cancel event:', cancelError)
        return NextResponse.json({ error: 'Failed to cancel event.' }, { status: 500 })
    }

    await logAuditAction({
        actorId: user.id,
        action: 'cancel_event',
        entityType: 'event',
        entityId: event.id,
        metadata: { source: 'organiser', eventTitle: event.title, previousStatus: event.status },
    })

    let voidFailed = false
    try {
        const { data: bookings } = await adminClient
            .from('bookings')
            .select('id, user_id, total_pence, stripe_payment_intent_id')
            .eq('event_id', params.id)
            .eq('status', 'confirmed')

        const bookingList = (bookings || []) as { id: string; user_id: string; total_pence: number | null; stripe_payment_intent_id: string | null }[]
        const bookingIds = bookingList.map(b => b.id)

        // Void only free bookings (nothing was paid, so nothing to refund). Paid bookings
        // stay 'confirmed' on purpose: the buyer's refund request and the admin refund
        // (refundAllBookingsForEvent) only act on confirmed bookings, so voiding them here
        // would strand the buyer's money. The buyer's bookings page shows them under
        // Cancelled with an "Event cancelled" badge instead (DEV-59).
        // Free checkouts carry a `free-<uuid>` placeholder payment id, so "no payment id"
        // alone missed every one of them and left them Confirmed (DEV-59 / NEW-8).
        const freeIds = bookingList
            .filter(isFreeBooking)
            .map(b => b.id)
        if (freeIds.length) {
            const { error: bookingsErr } = await adminClient.from('bookings').update({ status: 'cancelled' }).in('id', freeIds)
            if (bookingsErr) { console.error('[cancel-event] free bookings not voided:', bookingsErr); voidFailed = true }
            const { error: itemsErr } = await adminClient.from('booking_items').update({ status: 'cancelled' }).in('booking_id', freeIds)
            if (itemsErr) { console.error('[cancel-event] free tickets not voided:', itemsErr); voidFailed = true }
        }

        // DEV-59: these inserts were fired with `void`, and a Supabase query only
        // runs when awaited, so buyers never got the in-app "Event cancelled" alert.
        const alertRows = bookingList
            .filter(b => b.user_id)
            .map(b => ({
                user_id: b.user_id,
                type: 'event_cancelled',
                title: 'Event cancelled',
                body: `${event.title} has been cancelled. If you paid for tickets, we'll be in touch about your refund.`,
                link: '/bookings',
            }))
        if (alertRows.length) {
            const { error: alertErr } = await adminClient.from('notifications').insert(alertRows)
            if (alertErr) console.error('[cancel-event] buyer alerts not saved:', alertErr)
        }

        if (bookingIds.length) {
            const { data: items } = await adminClient
                .from('booking_items')
                .select('attendee_email')
                .in('booking_id', bookingIds)

            const emails = Array.from(new Set((items || []).map(i => i.attendee_email).filter(Boolean))) as string[]

            const hasPaidTickets = bookingList.some(b => (b.total_pence ?? 0) > 0)
            const eventDate = new Date(event.start_at).toLocaleDateString('en-GB', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
            })

            if (emails.length) {
                await sendEventCancelledEmail({ emails, eventTitle: event.title, eventDate, hasPaidTickets })
            }
        }
    } catch (err) {
        console.error('Failed to send cancellation emails:', err)
    }

    // The event itself is cancelled and buyers were told, but a failed void must not
    // be reported as a clean success.
    if (voidFailed) {
        return NextResponse.json({ error: 'Event cancelled, but some free bookings could not be marked cancelled. Please contact support.' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
}
