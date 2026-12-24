/**
 * HX-19: an organiser can keep the street address private until someone books. The public then
 * sees only the area (venue_area, or the city when blank). Buyers see the full address on their
 * booking, ticket PDF and emails, which read the event row directly and are unchanged.
 *
 * Page-level only: the address is still in the events row, so anything that reads the row
 * itself (the public data API) can still get it. Pages here just stop showing it.
 */

export interface VenuePrivacyFields {
    hide_address?: boolean | null
    venue_area?: string | null
    venue_city?: string | null
    venue_name?: string | null
}

export function isAddressHidden(event: VenuePrivacyFields): boolean {
    return event.hide_address === true
}

/** What the public sees in place of the street address: the area, else the city, else nothing. */
export function publicArea(event: VenuePrivacyFields): string {
    return (event.venue_area || '').trim() || (event.venue_city || '').trim()
}
