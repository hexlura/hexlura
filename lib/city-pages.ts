import { createServiceClient } from '@/lib/supabase/service'
import { LONDON_BOROUGHS } from '@/lib/uk-places'

/**
 * HX-33: /events/<city> pages. A city has a page only while it has at least one public,
 * upcoming event (published, not unlisted, not ended), so there are no empty pages.
 * An event whose link is the same word (an event called "london") always wins: the event
 * page looks for the event first and only then for a city.
 * London takes in the 33 borough names that older events saved as their city.
 */

const BOROUGH_SET = new Set(LONDON_BOROUGHS.map(b => b.toLowerCase()))

export function citySlug(name: string | null | undefined): string {
    const n = (name || '').trim()
    if (!n) return ''
    if (BOROUGH_SET.has(n.toLowerCase())) return 'london'
    return n.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

const PUBLIC_UPCOMING = (nowIso: string) => `end_at.gte.${nowIso},end_at.is.null`

export interface CityPageEvent {
    id: string
    venue_city: string | null
    start_at: string
    [k: string]: unknown
}

/** Every city with a page right now: slug, display name, count. Used by the sitemap too. */
export async function listCityPages(): Promise<{ slug: string; name: string; count: number }[]> {
    const nowIso = new Date().toISOString()
    const { data } = await createServiceClient().from('events').select('venue_city')
        .eq('status', 'published').eq('is_unlisted', false).or(PUBLIC_UPCOMING(nowIso))
    const map = new Map<string, { name: string; count: number }>()
    for (const r of (data || []) as { venue_city: string | null }[]) {
        const slug = citySlug(r.venue_city)
        if (!slug) continue
        const name = slug === 'london' ? 'London' : (r.venue_city || '').trim()
        const cur = map.get(slug)
        if (cur) cur.count += 1
        else map.set(slug, { name, count: 1 })
    }
    return Array.from(map.entries()).map(([slug, v]) => ({ slug, ...v })).sort((a, b) => b.count - a.count)
}

/** Upcoming public events in one city, soonest first. null when the city has no page. */
export async function loadCityEvents(slug: string): Promise<{ name: string; events: CityPageEvent[] } | null> {
    if (!/^[a-z0-9-]{2,60}$/.test(slug)) return null
    const nowIso = new Date().toISOString()
    const { data } = await createServiceClient().from('events').select('*, ticket_types(*)')
        .eq('status', 'published').eq('is_unlisted', false).or(PUBLIC_UPCOMING(nowIso))
        .order('start_at', { ascending: true }).limit(500)
    const events = ((data || []) as CityPageEvent[]).filter(e => citySlug(e.venue_city) === slug)
    if (!events.length) return null
    const name = slug === 'london' ? 'London' : String(events[0].venue_city || '').trim()
    return { name, events }
}
