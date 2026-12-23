import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isGuestCheckoutEnabled, GUEST_CHECKOUT_DISABLED_MESSAGE } from '@/lib/guest-checkout'
import { parseCartLines } from '@/lib/checkout-items'
import { checkLinkedTickets, isLinkedTicket, type LinkableTicket } from '@/lib/linked-tickets'

// How long tickets stay held while the buyer completes checkout. Keep in sync with the
// "Checkout session" duration on the Cookies page.
const HOLD_MINUTES = 5

export async function POST(request: Request) {
    const body = await request.json()
    const { session_id } = body as { session_id: string }

    if (!session_id || typeof session_id !== 'string' || session_id.length > 100) {
        return NextResponse.json({ success: false, message: 'Missing required fields' }, { status: 400 })
    }

    // Same rules as checkout: whole numbers ≥ 1, one line per ticket type. Holds count against
    // other buyers' availability, so an inflated or negative quantity must never reach reserve_tickets.
    const parsed = parseCartLines(body.tickets)
    if ('error' in parsed) {
        return NextResponse.json({ success: false, message: parsed.error }, { status: 400 })
    }
    const tickets = parsed.lines

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
        return NextResponse.json({ success: false, message: 'Not authenticated' }, { status: 401 })
    }

    // Guest (anonymous-auth) checkout can be switched off by an admin — enforce it
    // here too so a direct API call can't take a ticket hold.
    if (user.is_anonymous && !(await isGuestCheckoutEnabled())) {
        return NextResponse.json({ success: false, message: GUEST_CHECKOUT_DISABLED_MESSAGE }, { status: 403 })
    }

    const adminClient = createAdminClient()

    // Linked tickets (e.g. a free Child Entry) can't be held without the tickets that unlock them.
    // Checkout enforces this too; here it stops a scripted hold from blocking real buyers. A failed
    // read only skips this check — checkout still refuses such an order.
    const { data: heldTypes, error: heldTypesError } = await adminClient
        .from('ticket_types')
        .select('*')
        .in('id', tickets.map((t) => t.ticket_type_id))
    if (heldTypesError) {
        console.error('Reservations: ticket type read for linked-ticket check failed:', heldTypesError.message)
    } else if ((heldTypes ?? []).some((t) => isLinkedTicket(t))) {
        const typesById: Record<string, LinkableTicket> = Object.fromEntries((heldTypes ?? []).map((t) => [t.id, t]))
        const linkedError = checkLinkedTickets(tickets, typesById)
        if (linkedError) {
            return NextResponse.json({ success: false, message: linkedError }, { status: 400 })
        }
    }

    const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60 * 1000).toISOString()

    // A new selection replaces this buyer's own earlier hold on the same ticket types. Otherwise
    // going back and clicking "Proceed to Checkout" again stacks a second hold on top of the
    // first, and reserve_tickets counts the buyer's own old hold against them ("sold out").
    const { error: releaseError } = await adminClient
        .from('reservations')
        .update({ status: 'expired' })
        .eq('user_id', user.id)
        .eq('status', 'active')
        .in('ticket_type_id', tickets.map((t) => t.ticket_type_id))
    if (releaseError) console.error('Failed to release earlier holds before reserving:', releaseError.message)

    // Atomic, all-or-nothing: locks each ticket type row, re-checks capacity
    // under that lock, and inserts — so concurrent requests for the same
    // ticket type can't all pass the check before any of them inserts, and a
    // failure partway through a multi-item request rolls back the whole call
    // instead of leaving earlier items reserved. See migrations/054.
    const { data: reservations, error } = await adminClient.rpc('reserve_tickets', {
        p_user_id: user.id,
        p_session_id: session_id,
        p_expires_at: expiresAt,
        p_items: tickets.map((t) => ({ ticket_type_id: t.ticket_type_id, quantity: t.quantity })),
    })

    if (error) {
        if (error.message?.startsWith('SOLD_OUT:')) {
            return NextResponse.json({ success: false, message: 'Tickets sold out' }, { status: 409 })
        }
        if (error.message?.startsWith('TICKET_NOT_FOUND:')) {
            return NextResponse.json({ success: false, message: 'Ticket not found' }, { status: 404 })
        }
        console.error('reserve_tickets RPC failed:', error.message)
        return NextResponse.json({ success: false, message: 'Failed to create reservation' }, { status: 500 })
    }

    const reservationIds = (reservations ?? []).map((r: { reservation_id: string }) => r.reservation_id)

    return NextResponse.json({ success: true, reservation_ids: reservationIds, expires_at: expiresAt })
}

export async function DELETE(request: Request) {
    const body = await request.json()
    const { session_id } = body as { session_id: string }

    if (!session_id) {
        return NextResponse.json({ success: false }, { status: 400 })
    }

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
        return NextResponse.json({ success: false }, { status: 401 })
    }

    const adminClient = createAdminClient()
    await adminClient
        .from('reservations')
        .update({ status: 'expired' })
        .eq('session_id', session_id)
        .eq('user_id', user.id)

    return NextResponse.json({ success: true })
}
