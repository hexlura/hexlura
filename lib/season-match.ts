/**
 * DEV-12: seasonal homepage chips and tiles link to `/events?q=...`. A link whose search finds no
 * event lands the buyer on an empty page, so the homepage only shows links that match at least one
 * of the events it already loaded.
 *
 * This mirrors the search in app/(public)/events/events-client.tsx: commas and brackets are turned
 * into spaces and trimmed, then the text must appear (case-insensitive) in the title, description
 * or category. Pass the same set of events that /events lists (published, listed, not yet ended).
 */
type Searchable = { title?: string | null; description?: string | null; category?: string | null }

export function normaliseEventSearch(q: string): string {
    return q.replace(/[(),]/g, ' ').trim().toLowerCase()
}

export function searchMatchesAnyEvent(q: string, events: Searchable[]): boolean {
    const needle = normaliseEventSearch(q)
    if (!needle) return events.length > 0
    return events.some(e =>
        [e.title, e.description, e.category].some(field => (field || '').toLowerCase().includes(needle)),
    )
}
