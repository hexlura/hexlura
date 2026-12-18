import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect, notFound } from 'next/navigation'
import { OrganiserDetailClient } from './organiser-detail-client'
import { bankHold } from '@/lib/bank-change-guard'
import { getFeeConfig, getOrganiserFeeRules, type OrganiserFeeRules } from '@/lib/fees'

export default async function AdminOrganiserDetailPage({ params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const adminClient = createAdminClient()

    const { data: organiser } = await adminClient
        .from('organiser_profiles')
        .select(`
            id, org_name, slug, organiser_type, stripe_account_id, stripe_connect_allowed,
            stripe_charges_enabled, stripe_payouts_enabled, payout_method, is_approved,
            is_suspended, booking_fee_exempt, processing_fee_exempt, identity_status, created_at, approved_at, user_id,
            bank_account_name, bank_sort_code, bank_account_number, bank_details_changed_at,
            profiles!organiser_profiles_user_id_fkey (full_name, email)
        `)
        .eq('id', params.id)
        .single()

    if (!organiser) notFound()

    // Recent bank detail changes (who, when, why) — account numbers are already masked in the log
    const { data: changeRows, error: changeErr } = await adminClient
        .from('audit_logs')
        .select('created_at, metadata')
        .eq('entity_id', params.id)
        .eq('action', 'update_bank_details')
        .order('created_at', { ascending: false })
        .limit(5)
    if (changeErr) console.error('Bank change history load failed:', changeErr.message)
    const bankChanges = (changeRows || []) as unknown as { created_at: string; metadata: { by?: string; reason?: string; before?: { name?: string | null; account?: string }; after?: { name?: string | null; account?: string } } | null }[]

    type OrganiserDetail = {
        id: string; org_name: string; slug: string; organiser_type: string | null
        stripe_account_id: string | null; stripe_connect_allowed: boolean
        stripe_charges_enabled: boolean; stripe_payouts_enabled: boolean
        payout_method: string; is_approved: boolean; is_suspended: boolean
        booking_fee_exempt: boolean; processing_fee_exempt: boolean
        identity_status: 'processing' | 'verified' | 'requires_input' | 'canceled' | null
        created_at: string; approved_at: string | null; user_id: string
        bank_account_name: string | null; bank_sort_code: string | null; bank_account_number: string | null
        bank_details_changed_at?: string | null
        bank_hold_until?: string | null
        profiles: { full_name: string | null; email: string | null } | null
    }

    // For 7 days after the bank details change they are withheld here too (this page would otherwise be a
    // way round the payouts-screen hold). Re-entering details is still possible and restarts the hold.
    const raw = organiser as unknown as OrganiserDetail
    const hold = bankHold(raw.bank_details_changed_at)
    const view: OrganiserDetail = hold.held
        ? { ...raw, bank_account_name: null, bank_sort_code: null, bank_account_number: null, bank_hold_until: hold.releasesAt }
        : raw

    // Fees: the platform defaults plus this organiser's own waivers / custom fee
    const platformFees = await getFeeConfig()
    let feeRules: OrganiserFeeRules | null = null
    try {
        feeRules = await getOrganiserFeeRules(params.id, adminClient)
    } catch (err) {
        console.error('Organiser fee rules load failed:', err)
    }

    return <OrganiserDetailClient organiser={view} bankChanges={bankChanges} platformFees={platformFees} feeRules={feeRules} />
}
