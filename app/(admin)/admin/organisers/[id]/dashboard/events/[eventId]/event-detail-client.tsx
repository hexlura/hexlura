'use client'

import Link from 'next/link'
import { formatPence } from '@/lib/fees'

interface EventDetail {
    id: string; title: string; slug: string; status: string
    start_at: string; end_at: string | null; venue_name: string | null; created_at: string
}

interface BookingRow {
    id: string; booking_ref: string; status: string
    ticket_subtotal_pence: number | null; discount_pence: number | null
    booking_fee_pence: number | null; order_processing_fee_pence: number | null
    needs_manual_payout: boolean; stripe_payment_intent_id: string | null; created_at: string
}

const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

const fmtDateTime = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

const EVENT_STATUS_STYLES: Record<string, string> = {
    published: 'bg-accent/10 text-accent',
    ended: 'bg-muted/15 text-muted',
    draft: 'bg-warm-amber/10 text-warm-amberText',
    cancelled: 'bg-warm-red/10 text-warm-red',
}

export function EventDetailClient({
    organiserId, organiserName, event, bookings, confirmedCount,
    grossCollectedPence, ticketRevenuePence, platformFeesPence, owedPence,
    netProfitPence, stripeFeeFailures,
}: {
    organiserId: string
    organiserName: string
    event: EventDetail
    bookings: BookingRow[]
    confirmedCount: number
    grossCollectedPence: number
    ticketRevenuePence: number
    platformFeesPence: number
    owedPence: number
    netProfitPence: number
    stripeFeeFailures: number
}) {
    return (
        <div className="max-w-7xl">
            <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                    <Link href={`/admin/organisers/${organiserId}/dashboard`} className="text-xs text-accent hover:underline">
                        &larr; Back to {organiserName} dashboard
                    </Link>
                    <h1 className="font-heading text-4xl text-text tracking-wide mt-2">{event.title}</h1>
                    <p className="text-muted text-sm mt-1">
                        Organised by {organiserName} · read-only · <span className="font-mono">{event.slug}</span>
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <span className={`text-[11px] font-bold tracking-wide rounded-full px-3 py-1.5 ${EVENT_STATUS_STYLES[event.status] ?? 'bg-muted/15 text-muted'}`}>
                        {event.status}
                    </span>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-5 mb-6">
                <div className="bg-card rounded-2xl shadow-card p-5">
                    <p className="text-xs text-muted uppercase tracking-wider mb-2">Gross collected</p>
                    <p className="font-heading text-3xl">{formatPence(grossCollectedPence)}</p>
                    <p className="text-xs text-muted mt-1">Ticket price + buyer-paid fees</p>
                </div>
                <div className="bg-card rounded-2xl shadow-card p-5">
                    <p className="text-xs text-muted uppercase tracking-wider mb-2">Ticket revenue</p>
                    <p className="font-heading text-3xl">{formatPence(ticketRevenuePence)}</p>
                    <p className="text-xs text-muted mt-1">{confirmedCount} confirmed bookings</p>
                </div>
                <div className="bg-card rounded-2xl shadow-card p-5">
                    <p className="text-xs text-muted uppercase tracking-wider mb-2">Owed (pending payout)</p>
                    <p className="font-heading text-3xl text-accent">{formatPence(owedPence)}</p>
                    <p className="text-xs text-muted mt-1">Needs manual payout</p>
                </div>
                <div className="bg-card rounded-2xl shadow-card p-5">
                    <p className="text-xs text-muted uppercase tracking-wider mb-2">Platform fees</p>
                    <p className="font-heading text-3xl">{formatPence(platformFeesPence)}</p>
                    <p className="text-xs text-muted mt-1">Booking + processing fee</p>
                </div>
                <div className="bg-card rounded-2xl shadow-card p-5">
                    <p className="text-xs text-muted uppercase tracking-wider mb-2">Hexlura net profit</p>
                    <p className="font-heading text-3xl text-warm-green">{formatPence(netProfitPence)}</p>
                    <p className="text-xs text-muted mt-1">
                        Fees minus Stripe&apos;s cut (live){stripeFeeFailures > 0 && <span className="text-warm-amberText"> · {stripeFeeFailures} lookup(s) failed, excluded</span>}
                    </p>
                </div>
            </div>

            <section className="bg-card rounded-2xl shadow-card p-6 mb-6">
                <h2 className="text-sm font-semibold mb-4">Event details</h2>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div><p className="text-xs text-muted mb-0.5">Venue</p><p className="font-medium">{event.venue_name ?? '—'}</p></div>
                    <div><p className="text-xs text-muted mb-0.5">Slug</p><p className="font-medium font-mono text-xs">{event.slug}</p></div>
                    <div><p className="text-xs text-muted mb-0.5">Created</p><p className="font-medium">{fmt(event.created_at)}</p></div>
                    <div><p className="text-xs text-muted mb-0.5">{event.status === 'ended' ? 'Ended' : 'Ends'}</p><p className="font-medium">{event.end_at ? fmtDateTime(event.end_at) : fmtDateTime(event.start_at)}</p></div>
                </div>
            </section>

            <section className="bg-card rounded-2xl shadow-card overflow-hidden">
                <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Bookings</h2>
                    <span className="text-[11px] text-muted">{bookings.length} booking(s) for this event</span>
                </div>
                <table className="w-full text-sm">
                    <thead className="bg-background text-xs text-muted uppercase tracking-wide">
                        <tr>
                            <th className="text-left px-5 py-3">Ref</th>
                            <th className="text-right px-5 py-3">Ticket subtotal</th>
                            <th className="text-right px-5 py-3">Booking fee</th>
                            <th className="text-left px-5 py-3">Status</th>
                            <th className="text-left px-5 py-3">Payout route</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                        {bookings.length === 0 && (
                            <tr><td colSpan={5} className="px-5 py-6 text-center text-muted">No bookings.</td></tr>
                        )}
                        {bookings.map(b => (
                            <tr key={b.id} className="hover:bg-background/60">
                                <td className="px-5 py-3.5 font-mono text-xs">{b.booking_ref}</td>
                                <td className="px-5 py-3.5 text-right">{formatPence((b.ticket_subtotal_pence || 0) - (b.discount_pence || 0))}</td>
                                <td className="px-5 py-3.5 text-right">{formatPence(b.booking_fee_pence || 0)}</td>
                                <td className="px-5 py-3.5">
                                    <span className={`text-[11px] font-bold rounded-full px-2 py-0.5 ${b.status === 'confirmed' ? 'bg-warm-green/10 text-warm-green' : 'bg-muted/15 text-muted'}`}>
                                        {b.status}
                                    </span>
                                </td>
                                <td className="px-5 py-3.5 text-xs text-muted">
                                    {!b.stripe_payment_intent_id?.startsWith('pi_') ? 'Free ticket' : b.needs_manual_payout ? 'Manual' : 'Auto (Connect)'}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>
        </div>
    )
}
