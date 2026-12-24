import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getIP, trackVisitLimiter } from '@/lib/rate-limit'
import { isBotUserAgent } from '@/lib/promoter-tracking'

// HX-27: counts one visit on an organiser's tracking link. Always answers 204, so it tells a
// caller nothing about which links exist. Bots and floods are dropped without counting.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
    const done = () => new NextResponse(null, { status: 204 })
    try {
        if (isBotUserAgent(request.headers.get('user-agent'))) return done()
        const body = await request.json().catch(() => null) as { event_id?: string; code?: string } | null
        const eventId = body?.event_id || ''
        const code = (body?.code || '').toLowerCase()
        if (!UUID_RE.test(eventId) || !/^[a-z0-9-]{2,30}$/.test(code)) return done()
        const { success } = await trackVisitLimiter(getIP(request))
        if (!success) return done()

        const svc = createServiceClient()
        const { data: link } = await svc.from('tracking_links').select('id').eq('event_id', eventId).eq('code', code).maybeSingle()
        if (link?.id) {
            const { error } = await svc.rpc('increment_tracking_link_visit', { p_link_id: link.id })
            if (error) console.error('tracking link visit count failed:', error.message)
        }
    } catch (err) {
        console.error('tracking link visit failed:', err)
    }
    return done()
}
