import { NextRequest, NextResponse } from 'next/server'
import { getIP, errorReportLimiter } from '@/lib/rate-limit'
import { recordError } from '@/lib/error-report'
import { isBotUserAgent } from '@/lib/promoter-tracking'

// HX-53: the error screens (app/error.tsx, app/global-error.tsx) post here when a page breaks.
// Only the message, the page path and Next's digest are kept (no cookies, no form data).
export async function POST(request: NextRequest) {
    const done = () => new NextResponse(null, { status: 204 })
    try {
        const ua = request.headers.get('user-agent')
        if (isBotUserAgent(ua)) return done()
        const { success } = await errorReportLimiter(getIP(request))
        if (!success) return done()
        const body = await request.json().catch(() => null) as { message?: string; path?: string; digest?: string; stack?: string } | null
        if (!body?.message || typeof body.message !== 'string') return done()
        // Only a same-site path, never a full URL with someone's query string
        const path = typeof body.path === 'string' && body.path.startsWith('/') ? body.path.split('?')[0] : null
        await recordError({
            source: 'client',
            message: body.message,
            path,
            digest: typeof body.digest === 'string' ? body.digest : null,
            detail: typeof body.stack === 'string' ? body.stack : null,
            userAgent: ua,
        })
    } catch (err) {
        console.error('error report failed:', err)
    }
    return done()
}
