import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { getStripe } from '@/lib/stripe'
import type Stripe from 'stripe'
import { redirect, notFound } from 'next/navigation'
import { EventDetailClient } from './event-detail-client'

// Same live-Stripe-lookup approach as the organiser dashboard: a failed lookup is excluded
// from the fee total (not treated as zero), so the net-profit figure stays honest.
async function sumStripeFeesPence(paymentIntentIds: string[]): Promise<{ feesPence: number; failures: number }> {
    const stripe = getStripe()
    const unique = Array.from(new Set(paymentIntentIds))
    let feesPence = 0
    let failures = 0
    const CONCURRENCY = 8
    for (let i = 0; i < unique.length; i += CONCURRENCY) {
        const batch = unique.slice(i, i + CONCURRENCY)
        const results = await Promise.all(batch.map(async (pi): Promise<number | null> => {
            try {
                const intent = await stripe.paymentIntents.retrieve(pi, { expand: ['latest_charge.balance_transaction'] })
                const charge = intent.latest_charge as Stripe.Charge | null
                const bt = charge?.balance_transaction as Stripe.BalanceTransaction | null
                return bt?.fee ?? 0
            } catch (err) {
                console.error(`Stripe fee lookup failed for ${pi}:`, err instanceof Error ? err.message : err)
                return null
            }
        }))
        for (const r of results) {
            if (r === null) failures++
            else feesPence += r
        }
    }
    return { feesPence, failures }
}

export default async function AdminOrganiserEventDetailPage({ params }: { params: { id: string; eventId: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const adminClient = createAdminClient()

    const { data: organiser } = await adminClient
        .from('organiser_profiles')
        .select('id, org_name')
        .eq('id', params.id)
        .single()
    if (!organiser) notFound()

    const { data: event } = await adminClient
        .from('events')
        .select('id, title, slug, status, start_at, end_at, venue_name, created_at')
        .eq('id', params.eventId)
        .eq('organiser_id', params.id)
        .single()
    if (!event) notFound()

    type BookingRow = {
        id: string; booking_ref: string; status: string
        ticket_subtotal_pence: number | null; discount_pence: number | null
        booking_fee_pence: number | null; order_processing_fee_pence: number | null
        needs_manual_payout: boolean; stripe_payment_intent_id: string | null; created_at: string
    }
    const bookings: BookingRow[] = await fetchAllRows<BookingRow>((from, to) =>
        adminClient
            .from('bookings')
            .select('id, booking_ref, status, ticket_subtotal_pence, discount_pence, booking_fee_pence, order_processing_fee_pence, needs_manual_payout, stripe_payment_intent_id, created_at')
            .eq('event_id', params.eventId)
            .order('created_at', { ascending: false })
            .range(from, to),
    )

    const confirmed = bookings.filter(b => b.status === 'confirmed')
    const netTicket = (b: BookingRow) => (b.ticket_subtotal_pence || 0) - (b.discount_pence || 0)
    const ticketRevenuePence = confirmed.reduce((s, b) => s + netTicket(b), 0)
    const platformFeesPence = confirmed.reduce(
        (s, b) => s + (b.booking_fee_pence || 0) + (b.order_processing_fee_pence || 0), 0,
    )
    const owedPence = confirmed
        .filter(b => b.needs_manual_payout)
        .reduce((s, b) => s + netTicket(b), 0)
    const grossCollectedPence = ticketRevenuePence + platformFeesPence

    const paidPaymentIntentIds = confirmed
        .filter(b => b.stripe_payment_intent_id?.startsWith('pi_'))
        .map(b => b.stripe_payment_intent_id as string)
    const { feesPence: stripeFeesPence, failures: stripeFeeFailures } = await sumStripeFeesPence(paidPaymentIntentIds)
    const netProfitPence = platformFeesPence - stripeFeesPence

    return (
        <EventDetailClient
            organiserId={params.id}
            organiserName={organiser.org_name}
            event={event as { id: string; title: string; slug: string; status: string; start_at: string; end_at: string | null; venue_name: string | null; created_at: string }}
            bookings={bookings}
            confirmedCount={confirmed.length}
            grossCollectedPence={grossCollectedPence}
            ticketRevenuePence={ticketRevenuePence}
            platformFeesPence={platformFeesPence}
            owedPence={owedPence}
            netProfitPence={netProfitPence}
            stripeFeeFailures={stripeFeeFailures}
        />
    )
}
