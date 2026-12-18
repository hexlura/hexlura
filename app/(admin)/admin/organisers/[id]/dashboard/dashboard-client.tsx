'use client'

import { useState } from 'react'
import Link from 'next/link'
import { formatPence } from '@/lib/fees'

type IdentityStatus = 'processing' | 'verified' | 'requires_input' | 'canceled' | null

interface OrganiserDetail {
    id: string; org_name: string; slug: string; organiser_type: string | null
    stripe_account_id: string | null; stripe_connect_allowed: boolean
    stripe_charges_enabled: boolean; stripe_payouts_enabled: boolean
    payout_method: string; is_approved: boolean; is_suspended: boolean
    booking_fee_exempt: boolean; processing_fee_exempt: boolean
    identity_status: IdentityStatus
    created_at: string; approved_at: string | null; user_id: string
    bank_account_name: string | null; bank_sort_code: string | null; bank_account_number: string | null
    profiles: { full_name: string | null; email: string | null } | null
}

interface EventRow {
    id: string; title: string; slug: string; status: string
    start_at: string; end_at: string | null; venue_name: string | null
}

interface BookingRow {
    id: string; booking_ref: string; event_id: string; status: string
    ticket_subtotal_pence: number | null; discount_pence: number | null
    booking_fee_pence: number | null; order_processing_fee_pence: number | null
    needs_manual_payout: boolean; stripe_payment_intent_id: string | null; created_at: string
}

interface PayoutRow {
    id: string; event_id: string | null
    gross_pence: number | null; fee_pence: number | null; net_pence: number | null
    status: string; requested_at: string | null; paid_at: string | null; reference: string | null; created_at: string
    event: { title?: string } | null
}

interface TeamRow {
    id: string; privilege: string; status: string; invited_email: string
    created_at: string; accepted_at: string | null
    profile: { full_name: string | null; email: string | null } | null
}

interface ActivityRow {
    action: string; created_at: string; metadata: Record<string, unknown> | null
}

const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

const TABS = ['Overview', 'Earnings & Payouts', 'Analytics', 'Team'] as const
type Tab = typeof TABS[number]

const EVENT_STATUS_STYLES: Record<string, string> = {
    published: 'bg-accent/10 text-accent',
    ended: 'bg-muted/15 text-muted',
    draft: 'bg-warm-amber/10 text-warm-amberText',
    cancelled: 'bg-warm-red/10 text-warm-red',
}

const PAYOUT_STATUS_STYLES: Record<string, string> = {
    pending: 'bg-warm-yellow/10 text-warm-yellowText',
    requested: 'bg-warm-orange/10 text-warm-orangeText',
    processing: 'bg-warm-orange/10 text-warm-orangeText',
    paid: 'bg-warm-green/10 text-warm-green',
    failed: 'bg-warm-red/10 text-warm-red',
}

const ACTION_LABELS: Record<string, string> = {
    revoke_stripe_connect: 'Stripe Connect access revoked',
    allow_stripe_connect: 'Stripe Connect access allowed',
    grant_processing_fee_exempt: 'Processing fee exemption granted',
    grant_booking_fee_exempt: 'Booking fee exemption granted',
    revoke_processing_fee_exempt: 'Processing fee exemption removed',
    revoke_booking_fee_exempt: 'Booking fee exemption removed',
    update_organiser_fees: 'Fees changed',
    start_identity_verification: 'Identity verification started',
    update_bank_details: 'Bank details updated',
}

export function DashboardClient({
    organiser, events, bookings, payouts, team, activity,
    revenueByEvent, bookingCountByEvent, grossByEvent, feesByEvent, netProfitByEvent,
    grossCollectedPence, lifetimeTicketRevenuePence, platformFeesCollectedPence, owedManualPence,
    netProfitPence, stripeFeeFailures, feeSummary,
}: {
    organiser: OrganiserDetail
    /** "Booking: … · Processing: …" — standard, none, or the custom values */
    feeSummary: string
    events: EventRow[]
    bookings: BookingRow[]
    payouts: PayoutRow[]
    team: TeamRow[]
    activity: ActivityRow[]
    revenueByEvent: Record<string, number>
    bookingCountByEvent: Record<string, number>
    grossByEvent: Record<string, number>
    feesByEvent: Record<string, number>
    netProfitByEvent: Record<string, number>
    grossCollectedPence: number
    lifetimeTicketRevenuePence: number
    platformFeesCollectedPence: number
    owedManualPence: number
    netProfitPence: number
    stripeFeeFailures: number
}) {
    const [tab, setTab] = useState<Tab>('Overview')

    return (
        <div className="max-w-7xl">
            <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
                <div>
                    <Link href={`/admin/organisers/${organiser.id}`} className="text-xs text-accent hover:underline">&larr; Back to organiser</Link>
                    <h1 className="font-heading text-4xl text-text tracking-wide mt-2">{organiser.org_name}</h1>
                    <p className="text-muted text-sm mt-1">
                        Viewing as admin · read-only · <span className="font-mono">{organiser.slug}</span>
                    </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[11px] font-bold tracking-wide rounded-full px-3 py-1.5 ${organiser.identity_status === 'verified' ? 'bg-warm-green/10 text-warm-green' : 'bg-warm-amber/10 text-warm-amberText'}`}>
                        {organiser.identity_status === 'verified' ? 'Identity verified' : `Identity: ${organiser.identity_status ?? 'unknown'}`}
                    </span>
                    {!organiser.stripe_connect_allowed && (
                        <span className="text-[11px] font-bold tracking-wide bg-warm-amber/10 text-warm-amberText rounded-full px-3 py-1.5">Stripe Connect revoked</span>
                    )}
                    <Link
                        href={`/admin/organisers/${organiser.id}`}
                        className="text-xs font-semibold border border-border bg-card rounded-xl px-3 py-2 hover:bg-background"
                    >
                        Edit account &rarr;
                    </Link>
                </div>
            </div>

            <div className="flex items-center gap-6 border-b border-border mb-6 overflow-x-auto text-sm">
                {TABS.map(t => (
                    <button
                        key={t}
                        onClick={() => setTab(t)}
                        className={`px-1 py-3 shrink-0 border-b-2 transition-colors ${tab === t ? 'border-accent font-semibold text-text' : 'border-transparent text-muted hover:text-text'}`}
                    >
                        {t}
                    </button>
                ))}
            </div>

            {tab === 'Overview' && (
                <>
                    <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-5 mb-6">
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Gross collected from customer</p>
                            <p className="font-heading text-3xl">{formatPence(grossCollectedPence)}</p>
                            <p className="text-xs text-muted mt-1">Ticket price + buyer-paid fees</p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Lifetime ticket revenue</p>
                            <p className="font-heading text-3xl">{formatPence(lifetimeTicketRevenuePence)}</p>
                            <p className="text-xs text-muted mt-1">{bookings.filter(b => b.status === 'confirmed').length} confirmed bookings · {events.length} events</p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Owed (manual payout)</p>
                            <p className="font-heading text-3xl text-accent">{formatPence(owedManualPence)}</p>
                            <p className="text-xs text-muted mt-1">{payouts.filter(p => p.status === 'pending').length} pending payout row(s)</p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Platform fees collected</p>
                            <p className="font-heading text-3xl">{formatPence(platformFeesCollectedPence)}</p>
                            <p className="text-xs text-muted mt-1">Booking + processing fee, all time</p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Hexlura net profit</p>
                            <p className="font-heading text-3xl text-warm-green">{formatPence(netProfitPence)}</p>
                            <p className="text-xs text-muted mt-1">
                                Fees minus Stripe&apos;s cut (live){stripeFeeFailures > 0 && <span className="text-warm-amberText"> · {stripeFeeFailures} lookup(s) failed, excluded</span>}
                            </p>
                        </div>
                    </div>

                    <section className="bg-card rounded-2xl shadow-card overflow-hidden mb-6">
                        <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                            <h2 className="text-sm font-semibold">Events — per-event breakdown</h2>
                            <span className="text-[11px] text-muted">Click a row to open that event&apos;s own page</span>
                        </div>
                        <table className="w-full text-sm">
                            <thead className="bg-background text-xs text-muted uppercase tracking-wide">
                                <tr>
                                    <th className="text-left px-5 py-3"></th>
                                    <th className="text-left px-5 py-3">Event</th>
                                    <th className="text-left px-5 py-3">Date</th>
                                    <th className="text-left px-5 py-3">Status</th>
                                    <th className="text-right px-5 py-3">Bookings</th>
                                    <th className="text-right px-5 py-3">Gross collected</th>
                                    <th className="text-right px-5 py-3">Ticket revenue</th>
                                    <th className="text-right px-5 py-3">Platform fees</th>
                                    <th className="text-right px-5 py-3">Net profit</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {events.length === 0 && (
                                    <tr><td colSpan={9} className="px-5 py-6 text-center text-muted">No events.</td></tr>
                                )}
                                {events.map(e => (
                                    <tr
                                        key={e.id}
                                        className="cursor-pointer hover:bg-background/60"
                                        onClick={() => { window.location.href = `/admin/organisers/${organiser.id}/dashboard/events/${e.id}` }}
                                    >
                                        <td className="px-5 py-4 text-muted">
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m9 18 6-6-6-6" /></svg>
                                        </td>
                                        <td className="px-5 py-4 font-medium">{e.title}</td>
                                        <td className="px-5 py-4 text-muted">{fmt(e.start_at)}</td>
                                        <td className="px-5 py-4">
                                            <span className={`text-[11px] font-bold rounded-full px-2.5 py-1 ${EVENT_STATUS_STYLES[e.status] ?? 'bg-muted/15 text-muted'}`}>
                                                {e.status}
                                            </span>
                                        </td>
                                        <td className="px-5 py-4 text-right">{bookingCountByEvent[e.id] ?? 0}</td>
                                        <td className="px-5 py-4 text-right">{formatPence(grossByEvent[e.id] ?? 0)}</td>
                                        <td className="px-5 py-4 text-right font-medium">{formatPence(revenueByEvent[e.id] ?? 0)}</td>
                                        <td className="px-5 py-4 text-right">{formatPence(feesByEvent[e.id] ?? 0)}</td>
                                        <td className="px-5 py-4 text-right text-warm-green font-medium">{formatPence(netProfitByEvent[e.id] ?? 0)}</td>
                                    </tr>
                                ))}
                            </tbody>
                            {events.length > 0 && (
                                <tfoot className="border-t-2 border-border font-semibold bg-background/60">
                                    <tr>
                                        <td className="px-5 py-3.5" />
                                        <td className="px-5 py-3.5">Total</td>
                                        <td className="px-5 py-3.5" />
                                        <td className="px-5 py-3.5" />
                                        <td className="px-5 py-3.5 text-right">{bookings.filter(b => b.status === 'confirmed').length}</td>
                                        <td className="px-5 py-3.5 text-right">{formatPence(grossCollectedPence)}</td>
                                        <td className="px-5 py-3.5 text-right">{formatPence(lifetimeTicketRevenuePence)}</td>
                                        <td className="px-5 py-3.5 text-right">{formatPence(platformFeesCollectedPence)}</td>
                                        <td className="px-5 py-3.5 text-right text-warm-green">{formatPence(netProfitPence)}</td>
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </section>

                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                        <section className="bg-card rounded-2xl shadow-card p-6">
                            <h2 className="text-sm font-semibold mb-4">Account</h2>
                            <div className="grid grid-cols-2 gap-4 text-sm">
                                <div><p className="text-xs text-muted mb-0.5">Organiser</p><p className="font-medium">{organiser.profiles?.full_name ?? '—'}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Email</p><p className="font-medium">{organiser.profiles?.email ?? '—'}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Type</p><p className="font-medium">{organiser.organiser_type ?? '—'}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Joined</p><p className="font-medium">{fmt(organiser.created_at)}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Payout method</p><p className="font-medium capitalize">{organiser.payout_method.replace('_', ' ')}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Bank details</p><p className="font-medium">{organiser.bank_account_number ? `ending ····${String(organiser.bank_account_number).slice(-4)}` : <span className="text-accent">Not provided</span>}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Fees</p><p className="font-medium">{feeSummary}</p></div>
                                <div><p className="text-xs text-muted mb-0.5">Status</p><p className="font-medium">{organiser.is_suspended ? 'Suspended' : organiser.is_approved ? 'Approved' : 'Pending'}</p></div>
                            </div>
                        </section>
                        <section className="bg-card rounded-2xl shadow-card p-6">
                            <h2 className="text-sm font-semibold mb-3">Recent activity</h2>
                            {activity.length === 0 ? (
                                <p className="text-sm text-muted">No admin actions logged for this organiser.</p>
                            ) : (
                                <ul className="space-y-3 text-sm max-h-80 overflow-y-auto">
                                    {activity.map((a, i) => (
                                        <li key={i} className="flex items-start gap-3">
                                            <span className="w-2 h-2 rounded-full bg-accent mt-1.5 shrink-0" />
                                            <div>
                                                <p className="font-medium">{ACTION_LABELS[a.action] ?? a.action}</p>
                                                <p className="text-xs text-muted">{fmt(a.created_at)}</p>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    </div>
                </>
            )}

            {tab === 'Earnings & Payouts' && (
                <section className="bg-card rounded-2xl shadow-card overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Payout history</h2>
                        <span className="text-[11px] text-muted">Fee column shown — hidden on the organiser&apos;s own view</span>
                    </div>
                    <table className="w-full text-sm">
                        <thead className="bg-background text-xs text-muted uppercase tracking-wide">
                            <tr>
                                <th className="text-left px-5 py-3">Event</th>
                                <th className="text-right px-5 py-3">Gross</th>
                                <th className="text-right px-5 py-3">Fee withheld</th>
                                <th className="text-right px-5 py-3">Net to organiser</th>
                                <th className="text-left px-5 py-3">Status</th>
                                <th className="text-left px-5 py-3">Reference</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {payouts.length === 0 && (
                                <tr><td colSpan={6} className="px-5 py-6 text-center text-muted">No payout records.</td></tr>
                            )}
                            {payouts.map(p => (
                                <tr key={p.id} className="hover:bg-background/60">
                                    <td className="px-5 py-4 font-medium">{p.event?.title ?? '—'}</td>
                                    <td className="px-5 py-4 text-right">{formatPence(p.gross_pence || 0)}</td>
                                    <td className="px-5 py-4 text-right text-muted">{formatPence(p.fee_pence || 0)}</td>
                                    <td className="px-5 py-4 text-right font-medium">{formatPence(p.net_pence || 0)}</td>
                                    <td className="px-5 py-4">
                                        <span className={`text-[11px] font-bold rounded-full px-2.5 py-1 ${PAYOUT_STATUS_STYLES[p.status] ?? 'bg-muted/15 text-muted'}`}>
                                            {p.status}
                                        </span>
                                    </td>
                                    <td className="px-5 py-4 text-xs text-muted max-w-xs truncate" title={p.reference ?? ''}>{p.reference ?? '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}

            {tab === 'Analytics' && (
                <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-6">
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Confirmed bookings</p>
                            <p className="font-heading text-3xl">{bookings.filter(b => b.status === 'confirmed').length}</p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Average booking value</p>
                            <p className="font-heading text-3xl">
                                {formatPence(
                                    bookings.filter(b => b.status === 'confirmed').length > 0
                                        ? Math.round(lifetimeTicketRevenuePence / bookings.filter(b => b.status === 'confirmed').length)
                                        : 0,
                                )}
                            </p>
                        </div>
                        <div className="bg-card rounded-2xl shadow-card p-5">
                            <p className="text-xs text-muted uppercase tracking-wider mb-2">Events run</p>
                            <p className="font-heading text-3xl">{events.length}</p>
                        </div>
                    </div>
                    <section className="bg-card rounded-2xl shadow-card p-6">
                        <h2 className="text-sm font-semibold mb-4">Revenue by event</h2>
                        {events.length === 0 ? (
                            <p className="text-sm text-muted">No events yet.</p>
                        ) : (
                            <div className="space-y-3">
                                {events.map(e => {
                                    const rev = revenueByEvent[e.id] ?? 0
                                    const max = Math.max(1, ...events.map(ev => revenueByEvent[ev.id] ?? 0))
                                    const pct = Math.max(4, Math.round((rev / max) * 100))
                                    return (
                                        <div key={e.id}>
                                            <div className="flex items-center justify-between text-sm mb-1">
                                                <span className="font-medium truncate">{e.title}</span>
                                                <span className="text-muted">{formatPence(rev)} · {bookingCountByEvent[e.id] ?? 0} bookings</span>
                                            </div>
                                            <div className="h-2.5 rounded-full bg-background overflow-hidden">
                                                <div className="h-full bg-accent rounded-full" style={{ width: `${pct}%` }} />
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                        )}
                    </section>
                </>
            )}

            {tab === 'Team' && (
                <section className="bg-card rounded-2xl shadow-card overflow-hidden">
                    <table className="w-full text-sm">
                        <thead className="bg-background text-xs text-muted uppercase tracking-wide">
                            <tr>
                                <th className="text-left px-5 py-3">Name</th>
                                <th className="text-left px-5 py-3">Email</th>
                                <th className="text-left px-5 py-3">Privilege</th>
                                <th className="text-left px-5 py-3">Status</th>
                                <th className="text-left px-5 py-3">Added</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {team.length === 0 && (
                                <tr><td colSpan={5} className="px-5 py-6 text-center text-muted">No team members.</td></tr>
                            )}
                            {team.map(t => (
                                <tr key={t.id} className="hover:bg-background/60">
                                    <td className="px-5 py-4 font-medium">{t.profile?.full_name ?? '—'}</td>
                                    <td className="px-5 py-4 text-muted">{t.profile?.email ?? t.invited_email}</td>
                                    <td className="px-5 py-4 capitalize">{t.privilege.replace('_', ' ')}</td>
                                    <td className="px-5 py-4 capitalize">{t.status}</td>
                                    <td className="px-5 py-4 text-muted">{fmt(t.created_at)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
        </div>
    )
}
