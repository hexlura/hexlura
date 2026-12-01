import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'
import { detachStripeAccount } from '@/lib/stripe-disconnect'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: adminProfile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!adminProfile || adminProfile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const { allowed } = await request.json() as { allowed: boolean }
    if (typeof allowed !== 'boolean') {
        return NextResponse.json({ error: 'allowed must be a boolean' }, { status: 400 })
    }

    if (!allowed) {
        // Revoking access must also clear stripe_account_id — checkout and process-payment-success
        // key off it, not payout_method, so leaving it set keeps routing sales to the old account.
        const { error } = await detachStripeAccount(adminClient, params.id, { revokeAccess: true })
        if (error) {
            console.error('Revoke Stripe Connect failed:', error)
            return NextResponse.json({ error: 'Failed to revoke Stripe Connect' }, { status: 500 })
        }
    } else {
        const { error } = await adminClient.from('organiser_profiles').update({ stripe_connect_allowed: true }).eq('id', params.id)
        if (error) {
            console.error('Allow Stripe Connect failed:', error)
            return NextResponse.json({ error: 'Failed to allow Stripe Connect' }, { status: 500 })
        }
    }

    await logAuditAction({
        actorId: user.id,
        action: allowed ? 'allow_stripe_connect' : 'revoke_stripe_connect',
        entityType: 'organiser',
        entityId: params.id,
    })

    return NextResponse.json({ success: true })
}
