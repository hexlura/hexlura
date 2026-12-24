import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { transferClaimLimiter } from '@/lib/rate-limit'
import { logAuditAction } from '@/lib/audit'
import { transferErrorMessage } from '@/lib/tickets/transfer'
import { hashClaimToken, sendTransferClaimedEmails } from '@/lib/tickets/transfer-server'

// POST { token } — the friend claims a ticket sent to their email.
export async function POST(request: Request) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user || !user.email) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })
    if (!user.email_confirmed_at) {
        return NextResponse.json({ error: 'Please confirm your email address first, then claim the ticket.' }, { status: 403 })
    }

    const { success } = await transferClaimLimiter(user.id)
    if (!success) return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429 })

    let body: { token?: unknown }
    try { body = await request.json() } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }) }
    const token = typeof body.token === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(body.token) ? body.token : null
    if (!token) return NextResponse.json({ error: transferErrorMessage('not_found') }, { status: 404 })

    const admin = createAdminClient()
    const { data: profile } = await admin.from('profiles').select('full_name').eq('id', user.id).single()

    const { data: rows, error } = await admin.rpc('transfer_ticket_claim', {
        p_token_hash: hashClaimToken(token),
        p_user: user.id,
        p_email: user.email,
        p_name: (profile as { full_name?: string } | null)?.full_name ?? '',
    })
    if (error) {
        console.error('[transfer] claim failed:', error.message)
        return NextResponse.json({ error: transferErrorMessage(null) }, { status: 500 })
    }
    const row = (rows as { transfer_id: string | null; booking_item_id: string | null; error: string | null }[] | null)?.[0]
    if (!row || row.error || !row.transfer_id) {
        return NextResponse.json({ error: transferErrorMessage(row?.error ?? 'not_found'), code: row?.error ?? 'not_found' }, { status: 400 })
    }

    await sendTransferClaimedEmails(row.transfer_id)
    await logAuditAction({
        actorId: user.id,
        action: 'ticket_transfer_claim',
        entityType: 'booking_item',
        entityId: row.booking_item_id ?? undefined,
        metadata: { transfer_id: row.transfer_id },
    })

    const { data: item } = await admin.from('booking_items').select('booking:bookings(booking_ref)').eq('id', row.booking_item_id!).single()
    const ref = (item as unknown as { booking?: { booking_ref?: string } } | null)?.booking?.booking_ref
    return NextResponse.json({ ok: true, booking_ref: ref ?? null })
}
