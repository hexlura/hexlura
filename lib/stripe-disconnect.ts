import type { SupabaseClient } from '@supabase/supabase-js'

export function maskAccountId(id: string | null | undefined): string | null {
    if (!id) return null
    return id.length > 8 ? `acct_…${id.slice(-4)}` : 'acct_…'
}

// Detaches an organiser from Stripe Connect and puts them back on bank transfer.
// payout_method alone is not enough: checkout and process-payment-success key off stripe_account_id.
// Bookings already settled via Connect keep needs_manual_payout = false, so they are never paid twice.
export async function detachStripeAccount(
    adminClient: SupabaseClient,
    organiserId: string,
    opts: { revokeAccess?: boolean } = {},
): Promise<{ error: string | null }> {
    const update: Record<string, boolean | string | null> = {
        stripe_account_id: null,
        stripe_charges_enabled: false,
        stripe_payouts_enabled: false,
        payout_method: 'bank_transfer',
    }
    if (opts.revokeAccess) update.stripe_connect_allowed = false
    const { error } = await adminClient.from('organiser_profiles').update(update).eq('id', organiserId)
    return { error: error ? error.message : null }
}
