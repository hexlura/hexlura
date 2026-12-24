import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'
import { reversePromoterEarningsForBooking } from '@/lib/promoter-earnings'
import { notifyWaitlistForEvent } from '@/lib/waitlist'
import { notifyAdmins } from '@/lib/notify-admins'
import { refundPayment, organiserStripeAccountForBooking } from '@/lib/stripe-refund'
import { Resend } from 'resend'
import { notifyHoldersTicketVoided } from '@/lib/tickets/transfer-server'

function getResend() {
    return new Resend(process.env.RESEND_API_KEY || 'placeholder')
}

function escHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

export async function POST(request: NextRequest) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: profile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!profile || profile.role !== 'admin') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json() as {
        booking_id: string
        refund_request_id: string
        action: 'confirm' | 'deny'
        amount_pence?: number
    }
    const { booking_id, refund_request_id, action, amount_pence } = body

    if (!booking_id || !refund_request_id || !action) {
        return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Verify refund request status is organiser_approved
    const { data: refundReq } = await adminClient
        .from('refund_requests')
        .select('id, status, refund_amount_pence, user_id, booking:bookings ( event:events ( title ) )')
        .eq('id', refund_request_id)
        .single()

    if (!refundReq) return NextResponse.json({ error: 'Refund request not found' }, { status: 404 })

    if (refundReq.status !== 'organiser_approved') {
        return NextResponse.json({ error: 'Refund request has not been approved by organiser' }, { status: 400 })
    }

    if (action === 'deny') {
        await adminClient
            .from('refund_requests')
            .update({ status: 'admin_rejected', resolved_at: new Date().toISOString() })
            .eq('id', refund_request_id)

        await logAuditAction({
            actorId: user.id,
            action: 'admin_deny_refund',
            entityType: 'booking',
            entityId: booking_id,
            metadata: { refund_request_id },
        })

        // Notify buyer refund was denied
        const buyerUserId = refundReq.user_id as string | null
        if (buyerUserId) {
            // Awaited: a Supabase query only runs when awaited, so the old `void` insert never saved.
            // A failed alert is logged and does not undo the action itself.
            const { error: refundDeniedNotifyErr } = await adminClient.from('notifications').insert({
                user_id: buyerUserId,
                type: 'refund_denied',
                title: 'Refund request not approved',
                body: 'Unfortunately your refund request could not be approved. Contact support if you have questions.',
                link: '/bookings',
            })
            if (refundDeniedNotifyErr) console.error('Failed to insert refund_denied notification:', refundDeniedNotifyErr.message)
        }
        if (buyerUserId) {
            void (async () => {
                try {
                    const { data: { user: buyerUser } } = await adminClient.auth.admin.getUserById(buyerUserId)
                    if (!buyerUser?.email) return

                    const refundBookingData = refundReq.booking as unknown as { event: { title: string } | null } | null
                    const eventName = refundBookingData?.event?.title || 'your event'

                    await getResend().emails.send({
                        from: 'Hexlura <noreply@hexlura.com>',
                        to: buyerUser.email,
                        subject: 'Update on your refund request',
                        html: `<p>Hi,</p><p>Unfortunately, your refund request for <strong>${escHtml(eventName)}</strong> could not be approved.</p><p>If you have any questions, please contact <a href="mailto:support@hexlura.com">support@hexlura.com</a>.</p><p>The Hexlura Team</p>`,
                    })
                } catch (err) {
                    console.error('Failed to send refund denied email:', err)
                }
            })()
        }

        return NextResponse.json({ success: true })
    }

    // action === 'confirm'
    const { data: booking } = await adminClient
        .from('bookings')
        .select('id, booking_ref, ticket_subtotal_pence, discount_pence, total_pence, stripe_payment_intent_id, status')
        .eq('id', booking_id)
        .single()

    if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 })

    // Use refund_amount_pence from the request (ticket subtotal only, not booking fee), but
    // never trust the client-supplied amount beyond what was actually paid for tickets — caps
    // against a real overpayment via Stripe if the request/UI-computed amount is ever wrong.
    const maxRefundablePence = Math.max(0, (booking.ticket_subtotal_pence || 0) - (booking.discount_pence || 0))
    const requestedAmount = amount_pence ?? refundReq.refund_amount_pence ?? 0
    const refundAmount = Math.min(requestedAmount, maxRefundablePence)

    // Stripe partial refund for refund_amount_pence only. A failed refund must
    // never fall through to marking the booking refunded and telling the buyer
    // their money is on its way — that leaves them out of pocket with voided
    // tickets and no visible sign anything went wrong. Bail out here instead
    // and leave the request as 'organiser_approved' so it stays actionable.
    if (booking.stripe_payment_intent_id && refundAmount > 0) {
        try {
            // Also takes the organiser's share back on destination charges (see lib/stripe-refund.ts).
            const outcome = await refundPayment({
                paymentIntentId: booking.stripe_payment_intent_id,
                amountPence: refundAmount,
                ticketNetPence: maxRefundablePence,
                bookingRef: booking.booking_ref,
                fallbackStripeAccount: await organiserStripeAccountForBooking(booking_id),
            })
            if (outcome.reversalError) {
                await logAuditAction({
                    actorId: user.id,
                    action: 'refund_transfer_reversal_failed',
                    entityType: 'booking',
                    entityId: booking_id,
                    metadata: { refund_request_id, refund_id: outcome.refund.id, booking_ref: booking.booking_ref, error: outcome.reversalError },
                })
            }
        } catch (err) {
            console.error('Stripe refund failed:', err)
            await logAuditAction({
                actorId: user.id,
                action: 'admin_confirm_refund_failed',
                entityType: 'booking',
                entityId: booking_id,
                metadata: { refund_request_id, amount_pence: refundAmount, booking_ref: booking.booking_ref },
            })
            await notifyAdmins({
                type: 'refund_failed',
                title: 'Refund failed — manual action required',
                body: `Stripe refund of £${(refundAmount / 100).toFixed(2)} for booking ${booking.booking_ref} failed. The booking was NOT marked refunded — check Stripe and retry.`,
                link: '/admin/refunds',
            })
            return NextResponse.json({ error: 'Stripe refund failed. The booking was not marked as refunded — check Stripe and try again.' }, { status: 502 })
        }
    }

    await adminClient
        .from('bookings')
        .update({ status: 'refunded' })
        .eq('id', booking_id)

    await adminClient
        .from('booking_items')
        .update({ status: 'cancelled' })
        .eq('booking_id', booking_id)

    // Anyone holding a ticket that was sent to them from this order is told it no longer works.
    await notifyHoldersTicketVoided(booking_id)

    // Reverse any promoter commission attributed to this booking (full refund)
    await reversePromoterEarningsForBooking(booking_id)

    // Notify waitlisted users that a spot has opened up
    const { data: bookingEvent } = await adminClient
        .from('bookings')
        .select('event_id, event:events(title, slug)')
        .eq('id', booking_id)
        .single()
    if (bookingEvent?.event_id) {
        const ev = bookingEvent.event as unknown as { title: string; slug: string } | null
        if (ev) void notifyWaitlistForEvent(bookingEvent.event_id, ev.title, ev.slug)
    }

    await adminClient
        .from('refund_requests')
        .update({ status: 'admin_approved', resolved_at: new Date().toISOString() })
        .eq('id', refund_request_id)

    await logAuditAction({
        actorId: user.id,
        action: 'admin_confirm_refund',
        entityType: 'booking',
        entityId: booking_id,
        metadata: { amount_pence: refundAmount, booking_ref: booking.booking_ref },
    })

    // Notify buyer refund was processed
    const buyerUserId = refundReq.user_id as string | null
    if (buyerUserId) {
        const refundFormatted2 = `£${(refundAmount / 100).toFixed(2)}`
        // Awaited: a Supabase query only runs when awaited, so the old `void` insert never saved.
        // A failed alert is logged and does not undo the action itself.
        const { error: refundProcessedNotifyErr } = await adminClient.from('notifications').insert({
            user_id: buyerUserId,
            type: 'refund_processed',
            title: `Refund of ${refundFormatted2} processed`,
            body: 'Your refund has been processed. Please allow 5–10 business days for funds to appear.',
            link: '/bookings',
        })
        if (refundProcessedNotifyErr) console.error('Failed to insert refund_processed notification:', refundProcessedNotifyErr.message)
    }
    if (buyerUserId) {
        void (async () => {
            try {
                const { data: { user: buyerUser } } = await adminClient.auth.admin.getUserById(buyerUserId)
                if (!buyerUser?.email) return

                const refundBookingData = refundReq.booking as unknown as { event: { title: string } | null } | null
                const eventName = refundBookingData?.event?.title || 'your event'
                const refundFormatted = `£${(refundAmount / 100).toFixed(2)}`

                await getResend().emails.send({
                    from: 'Hexlura <noreply@hexlura.com>',
                    to: buyerUser.email,
                    subject: `Your refund of ${refundFormatted} has been processed`,
                    html: `<p>Hi,</p><p>Your refund of <strong>${escHtml(refundFormatted)}</strong> for <strong>${escHtml(eventName)}</strong> has been processed.</p><p>Please allow 5–10 business days for the funds to appear on your statement.</p><p>If you have any questions, contact <a href="mailto:support@hexlura.com">support@hexlura.com</a>.</p><p>The Hexlura Team</p>`,
                })
            } catch (err) {
                console.error('Failed to send refund confirmation email:', err)
            }
        })()
    }

    return NextResponse.json({ success: true })
}
