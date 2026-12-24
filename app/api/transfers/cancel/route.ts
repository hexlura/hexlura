import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'

// POST { transfer_id } — the sender takes a ticket back before it is claimed. Their QR works again.
export async function POST(request: Request) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })

    let body: { transfer_id?: unknown }
    try { body = await request.json() } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }) }
    const transferId = typeof body.transfer_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.transfer_id) ? body.transfer_id : null
    if (!transferId) return NextResponse.json({ error: 'Bad request' }, { status: 400 })

    const admin = createAdminClient()
    const { data: ok, error } = await admin.rpc('transfer_ticket_end', {
        p_transfer_id: transferId,
        p_user: user.id,
        p_status: 'cancelled',
    })
    if (error) {
        console.error('[transfer] cancel failed:', error.message)
        return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
    }
    if (!ok) return NextResponse.json({ error: 'This ticket has already been claimed or is no longer waiting.' }, { status: 409 })

    await logAuditAction({ actorId: user.id, action: 'ticket_transfer_cancel', entityType: 'ticket_transfer', entityId: transferId })
    return NextResponse.json({ ok: true })
}
