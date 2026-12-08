import type { MetadataRoute } from 'next'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.hexlura.com'

export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: '*',
            allow: '/',
            disallow: [
                '/admin',
                '/organiser',
                '/promoter',
                '/account',
                '/bookings',
                '/checkout',
                '/checkin',
                '/api',
                '/auth',
            ],
        },
        sitemap: `${SITE_URL}/sitemap.xml`,
    }
}
