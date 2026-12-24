import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'

// HX-53: uptime check target. 200 when the app and the database answer, 503 otherwise.
export const dynamic = 'force-dynamic'

export async function GET() {
    const started = Date.now()
    try {
        const { error } = await createServiceClient().from('platform_settings').select('key', { head: true, count: 'exact' }).limit(1)
        if (error) throw error
        return NextResponse.json({ ok: true, db: 'ok', ms: Date.now() - started }, { headers: { 'Cache-Control': 'no-store' } })
    } catch {
        return NextResponse.json({ ok: false, db: 'error' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
}
