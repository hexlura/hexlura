import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { detachStripeAccount, maskAccountId } from '@/lib/stripe-disconnect'
import { logAuditAction } from '@/lib/audit'
import { notifyAdmins } from '@/lib/notify-admins'

// Organiser switches themselves off Stripe Connect and back to bank transfer.
// Owner only (not team members) — it decides where money is sent.
export async function POST() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()
    const { data: organiser, error: orgErr } = await adminClient
        .from('organiser_profiles')
        .select('id, org_name, stripe_account_id, bank_account_name, bank_sort_code, bank_account_number, is_suspended')
        .eq('user_id', user.id)
        .maybeSingle()
    if (orgErr) return NextResponse.json({ error: 'Could not load your organiser account' }, { status: 500 })
    if (!organiser) return NextResponse.json({ error: 'Only the organiser account owner can change the payout method' }, { status: 403 })
    if (organiser.is_suspended) return NextResponse.json({ error: 'Your account is suspended' }, { status: 403 })
    if (!organiser.stripe_account_id) return NextResponse.json({ error: 'You are not connected to Stripe' }, { status: 400 })

    if (!organiser.bank_account_name || !organiser.bank_sort_code || !organiser.bank_account_number) {
        return NextResponse.json({ error: 'Save your bank details first, then switch to bank transfer.' }, { status: 400 })
    }

    const { count, error: payoutErr } = await adminClient
        .from('payouts')
        .select('id', { count: 'exact', head: true })
        .eq('organiser_id', organiser.id)
        .in('status', ['requested', 'processing'])
    if (payoutErr) return NextResponse.json({ error: 'Could not check your payout status' }, { status: 500 })
    if ((count ?? 0) > 0) {
        return NextResponse.json({ error: 'You have a payout in progress. Switch once it has been paid.' }, { status: 409 })
    }

    const oldAccountId = organiser.stripe_account_id
    const { error: detachErr } = await detachStripeAccount(adminClient, organiser.id)
    if (detachErr) {
        console.error('Organiser Stripe disconnect failed:', detachErr)
        return NextResponse.json({ error: 'Could not switch your payout method. Please try again.' }, { status: 500 })
    }

    await logAuditAction({
        actorId: user.id,
        action: 'stripe_account_disconnected',
        entityType: 'organiser',
        entityId: organiser.id,
        metadata: { by: 'organiser', from: maskAccountId(oldAccountId), to: 'bank_transfer' },
    })

    await notifyAdmins({
        type: 'security_alert',
        title: 'Organiser switched to bank transfer',
        body: `${organiser.org_name} disconnected Stripe Connect and switched to bank transfer.`,
        link: `/admin/organisers/${organiser.id}`,
    })

    return NextResponse.json({ success: true })
}
