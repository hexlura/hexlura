import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { transferSendLimiter } from '@/lib/rate-limit'
import { logAuditAction } from '@/lib/audit'
import { childNeedsAdult, isLinkedChildTicket, normaliseEmail, normaliseName, transferErrorMessage } from '@/lib/tickets/transfer'
import { claimUrl, createClaimToken, returnExpiredTransfers, sendTransferOfferEmail } from '@/lib/tickets/transfer-server'

// POST { item_id, to_name, to_email } — the current holder sends one ticket to a friend.
// All the real checks and the QR swap happen inside transfer_ticket_send() (migration 098),
// under the same lock the door check-in uses.
export async function POST(request: Request) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })
    if (user.is_anonymous || !user.email) {
        return NextResponse.json({ error: 'Create a Hexlura account to send this ticket to a friend.' }, { status: 403 })
    }

    const { success } = await transferSendLimiter(user.id)
    if (!success) return NextResponse.json({ error: 'Too many tickets sent in a short time. Please try again later.' }, { status: 429 })

    let body: { item_id?: unknown; to_name?: unknown; to_email?: unknown }
    try { body = await request.json() } catch { return NextResponse.json({ error: transferErrorMessage('bad_input') }, { status: 400 }) }

    const itemId = typeof body.item_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.item_id) ? body.item_id : null
    const toName = normaliseName(body.to_name)
    const toEmail = normaliseEmail(body.to_email)
    if (!itemId || !toName || !toEmail) return NextResponse.json({ error: transferErrorMessage('bad_input') }, { status: 400 })
    if (toEmail === user.email.toLowerCase()) {
        return NextResponse.json({ error: transferErrorMessage('same_person') }, { status: 400 })
    }

    const admin = createAdminClient()
    const { data: item, error: itemErr } = await admin
        .from('booking_items')
        .select('id, booking_id, ticket_type:ticket_types(*), booking:bookings(user_id, event:events(title, start_at, venue_name, venue_address))')
        .eq('id', itemId)
        .maybeSingle()
    if (itemErr) {
        console.error('[transfer] send: ticket read failed:', itemErr.message)
        return NextResponse.json({ error: transferErrorMessage(null) }, { status: 500 })
    }
    if (!item) return NextResponse.json({ error: transferErrorMessage('not_found') }, { status: 404 })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const it = item as any
    if (isLinkedChildTicket(it.ticket_type)) {
        return NextResponse.json({ error: transferErrorMessage('child_ticket') }, { status: 400 })
    }

    // A ticket whose earlier send ran out of time comes back first, so it can be sent again.
    await returnExpiredTransfers(it.booking_id)

    // Child Entry stays with the buyer, so the buyer keeps the adult tickets it depends on.
    if (it.booking?.user_id && it.booking.user_id === user.id) {
        const { data: siblings, error: sibErr } = await admin
            .from('booking_items')
            .select('*, ticket_type:ticket_types(*)')
            .eq('booking_id', it.booking_id)
        if (sibErr) {
            console.error('[transfer] send: booking tickets read failed:', sibErr.message)
            return NextResponse.json({ error: transferErrorMessage(null) }, { status: 500 })
        }
        if (childNeedsAdult(itemId, (siblings || []) as any[], it.booking.user_id)) { // eslint-disable-line @typescript-eslint/no-explicit-any
            return NextResponse.json({ error: transferErrorMessage('child_needs_adult') }, { status: 400 })
        }
    }

    const { data: profile } = await admin.from('profiles').select('full_name').eq('id', user.id).single()
    const fromName = (profile as { full_name?: string } | null)?.full_name?.trim() || user.email?.split('@')[0] || 'A friend'

    const { token, hash } = createClaimToken()
    const { data: rows, error } = await admin.rpc('transfer_ticket_send', {
        p_item_id: itemId,
        p_from_user: user.id,
        p_from_name: fromName,
        p_to_name: toName,
        p_to_email: toEmail,
        p_token_hash: hash,
    })
    if (error) {
        console.error('[transfer] send failed:', error.message)
        return NextResponse.json({ error: transferErrorMessage(null) }, { status: 500 })
    }
    const row = (rows as { transfer_id: string | null; expires_at: string | null; error: string | null }[] | null)?.[0]
    if (!row || row.error || !row.transfer_id || !row.expires_at) {
        return NextResponse.json({ error: transferErrorMessage(row?.error) }, { status: 400 })
    }

    const emailSent = await sendTransferOfferEmail({
        to: toEmail,
        toName,
        fromName,
        token,
        expiresAt: row.expires_at,
        event: it.booking.event,
        ticketName: it.ticket_type?.name ?? 'Ticket',
    })

    await logAuditAction({
        actorId: user.id,
        action: 'ticket_transfer_send',
        entityType: 'booking_item',
        entityId: itemId,
        metadata: { transfer_id: row.transfer_id, to_email: toEmail, email_sent: emailSent },
    })

    return NextResponse.json({
        ok: true,
        transfer_id: row.transfer_id,
        expires_at: row.expires_at,
        email_sent: emailSent,
        // Safe to share (e.g. on WhatsApp): only the account with to_email can claim it.
        claim_url: claimUrl(token),
    })
}
