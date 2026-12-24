import Link from 'next/link'
import EventCard from '@/components/events/EventCard'
import { FeeProvider } from '@/lib/fee-context'
import { getListingFees } from '@/lib/fees'
import type { Event } from '@/types'
import type { CityPageEvent } from '@/lib/city-pages'

// HX-33: what's on in one city. Tonight, this weekend, then everything coming up.
const TZ = 'Europe/London'
const ukDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d)

export default async function CityEventsPage({ name, slug, events }: { name: string; slug: string; events: CityPageEvent[] }) {
    const listingFees = await getListingFees()
    const now = new Date()
    const today = ukDay(now)
    // This weekend = Friday to Sunday (UK). From Friday on, it starts today.
    const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' }).format(now)
    const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday)
    const plusDays = (n: number) => ukDay(new Date(now.getTime() + n * 86400000))
    const weekendFrom = idx >= 4 ? today : plusDays(4 - idx)
    const weekendTo = plusDays(6 - idx)

    const dayOf = (e: CityPageEvent) => ukDay(new Date(e.start_at))
    // Already started but still on counts as tonight too
    const tonight = events.filter(e => dayOf(e) <= today && (!e.end_at || new Date(String(e.end_at)) >= now))
    const weekend = events.filter(e => dayOf(e) >= weekendFrom && dayOf(e) <= weekendTo && !tonight.includes(e))
    const grid = 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5'
    const card = (e: CityPageEvent) => <EventCard key={e.id} event={e as unknown as Event} />

    return (
        <FeeProvider fees={listingFees}>
            <div className="max-w-7xl mx-auto px-6 lg:px-10 py-10">
                <nav className="text-xs text-muted mb-4">
                    <Link href="/events" className="hover:text-text">Events</Link> <span aria-hidden="true">›</span> {name}
                </nav>
                <h1 className="font-heading text-5xl tracking-wide uppercase mb-2">Events in {name}</h1>
                <p className="text-muted mb-10">
                    {events.length} upcoming event{events.length === 1 ? '' : 's'} in {name}: club nights, live music, culture and more. Book on Hexlura.
                </p>

                {tonight.length > 0 && (
                    <section className="mb-12">
                        <h2 className="font-heading text-2xl tracking-wide mb-4">TONIGHT</h2>
                        <div className={grid}>{tonight.map(card)}</div>
                    </section>
                )}
                {weekend.length > 0 && (
                    <section className="mb-12">
                        <h2 className="font-heading text-2xl tracking-wide mb-4">THIS WEEKEND</h2>
                        <div className={grid}>{weekend.map(card)}</div>
                    </section>
                )}
                <section className="mb-8">
                    <h2 className="font-heading text-2xl tracking-wide mb-4">ALL UPCOMING</h2>
                    <div className={grid}>{events.map(card)}</div>
                </section>

                <Link href={`/events?city=${encodeURIComponent(name)}`} className="text-sm font-semibold text-accent hover:underline" data-city={slug}>
                    Search and filter events in {name} →
                </Link>
            </div>
        </FeeProvider>
    )
}
