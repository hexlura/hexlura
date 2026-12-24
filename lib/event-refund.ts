import { createAdminClient } from '@/lib/supabase/admin'
import { reversePromoterEarningsForBooking } from '@/lib/promoter-earnings'
import { sendEventCancelledEmail } from '@/lib/email'
import { notifyHoldersTicketVoided } from '@/lib/tickets/transfer-server'
import { notifyAdmins } from '@/lib/notify-admins'
import { refundPayment } from '@/lib/stripe-refund'
import { isFreeBooking, isStripePaymentIntent } from '@/lib/payment-intent'

// An event that has already run (or was marked ended). Refunding its buyers
// would hand back money for a night they attended, so deletion flows must not.
export function isEventOver(e: { status?: string | null; start_at: string; end_at?: string | null }): boolean {
    if (e.status === 'ended') return true
    return new Date(e.end_at ?? e.start_at).getTime() < Date.now()
}

interface RefundResult {
    refundedCount: number
    totalRefundedPence: number
    failedBookingRefs: string[]
}

// Refunds every confirmed booking for an event via Stripe, marks them
// refunded, reverses any promoter commission, notifies attendees in-app and
// by email. Shared by the admin "cancel event" action and the event/account
// deletion-approval flows, which both need to make ticket-holders whole
// before the event (or organiser) disappears.
export async function refundAllBookingsForEvent(eventId: string): Promise<RefundResult> {
    const adminClient = createAdminClient()

    const { data: event } = await adminClient
        .from('events')
        .select('title, start_at, organiser_id')
        .eq('id', eventId)
        .single()

    const { data: bookings } = await adminClient
        .from('bookings')
        .select('id, booking_ref, user_id, total_pence, ticket_subtotal_pence, discount_pence, stripe_payment_intent_id')
        .eq('event_id', eventId)
        .eq('status', 'confirmed')

    // Direct charges live on the organiser's own Stripe account: refunds must be made there.
    let organiserStripeAccount: string | null = null
    if (event?.organiser_id) {
        const { data: op, error: opErr } = await adminClient.from('organiser_profiles').select('stripe_account_id').eq('id', event.organiser_id).maybeSingle()
        if (opErr) console.error('Could not read organiser Stripe account for refunds:', opErr.message)
        organiserStripeAccount = (op as { stripe_account_id?: string | null } | null)?.stripe_account_id ?? null
    }

    let refundedCount = 0
    let totalRefundedPence = 0
    const failedBookingRefs: string[] = []

    for (const booking of (bookings || []) as { id: string; booking_ref: string; user_id: string | null; total_pence: number | null; ticket_subtotal_pence: number | null; discount_pence: number | null; stripe_payment_intent_id: string | null }[]) {
        // Hexlura's rule: only the ticket price is refunded. The booking fee and the order
        // processing fee are never refunded, even when the whole event is cancelled.
        const ticketNetPence = Math.max(0, (booking.ticket_subtotal_pence || 0) - (booking.discount_pence || 0))
        // A failed Stripe refund must not fall through to marking the booking
        // refunded and telling the buyer their money is on its way — that
        // voids their tickets for a refund that never happened. Skip this
        // booking (leave it 'confirmed') and keep processing the rest so one
        // failure doesn't stall refunding everyone else.
        // Free bookings (placeholder `free-<uuid>` id, nothing paid): there is nothing to
        // refund, and asking Stripe about the placeholder fails, which used to leave them
        // Confirmed and raise a false "refund failed" alert. Just cancel them. (Tickets
        // follow their booking's status; booking_items has no status column.)
        if (isFreeBooking(booking)) {
            await adminClient.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id).eq('status', 'confirmed')
            if (booking.user_id) {
                const { error: freeNotifyErr } = await adminClient.from('notifications').insert({
                    user_id: booking.user_id,
                    type: 'event_cancelled',
                    title: 'Event cancelled',
                    body: `${event?.title ?? 'An event'} has been cancelled. Your free tickets are no longer valid.`,
                    link: '/bookings',
                })
                if (freeNotifyErr) console.error('Failed to insert event_cancelled notification:', freeNotifyErr.message)
            }
            continue
        }
        if (isStripePaymentIntent(booking.stripe_payment_intent_id) && ticketNetPence > 0) {
            try {
                // Ticket price only; also takes the organiser's share back on destination charges.
                await refundPayment({
                    paymentIntentId: booking.stripe_payment_intent_id,
                    amountPence: ticketNetPence,
                    ticketNetPence,
                    bookingRef: booking.booking_ref,
                    fallbackStripeAccount: organiserStripeAccount,
                })
            } catch (err) {
                console.error(`Stripe refund failed for booking ${booking.booking_ref}:`, err)
                failedBookingRefs.push(booking.booking_ref)
                continue
            }
        }
        // Conditional: the Stripe refund webhook may already have flipped this booking and reversed
        // its promoter earnings — doing that twice would double a clawback.
        const { data: flipped } = await adminClient.from('bookings').update({ status: 'refunded' }).eq('id', booking.id).neq('status', 'refunded').select('id')
        if (flipped && flipped.length > 0) await reversePromoterEarningsForBooking(booking.id)
        // People holding a ticket sent to them from this order get an in-app notice; the event
        // cancellation email below already reaches them by email.
        if (flipped && flipped.length > 0) await notifyHoldersTicketVoided(booking.id, { email: false })

        if (booking.user_id) {
            // Awaited: a Supabase query only runs when awaited, so the old `void` insert never saved.
            // A failed alert is logged and does not undo the action itself.
            const { error: eventCancelledNotifyErr } = await adminClient.from('notifications').insert({
                user_id: booking.user_id,
                type: 'event_cancelled',
                title: 'Event cancelled',
                body: `${event?.title ?? 'An event'} has been cancelled. If you paid, a refund of the ticket price is on its way (booking and order fees are non-refundable).`,
                link: '/bookings',
            })
            if (eventCancelledNotifyErr) console.error('Failed to insert event_cancelled notification:', eventCancelledNotifyErr.message)
        }

        refundedCount++
        totalRefundedPence += ticketNetPence
    }

    if (failedBookingRefs.length) {
        await notifyAdmins({
            type: 'refund_failed',
            title: 'Some refunds failed during event cancellation',
            body: `${failedBookingRefs.length} booking(s) for ${event?.title ?? 'this event'} could not be refunded via Stripe and were left as confirmed: ${failedBookingRefs.join(', ')}. Refund these manually.`,
            link: '/admin/bookings',
        })
    }

    try {
        const { data: allItems } = await adminClient
            .from('booking_items')
            .select('attendee_email')
            .in('booking_id', (bookings || []).map(b => b.id))

        const emails = Array.from(new Set((allItems || []).map(i => i.attendee_email).filter(Boolean))) as string[]
        const hasPaidTickets = (bookings || []).some(b => (b.total_pence || 0) > 0)
        const eventDate = event?.start_at
            ? new Date(event.start_at).toLocaleDateString('en-GB', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
              })
            : ''

        if (emails.length) {
            await sendEventCancelledEmail({
                emails,
                eventTitle: event?.title ?? 'Your event',
                eventDate,
                hasPaidTickets,
            })
        }
    } catch (err) {
        console.error('Failed to send cancellation emails:', err)
    }

    return { refundedCount, totalRefundedPence, failedBookingRefs }
}
