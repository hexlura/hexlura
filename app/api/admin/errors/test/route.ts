import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { recordError } from '@/lib/error-report'

// HX-53 DONE WHEN: "a test error reaches the developer's alert". Admin only: records a test
// error through the same path a real one takes (error log + in-app admin alert).
export async function POST() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { data: profile } = await createAdminClient().from('profiles').select('role').eq('id', user.id).single()
    if (profile?.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    // A new message each time (with the minute), so the once-an-hour alert rule lets it through
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
    await recordError({ source: 'server', message: `Test alert from System Status (${stamp} UTC)`, path: '/admin/system-status' })
    return NextResponse.json({ ok: true })
}
