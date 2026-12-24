import { NextResponse, NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe } from '@/lib/stripe'
import { calculateBookingFee, getFeeConfig, getOrganiserFeeRules, resolveFeeConfig, hasCustomBookingFee, hasCustomProcessingFee } from '@/lib/fees'
import { sendBookingConfirmationEmail } from '@/lib/email'
import { getPromoterByReferralCode } from '@/lib/promoter-access'
import { randomUUID } from 'crypto'
import { checkoutLimiter, checkoutUserLimiter, getIP } from '@/lib/rate-limit'
import { autoFollowOrganiser } from '@/lib/auto-follow'
import { computeEligiblePence, type PromoCartLine } from '@/lib/promo-eligibility'
import { isDeductionActive } from '@/lib/promoter-commission'
import { isGuestCheckoutEnabled, GUEST_CHECKOUT_DISABLED_MESSAGE } from '@/lib/guest-checkout'
import { parseCartLines, maxPerOrder, minPerOrder } from '@/lib/checkout-items'
import { findPromoByCode } from '@/lib/promo-lookup'
import { notifyStockLevelIfCrossed } from '@/lib/notify-stock'
import { getOrganiserNotificationPrefs } from '@/lib/organiser-notification-prefs'
import { checkLinkedTickets, isLinkedTicket, type LinkableTicket } from '@/lib/linked-tickets'
import { parseHeardFrom } from '@/lib/heard-from'
import { TRACKING_COOKIE, trackingCodeForEvent } from '@/lib/tracking-links'
import { saveBookingExtras } from '@/lib/booking-extras'
import { revealVenue } from '@/lib/venue-private'

interface CheckoutItem {
    ticket_type_id: string
    quantity: number
}

interface CreateIntentRequest {
    event_id: string
    items: CheckoutItem[]
    promo_code?: string
    promoter_code?: string
    follow_organiser?: boolean
    heard_from?: string
    attendee_details: {
        full_name: string
        email: string
        phone: string
    }
}

export async function POST(request: NextRequest) {
    // Coarse per-IP net against scripted abuse — deliberately generous, since everyone
    // behind the same NAT/office wifi shares it. The per-user check below is the one
    // that caps a single shopper's retries.
    const ip = getIP(request)
    // HX-54: the cookie banner's Accept sets hexlura_consent=accepted (components/analytics/consent.ts)
    const metaConsent = request.cookies.get('hexlura_consent')?.value === 'accepted'
    const { success } = await checkoutLimiter(ip)
    if (!success) {
        return NextResponse.json(
            { error: 'Too many requests. Please try again in a moment.' },
            { status: 429 }
        )
    }

    const body = (await request.json()) as CreateIntentRequest
    const { event_id, promo_code, attendee_details, promoter_code, follow_organiser } = body
    // HX-51 / HX-27: optional extras, saved on the booking after it exists (never block a sale)
    const heardFrom = parseHeardFrom(body.heard_from)
    const trackingCode = trackingCodeForEvent(request.cookies.get(TRACKING_COOKIE)?.value, event_id)

    if (!event_id || !attendee_details?.full_name || !attendee_details?.email) {
        return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Quantities come from the client — only whole numbers ≥ 1, one line per ticket type.
    // (A negative line could otherwise cancel out a positive one and make the order free.)
    const parsed = parseCartLines(body.items)
    if ('error' in parsed) {
        return NextResponse.json({ error: parsed.error }, { status: 400 })
    }
    const items: CheckoutItem[] = parsed.lines

    const supabase = createClient()

    // Get authenticated user
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    // Guest (anonymous-auth) checkout can be switched off by an admin. Enforced here
    // as well as in the UI so a direct API call can't bypass it.
    if (user.is_anonymous && !(await isGuestCheckoutEnabled())) {
        return NextResponse.json({ error: GUEST_CHECKOUT_DISABLED_MESSAGE }, { status: 403 })
    }

    const { success: userOk } = await checkoutUserLimiter(user.id)
    if (!userOk) {
        return NextResponse.json(
            { error: 'Too many requests. Please try again in a moment.' },
            { status: 429 }
        )
    }

    // Verify event exists and is published
    const adminClient = createAdminClient()
    const { data: event } = await supabase
        .from('events')
        .select('*')
        .eq('id', event_id)
        .eq('status', 'published')
        .single()

    if (!event) {
        return NextResponse.json({ error: 'Event not found or not available' }, { status: 404 })
    }

    // Fetch organiser Connect fields via admin client — anon RLS blocks the join
    const { data: orgConnectData } = await adminClient
        .from('organiser_profiles')
        .select('stripe_account_id, stripe_connect_allowed, stripe_charges_enabled')
        .eq('id', event.organiser_id)
        .single()

    // Use platform destination charge only for organisers with Connect fully onboarded + allowed
    const useDestinationCharge = !!(
        orgConnectData?.stripe_account_id &&
        orgConnectData?.stripe_connect_allowed &&
        orgConnectData?.stripe_charges_enabled
    )
    const organiserStripeAccountId = orgConnectData?.stripe_account_id || null
    // This organiser's fee rules: waivers and any admin-set custom fee. Independent of Connect
    // status — works for bank-transfer organisers too. A failed read stops checkout rather than
    // charging a fee that might not be this organiser's.
    let feeRules: Awaited<ReturnType<typeof getOrganiserFeeRules>>
    try {
        feeRules = await getOrganiserFeeRules(event.organiser_id, adminClient)
    } catch (err) {
        console.error('Checkout: organiser fee rules read failed:', err)
        return NextResponse.json({ error: 'Could not prepare your order. Please try again.' }, { status: 503 })
    }
    const bookingFeeExempt = feeRules.bookingFeeExempt
    const processingFeeExempt = feeRules.processingFeeExempt

    // Stop sales after event ends
    if (event.end_at && new Date() > new Date(event.end_at)) {
        return NextResponse.json({ error: 'This event has ended. Tickets are no longer available.' }, { status: 400 })
    }

    // Platform fees from platform_settings, then this organiser's waivers / custom fee on top
    // (lib/fees.ts resolveFeeConfig — the same rule the event page and checkout summary use).
    const feeConfig = resolveFeeConfig(await getFeeConfig(), feeRules)
    const usesCustomFee =
        (!bookingFeeExempt && hasCustomBookingFee(feeRules.override)) ||
        (!processingFeeExempt && hasCustomProcessingFee(feeRules.override))

    // Verify ticket types and calculate prices server-side
    let ticketSubtotalPence = 0
    let totalBookingFeePence = 0
    // Cart lines at server-verified prices, so a promo code scoped to one ticket
    // type — or capped to a number of tickets — is applied against only the
    // portion of the order it actually covers.
    const promoCartLines: PromoCartLine[] = []
    // Every ticket type in the order, as read from the DB, for the linked-ticket check below
    const orderTicketTypes: Record<string, LinkableTicket> = {}

    for (const item of items) {
        const { data: ticketType } = await supabase
            .from('ticket_types')
            .select('*')
            .eq('id', item.ticket_type_id)
            .eq('event_id', event_id)
            .single()

        if (!ticketType) {
            return NextResponse.json({ error: `Ticket type not found: ${item.ticket_type_id}` }, { status: 400 })
        }

        if (!ticketType.is_visible) {
            return NextResponse.json({ error: `Ticket not available: ${ticketType.name}` }, { status: 400 })
        }

        if (item.quantity > maxPerOrder(ticketType)) {
            return NextResponse.json({ error: `You can buy up to ${maxPerOrder(ticketType)} of: ${ticketType.name}` }, { status: 400 })
        }
        if (item.quantity < minPerOrder(ticketType)) {
            return NextResponse.json({ error: `You must buy at least ${minPerOrder(ticketType)} of: ${ticketType.name}` }, { status: 400 })
        }

        // Check sale period
        const now = new Date().toISOString()
        if (ticketType.sale_starts_at && now < ticketType.sale_starts_at) {
            return NextResponse.json({ error: `Sales haven't started for: ${ticketType.name}` }, { status: 400 })
        }
        if (ticketType.sale_ends_at && now > ticketType.sale_ends_at) {
            return NextResponse.json({ error: `Sales ended for: ${ticketType.name}` }, { status: 400 })
        }

        // Availability check — include active reservations from OTHER buyers. The buyer's own hold
        // is for this very purchase, so it must not count against them (it made anyone taking more
        // than half of the remaining tickets fail with "no longer available").
        const reserveClient = createAdminClient()
        const { data: activeReservations } = await reserveClient
            .from('reservations')
            .select('quantity')
            .eq('ticket_type_id', item.ticket_type_id)
            .eq('status', 'active')
            .neq('user_id', user.id)
            .gt('expires_at', new Date().toISOString())

        const reservedQty = activeReservations?.reduce((sum, r) => sum + r.quantity, 0) ?? 0
        const available = ticketType.quantity_total - ticketType.quantity_sold - reservedQty
        if (item.quantity > available) {
            return NextResponse.json(
                { error: `Tickets no longer available for: ${ticketType.name}` },
                { status: 409 }
            )
        }

        orderTicketTypes[ticketType.id] = ticketType

        const linePence = ticketType.price_pence * item.quantity
        ticketSubtotalPence += linePence
        // A free linked ticket (e.g. Child Entry) must not use up a promo code's ticket cap
        if (!(isLinkedTicket(ticketType) && ticketType.price_pence === 0)) {
            promoCartLines.push({
                ticket_type_id: item.ticket_type_id,
                price_pence: ticketType.price_pence,
                quantity: item.quantity,
            })
        }
        totalBookingFeePence += calculateBookingFee(ticketType.price_pence, item.quantity, feeConfig)
    }

    // Linked tickets (e.g. a free Child Entry only with Gold, Silver or Premium): each one must be
    // unlocked by enough ordinary tickets in this same order. Checked here, not only in the UI.
    const linkedError = checkLinkedTickets(items, orderTicketTypes)
    if (linkedError) {
        return NextResponse.json({ error: linkedError }, { status: 400 })
    }

    // Apply promo code if provided
    let discountPence = 0
    let promoCodeId: string | null = null

    if (promo_code) {
        const { promo, error: promoError } = await findPromoByCode(promo_code)
        if (promoError) {
            // Don't silently charge full price when the code may well be valid.
            console.error('Promo lookup failed at checkout:', promoError.message)
            return NextResponse.json({ error: 'Could not apply your promo code. Please try again.' }, { status: 503 })
        }

        if (promo) {
            // A ticket_type_id-scoped code only counts against that ticket type's
            // portion of the cart — not the whole order — and doesn't apply at all
            // if that ticket type isn't in the cart. max_tickets further caps how
            // many individual tickets it covers, so a 100%-off code can't zero out
            // an order of unlimited size.
            const eligiblePence = computeEligiblePence(
                promoCartLines,
                promo.ticket_type_id,
                promo.max_tickets ?? null
            )

            let customerUsesOk = true
            if (promo.max_uses_per_customer !== null) {
                const adminForCheck = createAdminClient()
                // Two separate .eq() queries instead of building a single .or() filter
                // string — avoids interpolating a raw email into a PostgREST filter
                // expression, where an unescaped comma/parenthesis could break the
                // query or manipulate its logic. max() rather than sum() so a single
                // redemption matching both identities isn't double-counted.
                const [byUser, byEmail] = await Promise.all([
                    adminForCheck.from('promo_code_redemptions').select('id', { count: 'exact', head: true })
                        .eq('promo_code_id', promo.id).eq('user_id', user.id),
                    attendee_details.email
                        ? adminForCheck.from('promo_code_redemptions').select('id', { count: 'exact', head: true })
                            .eq('promo_code_id', promo.id).eq('email', attendee_details.email)
                        : Promise.resolve({ count: 0 }),
                ])
                const usesSoFar = Math.max(byUser.count || 0, byEmail.count || 0)
                customerUsesOk = usesSoFar < promo.max_uses_per_customer
            }

            const now = new Date().toISOString()
            const isValid =
                (!promo.valid_from || now >= promo.valid_from) &&
                (!promo.valid_to || now <= promo.valid_to) &&
                (promo.max_uses === null || promo.uses_count < promo.max_uses) &&
                (!promo.event_id || promo.event_id === event_id) &&
                eligiblePence > 0 &&
                ticketSubtotalPence >= (promo.min_order_pence || 0) &&
                customerUsesOk

            if (isValid) {
                if (promo.discount_type === 'percent') {
                    discountPence = Math.round(eligiblePence * promo.discount_value / 100)
                    if (promo.max_discount_pence !== null) {
                        discountPence = Math.min(discountPence, promo.max_discount_pence)
                    }
                } else {
                    discountPence = promo.discount_value
                }
                discountPence = Math.min(discountPence, eligiblePence)
                promoCodeId = promo.id
            }
        }
    }

    if (bookingFeeExempt) totalBookingFeePence = 0
    const orderProcessingFeePence = processingFeeExempt ? 0 : (ticketSubtotalPence > 0 ? feeConfig.processingFeePence : 0)
    const totalPence = ticketSubtotalPence - discountPence + totalBookingFeePence + orderProcessingFeePence

    // Validate promoter referral code (if any) — must have an active assignment for THIS event,
    // and the buyer must not be the promoter themselves.
    let promoterId: string | null = null
    let promoterCommissionPercent: number | null = null
    let promoterCommissionPence: number | null = null
    if (promoter_code) {
        const promoter = await getPromoterByReferralCode(promoter_code)
        if (promoter && promoter.user_id !== user.id) {
            const reserveClient = createAdminClient()
            const { data: assignment } = await reserveClient
                .from('promoter_event_assignments')
                .select('commission_percent')
                .eq('promoter_id', promoter.id)
                .eq('event_id', event_id)
                .eq('status', 'active')
                .maybeSingle()
            if (assignment) {
                promoterId = promoter.id
                promoterCommissionPercent = assignment.commission_percent
                // Commission is on ticket subtotal (after discount), not the booking fee
                const eligiblePence = Math.max(0, ticketSubtotalPence - discountPence)
                promoterCommissionPence = Math.floor(eligiblePence * assignment.commission_percent / 100)
            }
        }
    }

    // Free booking — bypass Stripe entirely. Covers both genuinely £0 ticket types and a
    // promo code that discounts the ticket subtotal down to nothing (discountPence is already
    // capped at ticketSubtotalPence above, so this is never negative).
    if (ticketSubtotalPence - discountPence === 0) {
        const adminClient = createAdminClient()

        // Claim stock and the promo use FIRST, each in one atomic statement, so two people grabbing
        // the last free ticket (or the last use of a capped code) at the same moment can't both win.
        // Anything claimed is given back if a later step fails.
        const claimedStock: { ticket_type_id: string; quantity: number }[] = []
        let promoClaimed = false
        const releaseClaims = async () => {
            for (const c of claimedStock) {
                const { error } = await adminClient.rpc('release_quantity_sold', { p_ticket_type_id: c.ticket_type_id, p_quantity: c.quantity })
                if (error) console.error('Free booking: failed to release stock after error:', error.message)
            }
            if (promoClaimed && promoCodeId) {
                const { error } = await adminClient.rpc('unredeem_promo_code', { p_promo_id: promoCodeId })
                if (error) console.error('Free booking: failed to release promo use after error:', error.message)
            }
        }

        for (const item of items) {
            const { data: ttBefore } = await adminClient
                .from('ticket_types')
                .select('name, quantity_total, quantity_sold')
                .eq('id', item.ticket_type_id)
                .single()

            const { data: ok, error: stockErr } = await adminClient.rpc('increment_quantity_sold', {
                p_ticket_type_id: item.ticket_type_id,
                p_quantity: item.quantity,
            })
            if (stockErr || ok !== true) {
                await releaseClaims()
                if (stockErr) console.error('Free booking: stock claim failed:', stockErr.message)
                return NextResponse.json(
                    { error: stockErr ? 'Could not reserve your tickets. Please try again.' : 'Sorry, these tickets just sold out' },
                    { status: stockErr ? 500 : 409 }
                )
            }
            claimedStock.push(item)
            if (ttBefore) {
                void notifyStockLevelIfCrossed(adminClient, {
                    ticketTypeId: item.ticket_type_id,
                    quantitySoldBefore: ttBefore.quantity_sold,
                    quantitySoldAfter: ttBefore.quantity_sold + item.quantity,
                    quantityTotal: ttBefore.quantity_total,
                    ticketTypeName: ttBefore.name,
                    eventId: event_id,
                })
            }
        }

        if (promoCodeId) {
            const { data: ok, error: promoErr } = await adminClient.rpc('redeem_promo_code', { p_promo_id: promoCodeId, p_enforce_cap: true })
            if (promoErr || ok !== true) {
                await releaseClaims()
                if (promoErr) console.error('Free booking: promo claim failed:', promoErr.message)
                return NextResponse.json(
                    { error: promoErr ? 'Could not apply your promo code. Please try again.' : 'This promo code has been fully used.' },
                    { status: promoErr ? 500 : 409 }
                )
            }
            promoClaimed = true
        }

        const { data: booking, error: bookingError } = await adminClient
            .from('bookings')
            .insert({
                user_id: user.id,
                event_id,
                status: 'confirmed',
                ticket_subtotal_pence: ticketSubtotalPence,
                booking_fee_pence: 0,
                discount_pence: discountPence,
                total_pence: 0,
                promo_code_id: promoCodeId,
                stripe_payment_intent_id: `free-${randomUUID()}`,
                payment_method: 'free',
                order_processing_fee_pence: 0,
                confirmed_at: new Date().toISOString(),
                needs_manual_payout: false,
                promoter_id: promoterId,
                promoter_commission_percent: promoterCommissionPercent,
                promoter_commission_pence: promoterCommissionPence,
            })
            .select('id, booking_ref')
            .single()

        if (bookingError || !booking) {
            await releaseClaims()
            return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
        }

        await saveBookingExtras(booking.id, event_id, { heardFrom, trackingCode })

        // Record the redemption (uses_count was already claimed atomically above) so
        // max_uses_per_customer is enforced on future checkouts.
        if (promoCodeId) {
            await adminClient.from('promo_code_redemptions').insert({
                promo_code_id: promoCodeId,
                booking_id: booking.id,
                user_id: user.id,
                email: attendee_details.email,
                discount_pence: discountPence,
            })
        }

        // Only follow if the buyer explicitly opted in at checkout
        if (follow_organiser) void autoFollowOrganiser(user.id, event.organiser_id)

        for (const item of items) {
            const { data: ticketType } = await adminClient
                .from('ticket_types')
                .select('is_group, group_size, price_pence')
                .eq('id', item.ticket_type_id)
                .single()

            const tt = ticketType as { is_group?: boolean; group_size?: number; price_pence?: number } | null
            const totalRows = (tt?.is_group && (tt.group_size || 1) > 1)
                ? item.quantity * (tt.group_size || 1)
                : item.quantity

            for (let t = 0; t < totalRows; t++) {
                const { error: insertErr } = await adminClient.from('booking_items').insert({
                    booking_id: booking.id,
                    ticket_type_id: item.ticket_type_id,
                    quantity: 1,
                    // Face value, not the discounted amount - booking.discount_pence carries the
                    // discount so the breakdown reads "face value, minus discount" and adds up (DEV-38).
                    unit_price_pence: tt?.price_pence || 0,
                    attendee_name: attendee_details.full_name,
                    attendee_email: attendee_details.email,
                    qr_code: randomUUID(),
                })
                if (insertErr) {
                    console.error('Failed to insert booking_item:', insertErr.message)
                    // Don't leave a half-made free booking holding stock.
                    await adminClient.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id)
                    await releaseClaims()
                    return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
                }
            }
        }

        // Send confirmation email
        const { data: eventInfoRow } = await adminClient
            .from('events')
            .select('title, category, start_at, venue_name, venue_address, organiser_id')
            .eq('id', event_id)
            .single()
        // HX-19: the buyer's email always carries the full address
        const eventInfo = await revealVenue(event_id, eventInfoRow)

        if (eventInfo && attendee_details.email) {
            const eventDate = new Intl.DateTimeFormat('en-GB', {
                weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
            }).format(new Date(eventInfo.start_at))
            const eventTime = new Intl.DateTimeFormat('en-GB', {
                hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London',
            }).format(new Date(eventInfo.start_at))

            const ticketSummary: { name: string; quantity: number; unitPricePence: number }[] = []
            for (const item of items) {
                const { data: tt } = await adminClient
                    .from('ticket_types')
                    .select('name')
                    .eq('id', item.ticket_type_id)
                    .single()
                if (tt) ticketSummary.push({ name: tt.name, quantity: item.quantity, unitPricePence: 0 })
            }

            void sendBookingConfirmationEmail({
                to: attendee_details.email,
                buyerName: attendee_details.full_name,
                bookingRef: booking.booking_ref,
                bookingId: booking.id,
                organiserId: eventInfo.organiser_id,
                eventName: eventInfo.title,
                eventCategory: eventInfo.category || undefined,
                eventDate,
                eventTime,
                venueName: eventInfo.venue_name || 'TBC',
                venueAddress: eventInfo.venue_address || '',
                ticketSummary,
                bookingFeePence: 0,
                discountPence: 0,
                totalPence: 0,
            })
        }

        // Notify buyer: booking confirmed. Awaited (DEV-45): a Supabase query is only sent when
        // awaited/then'd, so the old `void adminClient.from(...).insert()` never ran.
        const { error: buyerNotifyErr } = await adminClient.from('notifications').insert({
            user_id: user.id,
            type: 'booking_confirmed',
            title: 'Booking confirmed!',
            body: `Your booking for ${eventInfo?.title ?? 'the event'} is confirmed. Ref: ${booking.booking_ref}`,
            link: `/bookings/${booking.booking_ref}`,
        })
        if (buyerNotifyErr) console.error('Failed to insert booking_confirmed notification (free booking):', buyerNotifyErr.message)

        // Notify organiser: new booking received
        if (eventInfo) {
            const { data: eventFull } = await adminClient
                .from('events')
                .select('organiser_id')
                .eq('id', event_id)
                .single()
            if (eventFull?.organiser_id) {
                const { data: orgProfile } = await adminClient
                    .from('organiser_profiles')
                    .select('user_id')
                    .eq('id', eventFull.organiser_id)
                    .single()
                const prefs = await getOrganiserNotificationPrefs(adminClient, eventFull.organiser_id)
                if (orgProfile?.user_id && prefs.new_booking) {
                    const { error: orgNotifyErr } = await adminClient.from('notifications').insert({
                        user_id: orgProfile.user_id,
                        type: 'new_booking',
                        title: 'New booking received',
                        body: `A new booking was made for ${eventInfo.title}. Ref: ${booking.booking_ref}`,
                        link: `/organiser/events/${event_id}/attendees`,
                    })
                    if (orgNotifyErr) console.error('Failed to insert new_booking notification (free booking):', orgNotifyErr.message)
                }
            }

            // Promoter earnings ledger row (commission_pence will be 0 on free bookings,
            // but the row still gives the promoter a "tickets sold" stat).
            if (promoterId !== null) {
                const { data: orgIdRow } = await adminClient
                    .from('events')
                    .select('organiser_id')
                    .eq('id', event_id)
                    .single()
                if (orgIdRow?.organiser_id) {
                    try {
                        await adminClient.from('promoter_earnings').insert({
                            promoter_id: promoterId,
                            booking_id: booking.id,
                            event_id,
                            organiser_id: orgIdRow.organiser_id,
                            ticket_subtotal_pence: 0,
                            commission_percent: promoterCommissionPercent ?? 0,
                            commission_pence: promoterCommissionPence ?? 0,
                            status: 'pending',
                        })
                    } catch (err) {
                        console.error('Failed to insert promoter_earnings (free booking):', err)
                    }
                }
            }
        }

        return NextResponse.json({ free: true, booking_ref: booking.booking_ref })
    }

    if (totalPence < 50) {
        return NextResponse.json({ error: 'Order total too low' }, { status: 400 })
    }

    // Create Stripe PaymentIntent.
    // Platform model: if organiser has Connect, Stripe splits the charge automatically —
    // application_fee_amount stays with Hexlura (booking fee + order processing fee),
    // the remainder (ticket subtotal minus any discount) goes to the organiser instantly.
    // When BOTH fees are waived, application_fee_amount would be 0 anyway — but a
    // destination charge is *always* billed to the platform for Stripe's own processing
    // fee regardless of on_behalf_of (confirmed in Stripe's docs), so that case instead
    // uses a genuine direct charge: the PaymentIntent is created directly on the
    // organiser's connected account (via the stripeAccount request option), which is the
    // only charge type where the connected account itself can bear Stripe's own cut.
    // A partial waiver (only one fee off) still leaves the platform collecting some fee
    // revenue, so it stays a normal destination charge and keeps absorbing Stripe's cut.
    const bothFeesExempt = bookingFeeExempt && processingFeeExempt
    const useDirectCharge = useDestinationCharge && bothFeesExempt
    const platformFeePence = totalBookingFeePence + orderProcessingFeePence
    // Promoter commission comes out of the organiser's ticket money, not Hexlura's fees: it is
    // added to the amount Hexlura keeps (the application fee), so the organiser's transfer is
    // reduced by it. Decided once here and recorded in metadata so the webhook's fallback
    // transfers use the exact same figure.
    const commissionWithheldPence =
        promoterId && promoterCommissionPence && promoterCommissionPence > 0 && isDeductionActive()
            ? promoterCommissionPence
            : 0
    const chargeType = useDirectCharge ? 'direct' : useDestinationCharge ? 'destination' : 'platform'

    const paymentIntent = await getStripe().paymentIntents.create(
        {
            amount: totalPence,
            currency: 'gbp',
            automatic_payment_methods: { enabled: true },
            ...(useDestinationCharge && !useDirectCharge ? {
                application_fee_amount: platformFeePence + commissionWithheldPence,
                transfer_data: { destination: organiserStripeAccountId! },
            } : {}),
            // Direct charge (both fees waived): nothing for the platform to collect except the
            // promoter commission, taken as an application fee on the organiser's own charge.
            ...(useDirectCharge && commissionWithheldPence > 0 ? {
                application_fee_amount: commissionWithheldPence,
            } : {}),
            metadata: {
                event_id,
                user_id: user.id,
                organiser_stripe_account_id: organiserStripeAccountId || '',
                use_destination_charge: useDestinationCharge ? 'true' : 'false',
                charge_type: chargeType,
                booking_fee_exempt: bookingFeeExempt ? 'true' : 'false',
                processing_fee_exempt: processingFeeExempt ? 'true' : 'false',
                // Which fee rules priced this order: 'standard', or this organiser's admin-set
                // custom fee (percent / min-max per ticket / order fee) — for audits and support.
                fee_profile: usesCustomFee
                    ? `custom:${feeConfig.percent}%/${feeConfig.minPence}-${feeConfig.maxPence}p/${feeConfig.processingFeePence}p`
                    : 'standard',
                ticket_subtotal_pence: String(ticketSubtotalPence),
                booking_fee_pence: String(totalBookingFeePence),
                order_processing_fee_pence: String(orderProcessingFeePence),
                discount_pence: String(discountPence),
                promo_code_id: promoCodeId || '',
                items: JSON.stringify(items),
                attendee_name: attendee_details.full_name,
                attendee_email: attendee_details.email,
                attendee_phone: attendee_details.phone,
                promoter_id: promoterId || '',
                promoter_commission_percent: promoterCommissionPercent !== null ? String(promoterCommissionPercent) : '',
                promoter_commission_pence: promoterCommissionPence !== null ? String(promoterCommissionPence) : '',
                promoter_commission_withheld_pence: String(commissionWithheldPence),
                follow_organiser: follow_organiser ? 'true' : 'false',
                heard_from: heardFrom || '',
                tracking_code: trackingCode || '',
                // Meta Conversions API matching data — read back in processPaymentIntentSucceeded
                // (the webhook has no browser, so cookies/IP/UA must be captured here).
                // HX-54: only when the buyer pressed Accept on the cookie banner. Declined or no
                // answer: meta_consent '0', nothing captured, and no Purchase is sent to Meta.
                meta_consent: metaConsent ? '1' : '0',
                meta_fbp: metaConsent ? (request.cookies.get('_fbp')?.value || '').slice(0, 200) : '',
                meta_fbc: metaConsent ? (request.cookies.get('_fbc')?.value || '').slice(0, 300) : '',
                meta_ip: metaConsent && ip !== 'unknown' ? ip.slice(0, 64) : '',
                meta_ua: metaConsent ? (request.headers.get('user-agent') || '').slice(0, 450) : '',
                meta_source_url: metaConsent ? (request.headers.get('referer') || '').slice(0, 450) : '',
            },
        },
        useDirectCharge ? { stripeAccount: organiserStripeAccountId! } : undefined
    )

    // Confirm active reservations for this user so they aren't double-counted
    const confirmClient = createAdminClient()
    for (const item of items) {
        await confirmClient
            .from('reservations')
            .update({ status: 'confirmed' })
            .eq('user_id', user.id)
            .eq('ticket_type_id', item.ticket_type_id)
            .eq('status', 'active')
    }

    return NextResponse.json({
        client_secret: paymentIntent.client_secret,
        payment_intent_id: paymentIntent.id,
        connected_account_id: useDirectCharge ? organiserStripeAccountId : null,
        // The exact amount Stripe was asked to charge, so checkout shows that and never an estimate
        amount_pence: totalPence,
        fee_pence: totalBookingFeePence + orderProcessingFeePence,
    })
}
