import { createServiceClient } from '@/lib/supabase/service'
import { notifyAdmins } from '@/lib/notify-admins'

/**
 * HX-53: keeps site and server errors in error_events (migration 100) and alerts the admins
 * in-app the first time a message is seen in an hour. No outside service and no email.
 * Never throws: reporting an error must not cause another one.
 */
export async function recordError(e: {
    source: 'client' | 'server' | 'uptime'
    message: string
    path?: string | null
    digest?: string | null
    detail?: string | null
    userAgent?: string | null
}): Promise<void> {
    try {
        const message = (e.message || 'Unknown error').slice(0, 500)
        const svc = createServiceClient()
        const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
        const { count: seen } = await svc.from('error_events').select('id', { count: 'exact', head: true })
            .eq('message', message).gte('created_at', since)

        const { error } = await svc.from('error_events').insert({
            source: e.source,
            message,
            path: e.path ? e.path.slice(0, 300) : null,
            digest: e.digest ? e.digest.slice(0, 100) : null,
            detail: e.detail ? e.detail.slice(0, 4000) : null,
            user_agent: e.userAgent ? e.userAgent.slice(0, 300) : null,
        })
        if (error) { console.error('recordError insert failed:', error.message); return }

        if (!seen) {
            await notifyAdmins({
                type: 'site_error',
                title: e.source === 'uptime' ? 'Site check failed' : 'New error on the site',
                body: `${message}${e.path ? ` (${e.path.slice(0, 120)})` : ''}`.slice(0, 300),
                link: '/admin/system-status',
            })
        }
    } catch (err) {
        console.error('recordError failed:', err)
    }
}
