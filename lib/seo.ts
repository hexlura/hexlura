import { Metadata } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'
import type { SeoMetadata, SeoGlobalDefaults } from '@/types'

async function getGlobalDefaults(): Promise<SeoGlobalDefaults> {
    const admin = createAdminClient()
    const { data } = await admin
        .from('platform_settings')
        .select('key, value')
        .in('key', ['seo_site_name', 'seo_default_og_image', 'seo_twitter_handle', 'seo_default_description'])

    const map: Record<string, string> = {}
    for (const row of (data || []) as { key: string; value: string }[]) {
        map[row.key] = row.value
    }

    return {
        site_name: map['seo_site_name'] || 'Hexlura',
        default_og_image: map['seo_default_og_image'] || '',
        twitter_handle: map['seo_twitter_handle'] || '',
        default_description: map['seo_default_description'] || 'Find and book the hottest events near you.',
    }
}

async function getPageSeo(pagePath: string): Promise<SeoMetadata | null> {
    const admin = createAdminClient()
    const { data } = await admin
        .from('seo_metadata')
        .select('*')
        .eq('page_path', pagePath)
        .single()
    return (data as SeoMetadata | null) ?? null
}

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.hexlura.com'

// DEV-11: used only when the admin hasn't set an image in SEO settings, so every page
// still has a share picture on WhatsApp/Instagram/Google.
const FALLBACK_OG_IMAGE = `${SITE_URL}/og-default.jpg`

// DEV-11: each main page gets its own description when the admin hasn't set one in
// /admin/seo, instead of all sharing the site-wide default.
const STATIC_PAGE_DESCRIPTIONS: Record<string, string> = {
    '/': 'Find and book live events across the UK: club nights, concerts, cultural festivals, comedy and more. Secure tickets with a QR code on your phone.',
    '/events': 'Browse upcoming events across the UK. Filter by city, date, category and price, then book your tickets in a few taps.',
    '/browse': 'Browse upcoming events across the UK by city, date and category, and book your tickets on Hexlura.',
    '/fees': 'How Hexlura booking fees work: what buyers pay on top of the ticket price, what organisers receive, and when fees are refunded.',
    '/how-it-works': 'How Hexlura works for buyers and organisers: find an event, book securely, get a QR ticket, and check in at the door.',
    '/business': 'Sell tickets for your events with Hexlura. List it, we help you promote it, and manage bookings, check-in and payouts in one place.',
    '/about': 'About Hexlura, the UK event ticketing platform helping organisers sell tickets and buyers discover events near them.',
    '/contact': 'Contact the Hexlura team about a booking, selling tickets for your event, or anything else.',
    '/terms': 'The terms of service for using Hexlura to buy or sell event tickets.',
    '/privacy': 'How Hexlura collects, uses and protects your personal data.',
    '/refund-policy': 'Hexlura refund policy: when ticket refunds apply and how to request one.',
    '/cookies': 'How Hexlura uses cookies and how you can manage your cookie choices.',
}

function buildMetadata(
    seo: SeoMetadata | null,
    defaults: SeoGlobalDefaults,
    fallbackTitle: string,
    fallbackDescription: string,
    fallbackOgImage?: string,
    canonicalPath?: string,
): Metadata {
    const title = seo?.title || fallbackTitle
    const description = seo?.description || fallbackDescription || defaults.default_description
    const ogImage = seo?.og_image_url || fallbackOgImage || defaults.default_og_image || FALLBACK_OG_IMAGE
    // Admin override wins; otherwise default to this page's own URL so every page carries one.
    const canonical = seo?.canonical_url || (canonicalPath ? `${SITE_URL}${canonicalPath}` : undefined)

    return {
        title,
        description,
        keywords: seo?.keywords || undefined,
        robots: seo?.robots || 'index, follow',
        alternates: canonical ? { canonical } : undefined,
        openGraph: {
            title: seo?.og_title || title,
            description: seo?.og_description || description,
            siteName: defaults.site_name,
            type: 'website',
            ...(ogImage ? { images: [{ url: ogImage, width: 1200, height: 630 }] } : {}),
        },
        twitter: {
            card: seo?.twitter_card || 'summary_large_image',
            title: seo?.og_title || title,
            description: seo?.og_description || description,
            ...(defaults.twitter_handle ? { site: defaults.twitter_handle } : {}),
            ...(ogImage ? { images: [ogImage] } : {}),
        },
    }
}

function formatPathAsTitle(pagePath: string): string {
    if (pagePath === '/') return 'Home'
    return pagePath
        .replace(/^\//, '')
        .replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
}

/**
 * Get metadata for a static page (e.g. /about, /how-it-works).
 * Fetches admin overrides from seo_metadata table, falls back to global defaults.
 */
export async function getStaticPageMetadata(pagePath: string): Promise<Metadata> {
    const [defaults, pageSeo] = await Promise.all([
        getGlobalDefaults(),
        getPageSeo(pagePath),
    ])

    const fallbackTitle = `${formatPathAsTitle(pagePath)} | ${defaults.site_name}`
    const description = STATIC_PAGE_DESCRIPTIONS[pagePath] || defaults.default_description
    return buildMetadata(pageSeo, defaults, fallbackTitle, description, undefined, pagePath)
}

/**
 * Get metadata for a dynamic page (e.g. /events/summer-party).
 * Checks for exact-path override first, then template override, then uses content-derived values.
 */
export async function getDynamicPageMetadata(
    resolvedPath: string,
    templatePath: string,
    contentMeta: { title: string; description: string; ogImage?: string },
): Promise<Metadata> {
    const [defaults, exactSeo, templateSeo] = await Promise.all([
        getGlobalDefaults(),
        getPageSeo(resolvedPath),
        getPageSeo(templatePath),
    ])

    const seo = exactSeo || templateSeo
    return buildMetadata(seo, defaults, contentMeta.title, contentMeta.description, contentMeta.ogImage, resolvedPath)
}

/**
 * Get JSON-LD structured data for a page, if configured by admin.
 */
export async function getPageJsonLd(pagePath: string): Promise<Record<string, unknown> | null> {
    const seo = await getPageSeo(pagePath)
    return seo?.json_ld || null
}
