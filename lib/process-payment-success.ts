import Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe } from '@/lib/stripe'
import { refundPayment } from '@/lib/stripe-refund'
import { render } from '@react-email/components'
import BookingConfirmation from '@/emails/booking-confirmation'
import NewBookingOrganiser from '@/emails/new-booking-organiser'
import { Resend } from 'resend'
import { isOrganiserNewBookingEmailOn } from '@/lib/email-switches'
import { randomUUID } from 'crypto'
import { autoFollowOrganiser } from '@/lib/auto-follow'
import { buildTicketDescriptors, type BookingItemRow } from '@/lib/tickets/descriptors'
import { generateTicketPdf } from '@/lib/tickets/generateTicketPdf'
import { sendMetaEvent } from '@/lib/meta-capi'
import { notifyAdmins } from '@/lib/notify-admins'
import { notifyStockLevelIfCrossed } from '@/lib/notify-stock'
import { getOrganiserNotificationPrefs } from '@/lib/organiser-notification-prefs'
import { saveBookingExtras } from '@/lib/booking-extras'
import { parseHeardFrom } from '@/lib/heard-from'
import { TRACKING_CODE_RE } from '@/lib/tracking-links'
import { revealVenue } from '@/lib/venue-private'

function getResend() {
    return new Resend(process.env.RESEND_API_KEY || 'placeholder')
}

/**
 * Shared by both webhook endpoints: the platform webhook (app/api/webhooks/stripe/route.ts)
 * for destination/platform charges, and the Connect webhook
 * (app/api/webhooks/stripe/connect/route.ts) for direct charges, whose
 * payment_intent.succeeded events fire on the connected account instead of the
 * platform. `stripeAccountId` is only passed for the latter — refunds on a
 * direct-charge PaymentIntent must be scoped to the connected account it lives on.
 */
export async function processPaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent, stripeAccountId?: string) {
    const supabase = createAdminClient()
    const meta = paymentIntent.metadata
    const stripeOptions = stripeAccountId ? { stripeAccount: stripeAccountId } : undefined

    const eventId = meta.event_id
    const userId = meta.user_id
    const ticketSubtotalPence = parseInt(meta.ticket_subtotal_pence)
    const bookingFeePence = parseInt(meta.booking_fee_pence)
    const discountPence = parseInt(meta.discount_pence)
    const promoCodeId = meta.promo_code_id || null
    const organiserStripeAccountId = meta.organiser_stripe_account_id || null
    const useDestinationCharge = meta.use_destination_charge === 'true'
    const orderProcessingFeePence = meta.order_processing_fee_pence ? parseInt(meta.order_processing_fee_pence) : 0
    const items: { ticket_type_id: string; quantity: number }[] = JSON.parse(meta.items)
    const attendeeName = meta.attendee_name
    const attendeeEmail = meta.attendee_email
    const promoterId = meta.promoter_id || null
    const promoterCommissionPercent = meta.promoter_commission_percent ? parseFloat(meta.promoter_commission_percent) : null
    const promoterCommissionPence = meta.promoter_commission_pence ? parseInt(meta.promoter_commission_pence) : null
    const commissionWithheldPence = meta.promoter_commission_withheld_pence ? parseInt(meta.promoter_commission_withheld_pence) : 0
    const followOrganiser = meta.follow_organiser === 'true'

    if (!eventId || !userId) {
        console.error('Missing required metadata in payment_intent:', paymentIntent.id)
        return
    }

    // Idempotency: skip if booking already exists for this PaymentIntent
    const { data: existing } = await supabase
        .from('bookings')
        .select('id')
        .eq('stripe_payment_intent_id', paymentIntent.id)
        .maybeSingle()

    if (existing) {
        console.log('Booking already exists for payment_intent:', paymentIntent.id)
        return
    }

    const totalPence = ticketSubtotalPence - discountPence + bookingFeePence + orderProcessingFeePence

    // Final availability check — refund if oversold
    for (const item of items) {
        const { data: ticketType } = await supabase
            .from('ticket_types')
            .select('quantity_total, quantity_sold, name')
            .eq('id', item.ticket_type_id)
            .single()

        if (!ticketType) {
            console.error(`Ticket type ${item.ticket_type_id} not found — refunding`)
            await refundPayment({ paymentIntentId: paymentIntent.id, stripeOptions })
            return
        }

        const available = ticketType.quantity_total - ticketType.quantity_sold
        if (item.quantity > available) {
            console.error(`Oversold: ${ticketType.name} — refunding`)
            await refundPayment({ paymentIntentId: paymentIntent.id, stripeOptions })
            return
        }
    }

    // Create booking
    const { data: booking, error: bookingError } = await supabase
        .from('bookings')
        .insert({
            user_id: userId,
            event_id: eventId,
            status: 'confirmed',
            ticket_subtotal_pence: ticketSubtotalPence,
            booking_fee_pence: bookingFeePence,
            order_processing_fee_pence: orderProcessingFeePence,
            discount_pence: discountPence,
            total_pence: totalPence,
            promo_code_id: promoCodeId,
            stripe_payment_intent_id: paymentIntent.id,
            payment_method: paymentIntent.payment_method_types?.[0] || 'card',
            confirmed_at: new Date().toISOString(),
            needs_manual_payout: !organiserStripeAccountId,
            promoter_id: promoterId,
            promoter_commission_percent: promoterCommissionPercent,
            promoter_commission_pence: promoterCommissionPence,
        })
        .select('id, booking_ref, event_id, ticket_access_token')
        .single()

    if (bookingError || !booking) {
        console.error('Failed to create booking:', bookingError?.message)
        return
    }

    console.log('Booking created:', booking.booking_ref)

    // HX-51 / HX-27: "How did you hear" + tracking link, in a separate best-effort update
    await saveBookingExtras(booking.id, eventId, {
        heardFrom: parseHeardFrom(meta.heard_from),
        trackingCode: meta.tracking_code && TRACKING_CODE_RE.test(meta.tracking_code) ? meta.tracking_code : null,
    })

    // Promoter earnings ledger — best-effort, isolated try/catch.
    // The UNIQUE(booking_id) constraint makes this idempotent on Stripe retries.
    if (promoterId) {
        try {
            // Re-validate the assignment is still active (could have been removed mid-flight)
            const { data: assignment } = await supabase
                .from('promoter_event_assignments')
                .select('organiser_id')
                .eq('promoter_id', promoterId)
                .eq('event_id', eventId)
                .eq('status', 'active')
                .maybeSingle()

            if (assignment) {
                await supabase.from('promoter_earnings').insert({
                    promoter_id: promoterId,
                    booking_id: booking.id,
                    event_id: eventId,
                    organiser_id: assignment.organiser_id,
                    ticket_subtotal_pence: ticketSubtotalPence,
                    commission_percent: promoterCommissionPercent ?? 0,
                    commission_pence: promoterCommissionPence ?? 0,
                    status: 'pending',
                })
            } else {
                console.warn('Promoter assignment no longer active; skipping earnings row for booking', booking.id)
                // Stripe already withheld this via application_fee_amount at checkout time (the
                // assignment was active then). With no earnings row, that money has no owner —
                // flag it so an admin can manually reconcile instead of it silently staying with
                // the platform as if it were ordinary fee revenue.
                if (commissionWithheldPence > 0) {
                    await notifyAdmins({
                        type: 'promoter_commission_untracked',
                        title: 'Promoter commission withheld with no ledger row',
                        body: `Booking ${booking.booking_ref}: £${(commissionWithheldPence / 100).toFixed(2)} was withheld for promoter ${promoterId} at checkout, but their event assignment was no longer active by confirmation — needs manual reconciliation.`,
                        link: '/admin/financials',
                    })
                }
            }
        } catch (err) {
            console.error('Failed to insert promoter_earnings:', err)
        }
    }

    // Update profile phone if provided
    const attendeePhone = meta.attendee_phone
    if (attendeePhone && userId) {
        await supabase.from('profiles').update({ phone: attendeePhone }).eq('id', userId)
    }

    // Mark reservations as confirmed for this user
    for (const item of items) {
        await supabase
            .from('reservations')
            .update({ status: 'confirmed' })
            .eq('user_id', userId)
            .eq('ticket_type_id', item.ticket_type_id)
            .in('status', ['active', 'confirmed'])
    }

    // Insert booking_items. Tracks which ticket types already had quantity_sold incremented in
    // this loop so a later item being oversold can release them — otherwise a cancelled/refunded
    // booking leaves earlier items' stock permanently incremented (a leak that never recovers).
    const incrementedItems: { ticket_type_id: string; quantity: number }[] = []
    for (const item of items) {
        const { data: ticketType } = await supabase
            .from('ticket_types')
            .select('price_pence, is_group, group_size, name, quantity_total, quantity_sold')
            .eq('id', item.ticket_type_id)
            .single()

        const tt = ticketType as {
            price_pence: number; is_group?: boolean; group_size?: number
            name: string; quantity_total: number; quantity_sold: number
        } | null

        if (tt?.is_group && (tt.group_size || 1) > 1) {
            const totalMembers = item.quantity * (tt.group_size || 1)
            for (let g = 1; g <= totalMembers; g++) {
                const { error: insertErr } = await supabase.from('booking_items').insert({
                    booking_id: booking.id,
                    ticket_type_id: item.ticket_type_id,
                    quantity: 1,
                    unit_price_pence: tt.price_pence || 0,
                    attendee_name: attendeeName,
                    attendee_email: attendeeEmail,
                    qr_code: randomUUID(),
                })
                if (insertErr) {
                    console.error('Failed to insert group booking_item:', insertErr.message)
                    throw new Error(`booking_item insert failed: ${insertErr.message}`)
                }
            }
        } else {
            // Insert one row per individual ticket so each has its own unique QR code
            for (let t = 0; t < item.quantity; t++) {
                const { error: insertErr } = await supabase.from('booking_items').insert({
                    booking_id: booking.id,
                    ticket_type_id: item.ticket_type_id,
                    quantity: 1,
                    unit_price_pence: tt?.price_pence || 0,
                    attendee_name: attendeeName,
                    attendee_email: attendeeEmail,
                    qr_code: randomUUID(),
                })
                if (insertErr) {
                    console.error('Failed to insert booking_item:', insertErr.message)
                    throw new Error(`booking_item insert failed: ${insertErr.message}`)
                }
            }
        }

        // Update quantity_sold — RPC does the check-and-increment atomically so
        // concurrent sales for the same ticket type can't overwrite each other.
        const { data: incremented, error: rpcError } = await supabase.rpc('increment_quantity_sold', {
            p_ticket_type_id: item.ticket_type_id,
            p_quantity: item.quantity,
        })
        if (rpcError) {
            // RPC itself failed (e.g. missing function) — fall back so a sale is never lost,
            // at the cost of losing the atomicity guarantee for this one update.
            const { data: current } = await supabase
                .from('ticket_types')
                .select('quantity_sold')
                .eq('id', item.ticket_type_id)
                .single()
            await supabase
                .from('ticket_types')
                .update({ quantity_sold: (current?.quantity_sold ?? 0) + item.quantity })
                .eq('id', item.ticket_type_id)
            incrementedItems.push({ ticket_type_id: item.ticket_type_id, quantity: item.quantity })
            if (tt) {
                void notifyStockLevelIfCrossed(supabase, {
                    ticketTypeId: item.ticket_type_id,
                    quantitySoldBefore: current?.quantity_sold ?? 0,
                    quantitySoldAfter: (current?.quantity_sold ?? 0) + item.quantity,
                    quantityTotal: tt.quantity_total,
                    ticketTypeName: tt.name,
                    eventId,
                })
            }
        } else if (incremented === false) {
            // RPC ran fine and correctly refused — no capacity left. Release any earlier items in
            // this same order that already incremented, then refund and cancel.
            console.error(`Oversold on commit: ${item.ticket_type_id} — refunding and cancelling booking ${booking.id}`)
            for (const done of incrementedItems) {
                const { error: relErr } = await supabase.rpc('release_quantity_sold', {
                    p_ticket_type_id: done.ticket_type_id,
                    p_quantity: done.quantity,
                })
                if (relErr) console.error(`Failed to release stock for ${done.ticket_type_id}:`, relErr.message)
            }
            await refundPayment({ paymentIntentId: paymentIntent.id, stripeOptions })
            await supabase.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id)
            return
        } else {
            incrementedItems.push({ ticket_type_id: item.ticket_type_id, quantity: item.quantity })
            if (tt) {
                void notifyStockLevelIfCrossed(supabase, {
                    ticketTypeId: item.ticket_type_id,
                    quantitySoldBefore: tt.quantity_sold,
                    quantitySoldAfter: tt.quantity_sold + item.quantity,
                    quantityTotal: tt.quantity_total,
                    ticketTypeName: tt.name,
                    eventId,
                })
            }
        }
    }

    // Increment promo code usage + record the redemption (max_uses_per_customer enforcement)
    if (promoCodeId) {
        // One atomic statement, so concurrent payments can't overwrite each other's count. The payment
        // already succeeded, so the use is always recorded (cap not enforced here).
        const { error: promoErr } = await supabase.rpc('redeem_promo_code', { p_promo_id: promoCodeId, p_enforce_cap: false })
        if (promoErr) console.error(`Promo usage count failed for ${promoCodeId}:`, promoErr.message)
        await supabase.from('promo_code_redemptions').insert({
            promo_code_id: promoCodeId,
            booking_id: booking.id,
            user_id: userId,
            email: attendeeEmail,
            discount_pence: discountPence,
        })
    }

    // Platform model: if use_destination_charge (or a direct charge), Stripe already
    // split/settled the funds at charge time. Only fall back to a manual transfer if
    // this was neither — i.e. a plain platform charge for an organiser who has a
    // connected account but isn't (or is no longer) allowed to use it.
    if (organiserStripeAccountId && !useDestinationCharge) {
        const transferAmount = ticketSubtotalPence - discountPence - commissionWithheldPence
        if (transferAmount > 0) {
            try {
                const transfer = await getStripe().transfers.create({
                    amount: transferAmount,
                    currency: 'gbp',
                    destination: organiserStripeAccountId,
                    transfer_group: booking.booking_ref,
                })
                // Recorded so a later transfer.reversed webhook can find this booking —
                // it only matches against payouts.stripe_transfer_id otherwise.
                await supabase
                    .from('bookings')
                    .update({ manual_transfer_id: transfer.id })
                    .eq('id', booking.id)
            } catch (err) {
                console.error('Stripe transfer failed — marking for manual payout:', err)
                await supabase
                    .from('bookings')
                    .update({ needs_manual_payout: true })
                    .eq('id', booking.id)
            }
        }
    }

    // Meta Conversions API — server-side Purchase so ad attribution survives ad blockers,
    // iOS tracking limits and buyers who close the tab before the success page loads.
    // event_id = booking_ref, matching the browser Pixel's eventID so Meta dedupes the pair.
    // Free bookings (£0) are skipped: a zero-value Purchase would poison ad optimisation.
    // HX-54: only for buyers who accepted cookies at checkout (meta_consent '1'). Declined, no
    // answer, or a payment started before this rule (no flag) sends nothing to Meta.
    if (totalPence > 0 && meta.meta_consent === '1') {
        await sendMetaEvent({
            eventName: 'Purchase',
            eventId: booking.booking_ref,
            sourceUrl: meta.meta_source_url || null,
            user: {
                email: attendeeEmail,
                phone: meta.attendee_phone,
                fullName: attendeeName,
                externalId: userId,
                fbp: meta.meta_fbp || null,
                fbc: meta.meta_fbc || null,
                ip: meta.meta_ip || null,
                userAgent: meta.meta_ua || null,
            },
            custom: {
                value: totalPence / 100,
                currency: 'GBP',
                content_ids: [eventId],
                content_type: 'product',
                num_items: items.reduce((n, i) => n + i.quantity, 0),
                order_id: booking.booking_ref,
            },
        })
    }

    // Send confirmation email
    const { data: eventRow } = await supabase
        .from('events')
        .select('title, category, start_at, end_at, venue_name, venue_address, organiser_id')
        .eq('id', eventId)
        .single()
    // HX-19: the buyer's email always carries the full address, hidden from the public or not
    const eventData = await revealVenue(eventId, eventRow)

    if (eventData && attendeeEmail) {
        const eventDate = new Intl.DateTimeFormat('en-GB', {
            weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        }).format(new Date(eventData.start_at))

        const startTime = new Intl.DateTimeFormat('en-GB', {
            hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Europe/London',
        }).format(new Date(eventData.start_at))

        const endTime = eventData.end_at
            ? new Intl.DateTimeFormat('en-GB', {
                hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Europe/London',
            }).format(new Date(eventData.end_at))
            : null

        const eventTime = endTime ? `${startTime} - ${endTime} UK Time` : `${startTime} UK Time`

        const ticketItems: { name: string; quantity: number; price: string; pricePence: number }[] = []
        for (const item of items) {
            const { data: tt } = await supabase
                .from('ticket_types')
                .select('name, price_pence')
                .eq('id', item.ticket_type_id)
                .single()
            if (tt) {
                ticketItems.push({
                    name: tt.name,
                    quantity: item.quantity,
                    price: `£${((tt.price_pence * item.quantity) / 100).toFixed(2)}`, // organiser email: ticket price only
                    pricePence: tt.price_pence * item.quantity,
                })
            }
        }

        // Only follow if the buyer explicitly opted in at checkout
        if (followOrganiser) void autoFollowOrganiser(userId, eventData.organiser_id)

        // Buyer confirmation email — one PDF ticket attached per physical ticket,
        // so guests (anonymous-auth, single-browser session) can access their QR
        // codes straight from the email with no login required.
        try {
            const { data: itemRows } = await supabase
                .from('booking_items')
                .select('id, qr_code, quantity, ticket_type:ticket_types(name, is_group, group_size)')
                .eq('booking_id', booking.id)

            const { data: orgProfileForPdf } = await supabase
                .from('organiser_profiles')
                .select('org_name')
                .eq('id', eventData.organiser_id)
                .single()

            const descriptors = buildTicketDescriptors((itemRows || []) as unknown as BookingItemRow[], booking.booking_ref)

            const attachments = await Promise.all(descriptors.map(async (descriptor, i) => {
                const pdfBuffer = await generateTicketPdf({
                    eventName: eventData.title,
                    eventCategory: eventData.category || undefined,
                    eventDate,
                    eventTime,
                    venueName: eventData.venue_name || 'TBC',
                    venueAddress: eventData.venue_address || '',
                    organiserName: orgProfileForPdf?.org_name,
                    bookingRef: booking.booking_ref,
                    holderName: attendeeName || 'Ticket Holder',
                    ticketName: descriptor.ticketName,
                    token: descriptor.token,
                    isCancelled: false,
                    ticketIndex: i + 1,
                    ticketTotal: descriptors.length,
                })
                return {
                    filename: `${booking.booking_ref}-ticket-${i + 1}-of-${descriptors.length}.pdf`,
                    content: pdfBuffer,
                }
            }))

            const html = await render(BookingConfirmation({
                buyerName: attendeeName || 'Valued Customer',
                eventName: eventData.title,
                eventDate,
                eventTime,
                venueName: eventData.venue_name || 'TBC',
                venueAddress: eventData.venue_address || '',
                bookingRef: booking.booking_ref,
                ticketItems,
                bookingFeePence,
                processingFeePence: orderProcessingFeePence,
                discountPence,
                totalPaid: `£${(totalPence / 100).toFixed(2)}`,
                downloadUrl: `https://www.hexlura.com/api/tickets/${booking.booking_ref}/pdf?token=${booking.ticket_access_token}`,
            }))

            await getResend().emails.send({
                from: 'Hexlura <noreply@hexlura.com>',
                to: attendeeEmail,
                subject: `Your tickets for ${eventData.title} are confirmed! 🎉`,
                html,
                attachments,
            })
        } catch (err) {
            console.error('Failed to send booking confirmation email:', err)
        }

        // Notify organiser — in-app + email
        try {
            const { data: orgProfile } = await supabase
                .from('organiser_profiles')
                .select('org_name, user_id')
                .eq('id', eventData.organiser_id)
                .single()

            if (orgProfile) {
                // DEV-45: awaited — a Supabase query is only sent when awaited/then'd, so the old
                // `void supabase.from(...).insert()` never reached the database.
                const prefs = await getOrganiserNotificationPrefs(supabase, eventData.organiser_id)
                if (prefs.new_booking) {
                    const { error: notifyErr } = await supabase.from('notifications').insert({
                        user_id: orgProfile.user_id,
                        type: 'new_booking',
                        title: 'New booking received',
                        body: `New booking for ${eventData.title}. Ref: ${booking.booking_ref}`,
                        link: `/organiser/events/${eventId}/attendees`,
                    })
                    if (notifyErr) console.error('Failed to insert organiser new_booking notification:', notifyErr.message)
                }

                const { data: organiserUser } = await supabase
                    .from('profiles')
                    .select('email')
                    .eq('id', orgProfile.user_id)
                    .single()

                // Paused to save email quota (lib/email-switches.ts); the in-app alert above still fires.
                if (organiserUser?.email && isOrganiserNewBookingEmailOn()) {
                    const organiserRevenuePence = Math.max(0, ticketSubtotalPence - discountPence)
                    const organiserHtml = await render(NewBookingOrganiser({
                        organiserName: orgProfile.org_name,
                        eventName: eventData.title,
                        eventDate,
                        buyerName: attendeeName || 'Guest',
                        buyerEmail: attendeeEmail,
                        ticketItems,
                        totalRevenue: `£${(organiserRevenuePence / 100).toFixed(2)}`,
                        bookingRef: booking.booking_ref,
                        dashboardUrl: `https://www.hexlura.com/organiser/events/${eventId}/attendees`,
                    }))

                    await getResend().emails.send({
                        from: 'Hexlura <noreply@hexlura.com>',
                        to: organiserUser.email,
                        subject: `New booking for ${eventData.title} — ${booking.booking_ref}`,
                        html: organiserHtml,
                    })
                }
            }
        } catch (err) {
            console.error('Failed to send organiser new booking notification:', err)
        }
    }
}
