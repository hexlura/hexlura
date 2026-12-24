import type { MetadataRoute } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'
import { listCityPages } from '@/lib/city-pages'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.hexlura.com'

// Regenerated on-demand, cached for 1 hour - new events/organisers show up without a deploy.
export const revalidate = 3600

const STATIC_PAGES: { path: string; priority: number }[] = [
    { path: '/', priority: 1 },
    { path: '/events', priority: 0.9 },
    { path: '/how-it-works', priority: 0.6 },
    { path: '/business', priority: 0.6 },
    { path: '/about', priority: 0.5 },
    { path: '/contact', priority: 0.4 },
    { path: '/terms', priority: 0.3 },
    { path: '/privacy', priority: 0.3 },
    { path: '/refund-policy', priority: 0.3 },
    { path: '/fees', priority: 0.3 },
    { path: '/cookies', priority: 0.2 },
]

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const adminClient = createAdminClient()

    const [{ data: events }, { data: organisers }] = await Promise.all([
        adminClient
            .from('events')
            .select('slug, created_at, organiser_id')
            .in('status', ['published', 'ended'])
            .eq('is_unlisted', false),
        adminClient
            .from('organiser_profiles')
            .select('id, slug, created_at')
            .not('slug', 'is', null)
            .eq('is_approved', true)
            .eq('is_suspended', false),
    ])

    // NEW-3: only list organiser pages that have at least one public event. Test and empty
    // accounts (e.g. a pentest organiser whose only event is a draft) were being sent to Google.
    const organisersWithPublicEvents = new Set((events || []).map(e => e.organiser_id))

    const staticEntries: MetadataRoute.Sitemap = STATIC_PAGES.map(({ path, priority }) => ({
        url: `${SITE_URL}${path}`,
        changeFrequency: path === '/' || path === '/events' ? 'hourly' : 'monthly',
        priority,
    }))

    const eventEntries: MetadataRoute.Sitemap = (events || []).map(e => ({
        url: `${SITE_URL}/events/${e.slug}`,
        lastModified: e.created_at ? new Date(e.created_at) : undefined,
        changeFrequency: 'daily',
        priority: 0.7,
    }))

    const organiserEntries: MetadataRoute.Sitemap = (organisers || [])
        .filter(o => organisersWithPublicEvents.has(o.id))
        .map(o => ({
        url: `${SITE_URL}/organisers/${o.slug}`,
        lastModified: o.created_at ? new Date(o.created_at) : undefined,
        changeFrequency: 'weekly',
        priority: 0.5,
    }))

    // HX-33: only cities that have public upcoming events right now
    const cityEntries: MetadataRoute.Sitemap = (await listCityPages().catch(() => [])).map(c => ({
        url: `${SITE_URL}/events/${c.slug}`,
        changeFrequency: 'daily',
        priority: 0.6,
    }))

    return [...staticEntries, ...cityEntries, ...eventEntries, ...organiserEntries]
}
