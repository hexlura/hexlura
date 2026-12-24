// HX-01: "Add to calendar" for an event. Pure helpers (no DB), used by the .ics route and
// the Google Calendar link on My Tickets.

export interface CalendarEventInput {
    id: string
    title: string
    slug: string
    start_at: string
    end_at?: string | null
    venue_name?: string | null
    venue_address?: string | null
    venue_postcode?: string | null
}

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.hexlura.com'

/** Events with no end time get a 3-hour slot, so the calendar entry isn't zero length. */
export function calendarEnd(ev: Pick<CalendarEventInput, 'start_at' | 'end_at'>): Date {
    const start = new Date(ev.start_at)
    const end = ev.end_at ? new Date(ev.end_at) : null
    return end && end.getTime() > start.getTime() ? end : new Date(start.getTime() + 3 * 60 * 60 * 1000)
}

/** 20261224T190000Z */
export function icsUtc(d: Date): string {
    return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/** RFC 5545 text escaping. */
function icsText(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1')
}

/** Lines longer than 75 octets are folded with CRLF + space (RFC 5545 3.1). */
const utf8 = new TextEncoder()
function fold(line: string): string {
    if (utf8.encode(line).length <= 75) return line
    const parts: string[] = []
    let current = ''
    let currentLen = 0
    for (const ch of line) {
        const len = utf8.encode(ch).length
        const limit = parts.length === 0 ? 75 : 74
        if (currentLen + len > limit) {
            parts.push(current)
            current = ''
            currentLen = 0
        }
        current += ch
        currentLen += len
    }
    if (current) parts.push(current)
    return parts.join('\r\n ')
}

export function eventLocation(ev: CalendarEventInput): string {
    const name = (ev.venue_name || '').trim()
    const address = (ev.venue_address || '').trim()
    const postcode = (ev.venue_postcode || '').trim()
    const parts = [name, address]
    // venue_address often already ends with the postcode
    if (postcode && !address.toLowerCase().includes(postcode.toLowerCase())) parts.push(postcode)
    return parts.filter(Boolean).join(', ')
}

export function eventUrl(ev: Pick<CalendarEventInput, 'slug'>): string {
    return `${SITE_URL}/events/${encodeURIComponent(ev.slug)}`
}

export function buildIcs(ev: CalendarEventInput, now: Date = new Date()): string {
    const url = eventUrl(ev)
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Hexlura//Tickets//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        `UID:${ev.id}@hexlura.com`,
        `DTSTAMP:${icsUtc(now)}`,
        `DTSTART:${icsUtc(new Date(ev.start_at))}`,
        `DTEND:${icsUtc(calendarEnd(ev))}`,
        `SUMMARY:${icsText(ev.title)}`,
        `LOCATION:${icsText(eventLocation(ev))}`,
        `DESCRIPTION:${icsText(`Your tickets: ${SITE_URL}/bookings\nEvent page: ${url}`)}`,
        `URL:${url}`,
        'END:VEVENT',
        'END:VCALENDAR',
    ]
    return lines.map(fold).join('\r\n') + '\r\n'
}

export function googleCalendarUrl(ev: CalendarEventInput): string {
    const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: ev.title,
        dates: `${icsUtc(new Date(ev.start_at))}/${icsUtc(calendarEnd(ev))}`,
        location: eventLocation(ev),
        details: `Event page: ${eventUrl(ev)}`,
    })
    return `https://calendar.google.com/calendar/render?${params.toString()}`
}
