import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { resolveManagingOrganiserId } from '@/lib/organiser-access'
import { isMcpEnabled } from '@/lib/mcp/context'
import AiAppsClient from './ai-apps-client'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'AI apps' }

// Connected AI apps (MCP connector): how to connect, which apps this person allowed (their own
// OAuth grants, listed and revoked in the browser with their session), and recent changes made by
// AI apps on this organiser account (audit_logs, action mcp.*).
export default async function AiAppsPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')
    if (!(await isMcpEnabled(user.email))) redirect('/organiser/settings')

    const organiserId = await resolveManagingOrganiserId(user.id)
    if (!organiserId) redirect('/organiser')

    const service = createServiceClient()
    const { data: logs, error } = await service.from('audit_logs')
        .select('id, action, created_at, metadata')
        .like('action', 'mcp.%').eq('metadata->>organiser_id', organiserId)
        .order('created_at', { ascending: false }).limit(30)
    if (error) console.error('[ai-apps] log read failed:', error.message)

    const connectorUrl = process.env.NEXT_PUBLIC_MCP_URL || 'https://mcp.hexlura.com'

    return (
        <AiAppsClient
            connectorUrl={connectorUrl}
            activity={(logs || []).map(l => {
                const m = (l.metadata || {}) as Record<string, unknown>
                return { id: l.id as string, when: l.created_at as string, change: String(l.action).slice(4), app: String(m.client_name || 'AI app') }
            })}
            activityError={!!error}
        />
    )
}
