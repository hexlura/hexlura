/** @type {import('next').NextConfig} */
const nextConfig = {
    // Don't advertise the framework to attackers (removes `X-Powered-By: Next.js`).
    poweredByHeader: false,
    // pdfkit (used by @react-pdf/renderer for ticket PDFs) requires its standard
    // font files at runtime via a resolution path Next.js's output file tracing
    // doesn't statically detect, so they get silently dropped from the deployed
    // serverless bundle — breaking every route that generates a ticket PDF
    // (booking confirmation emails, admin resend, direct ticket download) with
    // "Cannot find module '.../pdfkit/js/standard-fonts/Helvetica.cjs'" in prod
    // while working fine locally. Force-include them explicitly.
    experimental: {
        // Next 14 keeps every visited dynamic page in the browser for 30 s and reuses it on Link/Back
        // navigation, so data you just saved can show as "old" when you reopen it. These pages are all
        // per-user dynamic data — never serve a cached copy (this is the Next 15 default).
        staleTimes: { dynamic: 0 },
        outputFileTracingIncludes: {
            '/api/**/*': ['./node_modules/pdfkit/js/standard-fonts/**/*', './node_modules/pdfkit/js/data/**/*'],
        },
    },
    async headers() {
        return [
            {
                source: '/.well-known/apple-developer-merchantid-domain-association',
                headers: [
                    { key: 'Content-Type', value: 'application/json' },
                ],
            },
            {
                // Filenames are reused across re-encodes, so only mark immutable
                // if a future video swap also changes the filename (cache-busting).
                source: '/assets/videos/:path*',
                headers: [
                    { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
                ],
            },
            {
                // Directory suffix (_v2) is the cache-busting mechanism — any future
                // re-encode should ship under a new suffix rather than overwrite in place.
                source: '/assets/images/Heclura_Desk_Frames_v2/:path*',
                headers: [
                    { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
                ],
            },
            {
                source: '/(.*)',
                headers: [
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    // Vercel sets a 2-year HSTS by default; set it explicitly to also cover
                    // subdomains and opt into the browser preload list.
                    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
                    { key: 'X-XSS-Protection', value: '1; mode=block' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
                    {
                        key: 'Content-Security-Policy',
                        value: [
                            "default-src 'self'",
                            "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://maps.googleapis.com https://www.googletagmanager.com https://www.google-analytics.com https://connect.facebook.net",
                            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
                            "font-src 'self' https://fonts.gstatic.com",
                            "img-src 'self' data: blob: https://*.supabase.co https://images.unsplash.com https://*.stripe.com https://www.google-analytics.com https://*.google-analytics.com https://www.googletagmanager.com https://img.youtube.com https://www.facebook.com https://stats.g.doubleclick.net https://www.google.com https://www.google.co.uk https://lh3.googleusercontent.com",
                            "frame-src https://js.stripe.com https://hooks.stripe.com https://www.youtube.com https://www.youtube-nocookie.com",
                            "connect-src 'self' https://*.supabase.co https://api.stripe.com https://api.postcodes.io https://api.resend.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.facebook.com https://connect.facebook.net https://stats.g.doubleclick.net https://www.google.com https://www.google.co.uk https://googleads.g.doubleclick.net",
                        ].join('; ')
                    },
                ],
            },
        ]
    },
    images: {
        // Keep resized images for 31 days, so Vercel doesn't re-resize (and bill) them every
        // few hours. Anything that replaces an image must use a new URL (new name or ?v=).
        minimumCacheTTL: 2678400,
        remotePatterns: [
            {
                protocol: 'https',
                hostname: '*.supabase.co',
                pathname: '/storage/v1/object/public/**',
            },
            {
                protocol: 'https',
                hostname: 'images.unsplash.com',
            },
            {
                protocol: 'https',
                hostname: 'img.youtube.com',
            },
        ],
    },
};

export default nextConfig;
