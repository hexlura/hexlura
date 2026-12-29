import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { formatPence } from '@/lib/fees'
import { RevenueChart, type RevenueRange } from '@/components/organiser/RevenueChart'
import { resolveOrganiserId } from '@/lib/organiser-access'
import { generatePayoutsForOrganiser } from '@/lib/generate-payouts'
import { SetupChecklist, type ChecklistStep } from '@/components/organiser/SetupChecklist'

function fmt(d: string) {
    return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
function fmtShort(d: string) {
    return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export default async function OrganiserDashboardPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const serviceClient = createServiceClient()

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) redirect('/organiser/pending')

    let events: {
        id: string; title: string; start_at: string; end_at: string | null; venue_name: string | null; status: string;
        ticket_types: { quantity_total: number; quantity_sold: number }[]
    }[] = []
    try {
        if (organiserId) {
            const { data } = await serviceClient
                .from('events')
                .select('id, title, start_at, end_at, venue_name, status, ticket_types(quantity_total, quantity_sold)')
                .eq('organiser_id', organiserId)
            events = (data || []) as typeof events
        }
    } catch (e) {
        console.error('[OrganiserDashboard] events fetch failed:', e)
    }

    const eventIds = events.map(e => e.id)

    let bookings: {
        id: string; booking_ref: string; ticket_subtotal_pence: number | null; discount_pence: number | null; event_id: string;
        created_at: string; event: { title?: string } | null
    }[] = []
    try {
        if (eventIds.length > 0) {
            const { data } = await serviceClient
                .from('bookings')
                .select('id, booking_ref, ticket_subtotal_pence, discount_pence, event_id, created_at, event:events(title)')
                .in('event_id', eventIds)
                .eq('status', 'confirmed')
                .order('created_at', { ascending: false })
            bookings = (data || []) as typeof bookings
        }
    } catch (e) {
        console.error('[OrganiserDashboard] bookings fetch failed:', e)
    }

    const bookingIds = bookings.map(b => b.id)

    let items: { booking_id: string; quantity: number; attendee_name: string | null }[] = []
    try {
        if (bookingIds.length > 0) {
            const { data } = await serviceClient
                .from('booking_items')
                .select('booking_id, quantity, attendee_name')
                .in('booking_id', bookingIds)
            items = (data || []) as typeof items
        }
    } catch (e) {
        console.error('[OrganiserDashboard] booking_items fetch failed:', e)
    }

    // HX-46: first-time checklist. Each step ticks itself from real data.
    let checklist: ChecklistStep[] = []
    try {
        const [{ data: prof }, { count: linkCount }] = await Promise.all([
            serviceClient.from('organiser_profiles')
                .select('logo_url, cover_url, description, stripe_charges_enabled, payout_method, bank_account_number')
                .eq('id', organiserId).maybeSingle(),
            serviceClient.from('tracking_links').select('id', { count: 'exact', head: true }).eq('organiser_id', organiserId),
        ])
        const firstPublished = events.find(e => e.status === 'published' || e.status === 'ended')
        checklist = [
            {
                key: 'profile', label: 'Add your logo and a short bio', href: '/organiser/settings',
                done: !!prof && !!(prof.logo_url || prof.cover_url) && !!(prof.description || '').trim(),
            },
            {
                key: 'payout', label: 'Set how you get paid (Stripe or bank)', href: '/organiser/settings',
                done: !!prof && (!!prof.stripe_charges_enabled || (prof.payout_method === 'bank' && !!prof.bank_account_number)),
            },
            { key: 'event', label: 'Create your first event', href: '/organiser/events/new', done: events.length > 0 },
            {
                key: 'publish', label: 'Publish it', href: events[0] ? `/organiser/events/${events[0].id}/edit` : '/organiser/events/new',
                done: !!firstPublished,
            },
            {
                key: 'share', label: 'Share it with a tracking link', href: firstPublished ? `/organiser/events/${firstPublished.id}` : '/organiser/events',
                done: (linkCount ?? 0) > 0,
            },
        ]
    } catch (e) {
        console.error('[OrganiserDashboard] checklist failed:', e)
    }

    // Auto-generate payout records for completed events
    await generatePayoutsForOrganiser(organiserId)

    let pendingPayouts: { net_pence: number | null; scheduled_at: string | null }[] = []
    let paidOutPence = 0
    try {
        if (organiserId) {
            const { data: pendingData } = await serviceClient
                .from('payouts')
                .select('net_pence, scheduled_at')
                .eq('organiser_id', organiserId)
                .in('status', ['pending', 'failed'])
            pendingPayouts = (pendingData || []) as typeof pendingPayouts

            const { data: paidData } = await serviceClient
                .from('payouts')
                .select('net_pence')
                .eq('organiser_id', organiserId)
                .eq('status', 'paid')
            paidOutPence = (paidData || []).reduce((s, p) => s + (p.net_pence || 0), 0)
        }
    } catch (e) {
        console.error('[OrganiserDashboard] payouts fetch failed:', e)
    }

    // Net of any promo-code discount — ticket_subtotal_pence is always the pre-discount
    // face value, so revenue/payout figures must subtract discount_pence to reflect what
    // was actually collected (and what the organiser is actually owed).
    const netTicketPence = (b: { ticket_subtotal_pence: number | null; discount_pence: number | null }) =>
        (b.ticket_subtotal_pence || 0) - (b.discount_pence || 0)

    const totalRevenuePence = bookings.reduce((s, b) => s + netTicketPence(b), 0)
    const totalTicketsSold = items.reduce((s, i) => s + i.quantity, 0)

    // Current Balance = everything earned minus what has already been paid out to the organiser
    const currentBalancePence = totalRevenuePence - paidOutPence

    const now = new Date().toISOString()
    const upcoming = events
        .filter(e => e.status === 'published' && e.start_at > now)
        .sort((a, b) => a.start_at.localeCompare(b.start_at))

    // "Current" tickets = tickets sold for events that haven't ended yet
    // (active or upcoming). Matches the home-page definition of an active event.
    const currentEventIds = new Set(
        events.filter(e => !e.end_at || e.end_at >= now).map(e => e.id),
    )
    const currentBookingIds = new Set(
        bookings.filter(b => currentEventIds.has(b.event_id)).map(b => b.id),
    )
    const currentTicketsSold = items
        .filter(i => currentBookingIds.has(i.booking_id))
        .reduce((s, i) => s + i.quantity, 0)

    const payoutPence = pendingPayouts.reduce((s, p) => s + (p.net_pence || 0), 0)

    const chartMap: Record<string, number> = {}
    for (let i = 29; i >= 0; i--) {
        const d = new Date(); d.setDate(d.getDate() - i)
        chartMap[d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })] = 0
    }
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 30)
    for (const b of bookings.filter(b => new Date(b.created_at) >= cutoff)) {
        const k = new Date(b.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
        if (k in chartMap) chartMap[k] += netTicketPence(b) / 100
    }
    const chartData = Object.entries(chartMap).map(([date, revenue]) => ({ date, revenue }))

    const buyerByBooking: Record<string, string> = {}
    for (const it of items) {
        if (!buyerByBooking[it.booking_id]) buyerByBooking[it.booking_id] = it.attendee_name || 'Guest'
    }

    // ── Derived display data (all from the real queries above) ──────────────
    const DAY_MS = 86400000
    const nowMs = Date.now()
    const ageDays = (iso: string) => (nowMs - new Date(iso).getTime()) / DAY_MS
    const revLast30 = bookings.filter(b => ageDays(b.created_at) < 30).reduce((s, b) => s + netTicketPence(b), 0)
    const revPrev30 = bookings.filter(b => ageDays(b.created_at) >= 30 && ageDays(b.created_at) < 60).reduce((s, b) => s + netTicketPence(b), 0)
    // Only show a trend when there is a previous period to compare against
    const revDeltaPct = revPrev30 > 0 ? Math.round(((revLast30 - revPrev30) / revPrev30) * 100) : null

    // Daily ticket counts over the same 30-day window as the revenue chart
    const dateKey = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    const bookingDateKey: Record<string, string> = {}
    for (const b of bookings) bookingDateKey[b.id] = dateKey(b.created_at)
    const ticketMap: Record<string, number> = Object.fromEntries(chartData.map(d => [d.date, 0]))
    for (const it of items) {
        const k = bookingDateKey[it.booking_id]
        if (k && k in ticketMap) ticketMap[k] += it.quantity
    }
    const ticketSeries = chartData.map(d => ticketMap[d.date] || 0)

    const sparkOf = (values: number[]) => {
        const max = Math.max(...values, 0)
        if (max <= 0 || values.length < 2) return undefined
        return values.map((v, i) => `${Math.round((i / (values.length - 1)) * 100)},${(26 - (v / max) * 24).toFixed(1)}`).join(' ')
    }

    // Average sell-through across upcoming events (sold / capacity)
    const upCap = upcoming.reduce((s, e) => s + e.ticket_types.reduce((a, t) => a + t.quantity_total, 0), 0)
    const upSold = upcoming.reduce((s, e) => s + e.ticket_types.reduce((a, t) => a + t.quantity_sold, 0), 0)
    const sellThroughPct = upCap > 0 ? Math.min(100, Math.round((upSold / upCap) * 100)) : 0

    // Revenue chart ranges: 30 / 90 days daily, 12 months monthly (net of discounts)
    const dailySeries = (days: number) => {
        const m: Record<string, number> = {}
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(); d.setDate(d.getDate() - i)
            m[d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })] = 0
        }
        const from = new Date(); from.setDate(from.getDate() - days)
        for (const b of bookings) {
            if (new Date(b.created_at) < from) continue
            const k = new Date(b.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
            if (k in m) m[k] += netTicketPence(b) / 100
        }
        return Object.entries(m).map(([date, revenue]) => ({ date, revenue }))
    }
    const monthlySeries = () => {
        const label = (d: Date) => d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })
        const m: Record<string, number> = {}
        for (let i = 11; i >= 0; i--) {
            const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i)
            m[label(d)] = 0
        }
        for (const b of bookings) {
            const k = label(new Date(b.created_at))
            if (k in m) m[k] += netTicketPence(b) / 100
        }
        return Object.entries(m).map(([date, revenue]) => ({ date, revenue }))
    }
    const revenueRanges: RevenueRange[] = [
        { key: '30D', label: '30D', subtitle: 'Last 30 days · Daily ticket revenue', data: chartData },
        { key: '90D', label: '90D', subtitle: 'Last 90 days · Daily ticket revenue', data: dailySeries(90) },
        { key: '1Y', label: '1Y', subtitle: 'Last 12 months · Monthly ticket revenue', data: monthlySeries() },
    ]

    const iconProps = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 } as const
    const pillMuted = 'text-muted bg-background'
    const pillGreen = 'text-warm-green bg-warm-green/10'
    const pillRed = 'text-warm-red bg-warm-red/10'

    type Kpi = {
        label: string
        value: string
        chip: string
        icon: React.ReactNode
        pill?: { text: string; cls: string }
        spark?: { points: string | undefined; color: string }
        footer?: React.ReactNode
    }

    const kpis: Kpi[] = [
        {
            label: 'Total Revenue', value: formatPence(totalRevenuePence),
            chip: 'bg-warm-red/10 text-warm-red',
            icon: <span className="font-heading text-lg leading-none">£</span>,
            pill: revDeltaPct === null ? undefined : { text: `${revDeltaPct >= 0 ? '▲' : '▼'} ${Math.abs(revDeltaPct)}%`, cls: revDeltaPct >= 0 ? pillGreen : pillRed },
            spark: { points: sparkOf(chartData.map(d => d.revenue)), color: '#E63950' },
        },
        {
            label: 'Current Balance', value: formatPence(currentBalancePence),
            chip: 'bg-warm-amber/10 text-warm-amberText',
            icon: <svg {...iconProps}><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M2 10h20" /></svg>,
            pill: { text: 'Pending payout', cls: pillMuted },
            footer: <p className="text-xs text-muted">Earnings pending payout</p>,
        },
        {
            label: 'Tickets Sold', value: currentTicketsSold.toLocaleString(),
            chip: 'bg-warm-orange/10 text-warm-orangeText',
            icon: <svg {...iconProps}><path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z" /></svg>,
            pill: { text: `${totalTicketsSold.toLocaleString()} total`, cls: pillMuted },
            spark: { points: sparkOf(ticketSeries), color: '#FF7A3D' },
        },
        {
            label: 'Upcoming Events', value: String(upcoming.length),
            chip: 'bg-warm-yellow/10 text-warm-yellowText',
            icon: <svg {...iconProps}><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M8 2v4M16 2v4M3 10h18" /></svg>,
            pill: { text: `${upcoming.length} live`, cls: pillMuted },
            footer: (
                <p className="text-xs text-muted">
                    {upcoming[0]
                        ? <>Next: <span className="text-text font-medium">{fmtShort(upcoming[0].start_at)} · {upcoming[0].title}</span></>
                        : 'None scheduled'}
                </p>
            ),
        },
        {
            label: 'Payout Balance', value: formatPence(payoutPence),
            chip: 'bg-warm-amber/10 text-warm-amberText',
            icon: <svg {...iconProps}><path d="M12 2v13M6 9l6 6 6-6" /><path d="M4 19h16" /></svg>,
            pill: { text: payoutPence > 0 ? 'Available' : 'Pending', cls: payoutPence > 0 ? pillGreen : pillMuted },
            footer: <Link href="/organiser/payouts" className="text-xs text-accent font-semibold hover:underline">View Payouts →</Link>,
        },
    ]

    const avatarGradients = [
        'from-accent to-warm-orange',
        'from-warm-yellow to-warm-orange',
        'from-warm-orange to-accent',
        'from-warm-green to-warm-amber',
    ]
    // Percentage pill tone per upcoming-event row, as in the mockup
    const pctTones = [
        'text-accent bg-warm-red/10',
        'text-warm-orangeText bg-warm-orange/10',
        'text-warm-amberText bg-warm-amber/10',
        'text-warm-yellowText bg-warm-yellow/10',
        'text-warm-green bg-warm-green/10',
    ]
    const initialsOf = (name: string) => {
        const parts = name.trim().split(/\s+/).filter(Boolean)
        if (parts.length === 0) return '?'
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
        return (parts[0][0] + parts[1][0]).toUpperCase()
    }

    return (
        <div className="max-w-7xl">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-8 gap-4">
                <div>
                    <h1 className="font-heading text-4xl tracking-wide">DASHBOARD</h1>
                    <p className="text-muted text-sm mt-1">
                        {events.length === 0
                            ? "Welcome — create your first event to get started."
                            : "Welcome back — here's how your events are performing."}
                    </p>
                </div>
                <div className="flex items-center gap-3">
                    <Link
                        href="/organiser/events/new"
                        className="bg-text text-white px-5 py-3 rounded-xl text-sm font-semibold shadow-soft hover:shadow-hover hover:-translate-y-0.5 transition-all flex items-center gap-2"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>
                        New Event
                    </Link>
                </div>
            </div>

            {checklist.length > 0 && checklist.some(c => !c.done) && <SetupChecklist steps={checklist} />}

            {/* KPIs with sparklines */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-5 mb-6">
                {kpis.map(kpi => (
                    <div key={kpi.label} className="bg-card rounded-2xl shadow-card p-6 hover:shadow-hover transition-shadow">
                        <div className="flex items-center justify-between mb-4">
                            <span className={`w-10 h-10 rounded-xl flex items-center justify-center ${kpi.chip}`}>
                                {kpi.icon}
                            </span>
                            {kpi.pill && (
                                <span className={`text-xs font-semibold px-2 py-1 rounded-full ${kpi.pill.cls}`}>{kpi.pill.text}</span>
                            )}
                        </div>
                        <p className="text-xs text-muted uppercase tracking-wider mb-1">{kpi.label}</p>
                        <p className="font-heading text-3xl mb-3">{kpi.value}</p>
                        {kpi.spark?.points
                            ? (
                                <svg viewBox="0 0 100 28" className="w-full h-7" preserveAspectRatio="none">
                                    <polyline fill="none" stroke={kpi.spark.color} strokeWidth="2" points={kpi.spark.points} />
                                </svg>
                            )
                            : kpi.footer}
                    </div>
                ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
                {/* Revenue chart */}
                <div className="lg:col-span-2 bg-card rounded-2xl shadow-card p-6">
                    <RevenueChart ranges={revenueRanges} />
                </div>

                {/* Sell-through gauge */}
                <div className="bg-card rounded-2xl shadow-card p-6 flex flex-col items-center justify-center text-center">
                    <h2 className="text-sm font-semibold self-start mb-2">Avg. Sell-Through</h2>
                    <svg width="150" height="150" viewBox="0 0 120 120" className="my-1">
                        <defs>
                            <linearGradient id="sellThroughGradient" x1="0" y1="0" x2="1" y2="1">
                                <stop offset="0%" stopColor="#E63950" />
                                <stop offset="100%" stopColor="#F5A623" />
                            </linearGradient>
                        </defs>
                        <circle cx="60" cy="60" r="50" fill="none" stroke="#F1E7E2" strokeWidth="14" />
                        <circle
                            cx="60" cy="60" r="50" fill="none" stroke="url(#sellThroughGradient)" strokeWidth="14" strokeLinecap="round"
                            strokeDasharray="314" strokeDashoffset={314 * (1 - sellThroughPct / 100)} transform="rotate(-90 60 60)"
                        />
                        <text x="60" y="56" textAnchor="middle" fontSize="30" fill="#1A0E0C" style={{ fontFamily: 'var(--font-heading)' }}>{sellThroughPct}%</text>
                        <text x="60" y="74" textAnchor="middle" fontSize="9" fill="#6B5D56" style={{ fontFamily: 'var(--font-body)' }}>capacity</text>
                    </svg>
                    <p className="text-xs text-muted mt-2">
                        {upcoming.length > 0
                            ? `Across ${upcoming.length} upcoming event${upcoming.length === 1 ? '' : 's'}`
                            : 'No upcoming events'}
                    </p>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Recent bookings */}
                <div className="lg:col-span-2 bg-card rounded-2xl shadow-card p-6">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-4">
                        <h2 className="text-sm font-semibold">Recent Bookings</h2>
                        <Link href="/organiser/bookings" className="text-xs text-accent font-medium hover:underline">View all →</Link>
                    </div>
                    <div className="flex flex-col divide-y divide-border">
                        {bookings.length === 0 && (
                            <p className="text-center text-muted text-xs py-8">No bookings yet</p>
                        )}
                        {bookings.slice(0, 10).map((b, i) => {
                            const buyer = buyerByBooking[b.id] || 'Guest'
                            return (
                                <Link key={b.id} href={`/organiser/bookings/${b.booking_ref}`} className="flex items-center gap-3 py-3">
                                    <div className={`w-9 h-9 rounded-full bg-gradient-to-br ${avatarGradients[i % avatarGradients.length]} flex items-center justify-center text-white text-xs font-bold shrink-0`}>
                                        {initialsOf(buyer)}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-medium truncate">{buyer}</p>
                                        <p className="text-xs text-muted truncate">
                                            {b.event?.title || '—'} · <span className="font-mono">{b.booking_ref}</span>
                                        </p>
                                    </div>
                                    <div className="text-right shrink-0">
                                        <p className="text-sm font-semibold">{formatPence(netTicketPence(b))}</p>
                                        <p className="text-[11px] text-muted">{fmtShort(b.created_at)}</p>
                                    </div>
                                </Link>
                            )
                        })}
                    </div>
                </div>

                {/* Upcoming events */}
                <div className="bg-card rounded-2xl shadow-card p-6">
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-sm font-semibold">Upcoming Events</h2>
                        <Link href="/organiser/events" className="text-xs text-accent font-medium hover:underline">View all →</Link>
                    </div>
                    <div className="flex flex-col gap-5">
                        {upcoming.length === 0 && (
                            <p className="text-muted text-xs text-center py-6">No upcoming events</p>
                        )}
                        {upcoming.slice(0, 5).map((e, i) => {
                            const cap = e.ticket_types.reduce((s, t) => s + t.quantity_total, 0)
                            const sold = e.ticket_types.reduce((s, t) => s + t.quantity_sold, 0)
                            const pct = cap > 0 ? Math.round((sold / cap) * 100) : 0
                            return (
                                <div key={e.id} className="pb-5 border-b border-border last:border-0 last:pb-0">
                                    <div className="flex items-start justify-between gap-2">
                                        <Link href={`/organiser/events/${e.id}`} className="text-sm font-semibold truncate hover:underline">{e.title}</Link>
                                        {cap > 0 && (
                                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${pctTones[i % pctTones.length]}`}>{pct}%</span>
                                        )}
                                    </div>
                                    <p className="text-xs text-muted mt-0.5">{fmt(e.start_at)}{e.venue_name ? ' · ' + e.venue_name : ''}</p>
                                    {cap > 0 && (
                                        <>
                                            <div className="h-2 bg-background rounded-full overflow-hidden mt-3">
                                                <div className="h-full bg-gradient-to-r from-accent to-warm-orange rounded-full" style={{ width: pct + '%' }} />
                                            </div>
                                            <div className="flex justify-between text-[11px] text-muted mt-1"><span>{sold} sold</span><span>{cap} cap</span></div>
                                        </>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                </div>
            </div>
        </div>
    )
}
