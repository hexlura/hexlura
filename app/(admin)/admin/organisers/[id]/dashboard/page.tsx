import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { getStripe } from '@/lib/stripe'
import type Stripe from 'stripe'
import { redirect, notFound } from 'next/navigation'
import { DashboardClient } from './dashboard-client'
import { describeOrganiserFees, getOrganiserFeeRules } from '@/lib/fees'

// Stripe's own processing fee isn't stored in our DB, so the real net-profit figure needs a
// live lookup per payment intent. Fetched with bounded concurrency; a failed lookup is logged
// and excluded (not treated as zero fee) so the total stays honest rather than silently wrong.
//
// Direct charges (organisers with both fees waived) are created on the organiser's own
// connected account, so the platform lookup returns resource_missing. We then confirm the
// intent on that account (same fallback as lib/event-settlement.ts). On a direct charge Stripe
// bills its processing fee to the connected account, not to Hexlura, so Hexlura's cost for it
// is 0 and it must not reduce Hexlura's net profit.
async function sumStripeFeesPence(
    paymentIntentIds: string[],
    connectAccountId: string | null,
): Promise<{ feeByPi: Map<string, number>; failures: number }> {
    const stripe = getStripe()
    const unique = Array.from(new Set(paymentIntentIds))
    const feeByPi = new Map<string, number>()
    let failures = 0
    const CONCURRENCY = 8
    for (let i = 0; i < unique.length; i += CONCURRENCY) {
        const batch = unique.slice(i, i + CONCURRENCY)
        const results = await Promise.all(batch.map(async (pi): Promise<number | null> => {
            try {
                let intent: Stripe.PaymentIntent
                try {
                    intent = await stripe.paymentIntents.retrieve(pi, { expand: ['latest_charge.balance_transaction'] })
                } catch (err) {
                    const code = (err as { code?: string }).code
                    if (code === 'resource_missing' && connectAccountId) {
                        // Throws (and counts as a failure) if it isn't on the organiser's account either.
                        await stripe.paymentIntents.retrieve(pi, {}, { stripeAccount: connectAccountId })
                        return 0 // direct charge: Stripe's fee is the organiser's, not Hexlura's
                    }
                    throw err
                }
                const charge = intent.latest_charge as Stripe.Charge | null
                const bt = charge?.balance_transaction as Stripe.BalanceTransaction | null
                return bt?.fee ?? 0
            } catch (err) {
                console.error(`Stripe fee lookup failed for ${pi}:`, err instanceof Error ? err.message : err)
                return null
            }
        }))
        batch.forEach((pi, idx) => {
            const r = results[idx]
            if (r === null) failures++
            else feeByPi.set(pi, r)
        })
    }
    return { feeByPi, failures }
}

export default async function AdminOrganiserDashboardPage({ params }: { params: { id: string } }) {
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
            bank_account_name, bank_sort_code, bank_account_number,
            profiles!organiser_profiles_user_id_fkey (full_name, email)
        `)
        .eq('id', params.id)
        .single()
    if (!organiser) notFound()

    const { data: events, error: eventsErr } = await adminClient
        .from('events')
        .select('id, title, slug, status, start_at, end_at, venue_name, created_at')
        .eq('organiser_id', params.id)
        .order('start_at', { ascending: false })
    if (eventsErr) throw eventsErr

    const eventIds = (events || []).map(e => e.id as string)

    type BookingRow = {
        id: string; booking_ref: string; event_id: string; status: string
        ticket_subtotal_pence: number | null; discount_pence: number | null
        booking_fee_pence: number | null; order_processing_fee_pence: number | null
        needs_manual_payout: boolean; stripe_payment_intent_id: string | null; created_at: string
    }
    const bookings: BookingRow[] = eventIds.length > 0
        ? await fetchAllRows<BookingRow>((from, to) =>
            adminClient
                .from('bookings')
                .select('id, booking_ref, event_id, status, ticket_subtotal_pence, discount_pence, booking_fee_pence, order_processing_fee_pence, needs_manual_payout, stripe_payment_intent_id, created_at')
                .in('event_id', eventIds)
                .order('created_at', { ascending: false })
                .range(from, to),
        )
        : []

    const { data: payoutsData, error: payoutsErr } = await adminClient
        .from('payouts')
        .select('id, event_id, gross_pence, fee_pence, net_pence, status, requested_at, paid_at, reference, created_at, event:events(title)')
        .eq('organiser_id', params.id)
        .order('created_at', { ascending: false })
    if (payoutsErr) throw payoutsErr

    const { data: teamData, error: teamErr } = await adminClient
        .from('organiser_team')
        .select('id, privilege, status, invited_email, created_at, accepted_at, profile:profiles!organiser_team_user_id_fkey(full_name, email)')
        .eq('organiser_id', params.id)
        .order('created_at', { ascending: false })
    if (teamErr) console.error('Team load failed:', teamErr.message)

    const { data: activityData, error: activityErr } = await adminClient
        .from('audit_logs')
        .select('action, created_at, metadata')
        .eq('entity_type', 'organiser')
        .eq('entity_id', params.id)
        .order('created_at', { ascending: false })
        .limit(15)
    if (activityErr) console.error('Activity load failed:', activityErr.message)

    const confirmed = bookings.filter(b => b.status === 'confirmed')
    const netTicket = (b: BookingRow) => (b.ticket_subtotal_pence || 0) - (b.discount_pence || 0)
    const lifetimeTicketRevenuePence = confirmed.reduce((s, b) => s + netTicket(b), 0)
    const platformFeesCollectedPence = confirmed.reduce(
        (s, b) => s + (b.booking_fee_pence || 0) + (b.order_processing_fee_pence || 0), 0,
    )
    const owedManualPence = confirmed
        .filter(b => b.needs_manual_payout)
        .reduce((s, b) => s + netTicket(b), 0)
    const grossCollectedPence = lifetimeTicketRevenuePence + platformFeesCollectedPence

    const paidPaymentIntentIds = confirmed
        .filter(b => b.stripe_payment_intent_id?.startsWith('pi_'))
        .map(b => b.stripe_payment_intent_id as string)
    const { feeByPi, failures: stripeFeeFailures } = await sumStripeFeesPence(
        paidPaymentIntentIds,
        (organiser as { stripe_account_id: string | null }).stripe_account_id ?? null,
    )
    const stripeFeesPence = Array.from(feeByPi.values()).reduce((s, f) => s + f, 0)
    const netProfitPence = platformFeesCollectedPence - stripeFeesPence

    const revenueByEvent: Record<string, number> = {}
    const bookingCountByEvent: Record<string, number> = {}
    const grossByEvent: Record<string, number> = {}
    const feesByEvent: Record<string, number> = {}
    const netProfitByEvent: Record<string, number> = {}
    for (const b of confirmed) {
        const ticket = netTicket(b)
        const fee = (b.booking_fee_pence || 0) + (b.order_processing_fee_pence || 0)
        const stripeFee = b.stripe_payment_intent_id ? (feeByPi.get(b.stripe_payment_intent_id) || 0) : 0
        revenueByEvent[b.event_id] = (revenueByEvent[b.event_id] || 0) + ticket
        bookingCountByEvent[b.event_id] = (bookingCountByEvent[b.event_id] || 0) + 1
        grossByEvent[b.event_id] = (grossByEvent[b.event_id] || 0) + ticket + fee
        feesByEvent[b.event_id] = (feesByEvent[b.event_id] || 0) + fee
        netProfitByEvent[b.event_id] = (netProfitByEvent[b.event_id] || 0) + fee - stripeFee
    }

    type OrganiserDetail = {
        id: string; org_name: string; slug: string; organiser_type: string | null
        stripe_account_id: string | null; stripe_connect_allowed: boolean
        stripe_charges_enabled: boolean; stripe_payouts_enabled: boolean
        payout_method: string; is_approved: boolean; is_suspended: boolean
        booking_fee_exempt: boolean; processing_fee_exempt: boolean
        identity_status: 'processing' | 'verified' | 'requires_input' | 'canceled' | null
        created_at: string; approved_at: string | null; user_id: string
        bank_account_name: string | null; bank_sort_code: string | null; bank_account_number: string | null
        profiles: { full_name: string | null; email: string | null } | null
    }

    const feeSummary = describeOrganiserFees(
        await getOrganiserFeeRules(params.id, adminClient).catch(err => {
            console.error('Organiser fee rules load failed:', err)
            return null
        }),
    )

    return (
        <DashboardClient
            organiser={organiser as unknown as OrganiserDetail}
            feeSummary={feeSummary}
            events={(events || []) as { id: string; title: string; slug: string; status: string; start_at: string; end_at: string | null; venue_name: string | null }[]}
            bookings={bookings}
            payouts={(payoutsData || []) as unknown as { id: string; event_id: string | null; gross_pence: number | null; fee_pence: number | null; net_pence: number | null; status: string; requested_at: string | null; paid_at: string | null; reference: string | null; created_at: string; event: { title?: string } | null }[]}
            team={(teamData || []) as unknown as { id: string; privilege: string; status: string; invited_email: string; created_at: string; accepted_at: string | null; profile: { full_name: string | null; email: string | null } | null }[]}
            activity={(activityData || []) as unknown as { action: string; created_at: string; metadata: Record<string, unknown> | null }[]}
            revenueByEvent={revenueByEvent}
            bookingCountByEvent={bookingCountByEvent}
            grossByEvent={grossByEvent}
            feesByEvent={feesByEvent}
            netProfitByEvent={netProfitByEvent}
            grossCollectedPence={grossCollectedPence}
            lifetimeTicketRevenuePence={lifetimeTicketRevenuePence}
            platformFeesCollectedPence={platformFeesCollectedPence}
            owedManualPence={owedManualPence}
            netProfitPence={netProfitPence}
            stripeFeeFailures={stripeFeeFailures}
        />
    )
}
