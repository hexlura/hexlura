import { createServiceClient } from '@/lib/supabase/service'

/**
 * HX-19: while an organiser hides the address until booking, the street address, postcode and
 * map pin live in event_private_venues (migration 101), which only the server can read; the
 * public events row has NULL there. Server code that shows the address to someone allowed to
 * see it (a buyer with a booking, a ticket holder, the organiser, an admin, or a ticket/email
 * for one of them) calls revealVenue() to put the values back. Server-only (service role).
 *
 * If the table isn't there yet (migration not applied) or nothing is hidden, the event comes
 * back unchanged, so this is safe to call everywhere.
 */

type VenueFields = {
    venue_address?: string | null
    venue_postcode?: string | null
    lat?: number | string | null
    lng?: number | string | null
    venue_lat?: number | null
    venue_lng?: number | null
}

type PrivateRow = {
    event_id: string
    venue_address: string | null
    venue_postcode: string | null
    lat: number | string | null
    lng: number | string | null
    venue_lat: number | null
    venue_lng: number | null
}

async function loadPrivate(eventIds: string[]): Promise<Map<string, PrivateRow>> {
    const ids = Array.from(new Set(eventIds.filter(Boolean)))
    const out = new Map<string, PrivateRow>()
    if (!ids.length) return out
    const { data, error } = await createServiceClient().from('event_private_venues')
        .select('event_id, venue_address, venue_postcode, lat, lng, venue_lat, venue_lng').in('event_id', ids)
    if (error) {
        // Table not created yet = nothing is stored privately; anything else is worth a log line
        if (!/event_private_venues/.test(error.message)) console.error('revealVenue failed:', error.message)
        return out
    }
    for (const r of (data || []) as PrivateRow[]) out.set(r.event_id, r)
    return out
}

function overlay<T extends VenueFields>(ev: T, p: PrivateRow | undefined): T {
    if (!p) return ev
    const next = { ...ev }
    // Only fields the caller selected are filled in, so the shape stays the same
    if ('venue_address' in ev) next.venue_address = ev.venue_address ?? p.venue_address
    if ('venue_postcode' in ev) next.venue_postcode = ev.venue_postcode ?? p.venue_postcode
    if ('lat' in ev) next.lat = ev.lat ?? p.lat
    if ('lng' in ev) next.lng = ev.lng ?? p.lng
    if ('venue_lat' in ev) next.venue_lat = ev.venue_lat ?? p.venue_lat
    if ('venue_lng' in ev) next.venue_lng = ev.venue_lng ?? p.venue_lng
    return next
}

/** One event: the same object with its private address filled in where one is stored. */
export async function revealVenue<T extends VenueFields>(eventId: string | null | undefined, ev: T): Promise<T>
export async function revealVenue<T extends VenueFields>(eventId: string | null | undefined, ev: T | null): Promise<T | null>
export async function revealVenue<T extends VenueFields>(eventId: string | null | undefined, ev: T | null): Promise<T | null> {
    if (!ev || !eventId) return ev
    try {
        return overlay(ev, (await loadPrivate([eventId])).get(eventId))
    } catch (err) {
        console.error('revealVenue failed:', err)
        return ev
    }
}

/** Many events at once (lists): pairs of [eventId, event]. */
export async function revealVenues<T extends VenueFields>(pairs: [string | null | undefined, T | null][]): Promise<(T | null)[]> {
    try {
        const map = await loadPrivate(pairs.map(([id]) => id || ''))
        return pairs.map(([id, ev]) => (ev && id ? overlay(ev, map.get(id)) : ev))
    } catch (err) {
        console.error('revealVenues failed:', err)
        return pairs.map(([, ev]) => ev)
    }
}
