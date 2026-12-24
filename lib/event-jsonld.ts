// HX-36: schema.org Event data for Google (date, place, price) on public event pages.
// Pure: built from rows the event page already loaded. Never used for unlisted (private) events.

// No imports on purpose, so scripts/test-buildkit-six.mts can run it with plain node.

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.hexlura.com'

export interface JsonLdTicket {
    name: string
    price_pence: number
    quantity_total: number
    quantity_sold: number
    sale_starts_at?: string | null
    sale_ends_at?: string | null
}

export interface JsonLdEvent {
    title: string
    slug: string
    description?: string | null
    status: string
    is_unlisted?: boolean | null
    start_at: string
    end_at?: string | null
    venue_name?: string | null
    venue_address?: string | null
    venue_city?: string | null
    venue_postcode?: string | null
    hide_address?: boolean | null
    venue_area?: string | null
    banner_url?: string | null
    banner_images?: string[] | null
}

export interface JsonLdOrganiser {
    org_name?: string | null
    slug?: string | null
}

/** Only for events anyone can find: published (or ended / cancelled), never unlisted or drafts. */
export function shouldEmitEventJsonLd(ev: Pick<JsonLdEvent, 'status' | 'is_unlisted'>): boolean {
    return !ev.is_unlisted && ['published', 'ended', 'cancelled'].includes(ev.status)
}

function plainText(html: string | null | undefined, max = 500): string | undefined {
    if (!html) return undefined
    const text = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ').trim()
    if (!text) return undefined
    return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}


export function buildEventJsonLd(args: {
    event: JsonLdEvent
    organiser: JsonLdOrganiser | null
    tickets: JsonLdTicket[]
    /** Buyer's all-in price in pence for one of this ticket bought on its own (what the ticket list shows). */
    allInPence: (t: JsonLdTicket) => number
    now?: Date
}): Record<string, unknown> {
    const { event, organiser, tickets, allInPence } = args
    const now = args.now ?? new Date()
    const url = `${SITE_URL}/events/${encodeURIComponent(event.slug)}`
    const images = (event.banner_images?.length ? event.banner_images : event.banner_url ? [event.banner_url] : [])
        .filter(Boolean)

    const offers = tickets.map(t => {
        const soldOut = (t.quantity_total - t.quantity_sold) <= 0 || (!!t.sale_ends_at && new Date(t.sale_ends_at) < now)
        const availability = soldOut
            ? 'https://schema.org/SoldOut'
            : t.sale_starts_at && new Date(t.sale_starts_at) > now ? 'https://schema.org/PreOrder' : 'https://schema.org/InStock'
        const offer: Record<string, unknown> = {
            '@type': 'Offer',
            name: (t.name || '').trim(),
            url,
            price: (Math.max(0, allInPence(t)) / 100).toFixed(2),
            priceCurrency: 'GBP',
            availability,
        }
        if (t.sale_starts_at) offer.validFrom = new Date(t.sale_starts_at).toISOString()
        return offer
    })

    const address: Record<string, unknown> = { '@type': 'PostalAddress', addressCountry: 'GB' }
    // HX-19: an organiser who hides the address until booking gets only the area here too
    const hidden = event.hide_address === true
    if (!hidden && event.venue_address) address.streetAddress = event.venue_address
    const locality = hidden ? ((event.venue_area || '').trim() || event.venue_city) : event.venue_city
    if (locality) address.addressLocality = locality
    if (!hidden && event.venue_postcode) address.postalCode = event.venue_postcode

    const data: Record<string, unknown> = {
        '@context': 'https://schema.org',
        '@type': 'Event',
        name: event.title.trim(),
        startDate: new Date(event.start_at).toISOString(),
        eventStatus: event.status === 'cancelled' ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
        eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
        location: {
            '@type': 'Place',
            name: event.venue_name || event.venue_city || 'Venue',
            address,
        },
        url,
    }
    if (event.end_at) data.endDate = new Date(event.end_at).toISOString()
    const description = plainText(event.description)
    if (description) data.description = description
    if (images.length) data.image = images
    if (offers.length) data.offers = offers
    if (organiser?.org_name) {
        data.organizer = {
            '@type': 'Organization',
            name: organiser.org_name.trim(),
            ...(organiser.slug ? { url: `${SITE_URL}/organisers/${encodeURIComponent(organiser.slug)}` } : {}),
        }
    }
    return data
}

/** JSON for a <script type="application/ld+json">, with "<" escaped so text can't close the tag. */
export function jsonLdScript(data: unknown): string {
    return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}
