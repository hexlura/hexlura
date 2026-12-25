import { createAdminClient } from '@/lib/supabase/admin'
import AiActivityClient, { type ActivityRow } from './ai-activity-client'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'AI Activity' }

// Admin view of every change made through the MCP connector (audit_logs, action mcp.*), plus the
// platform-wide on/off switch (platform_settings.mcp_enabled; not set = on). The admin layout
// already restricts this page to admins.
export default async function AdminAiActivityPage({ searchParams }: { searchParams: { page?: string } }) {
    const admin = createAdminClient()
    const page = Math.max(1, parseInt(searchParams.page ?? '1') || 1)
    const pageSize = 50

    const [{ data: logs, count, error }, { data: setting }] = await Promise.all([
        admin.from('audit_logs')
            .select('id, action, entity_type, entity_id, metadata, created_at, actor_id, profiles(full_name)', { count: 'exact' })
            .like('action', 'mcp.%')
            .order('created_at', { ascending: false })
            .range((page - 1) * pageSize, page * pageSize - 1),
        admin.from('platform_settings').select('value').eq('key', 'mcp_enabled').maybeSingle(),
    ])
    if (error) console.error('[admin ai-activity] read failed:', error.message)

    const orgIds = Array.from(new Set((logs || []).map(l => (l.metadata as Record<string, unknown> | null)?.organiser_id).filter((x): x is string => typeof x === 'string')))
    const orgNames = new Map<string, string>()
    if (orgIds.length) {
        const { data: orgs } = await admin.from('organiser_profiles').select('id, org_name').in('id', orgIds)
        for (const o of orgs || []) orgNames.set(o.id, o.org_name)
    }

    const rows: ActivityRow[] = (logs || []).map(l => {
        const m = (l.metadata || {}) as Record<string, unknown>
        const prof = l.profiles as unknown as { full_name: string | null } | null
        return {
            id: l.id as string,
            when: l.created_at as string,
            tool: String(l.action).slice(4),
            organiser: orgNames.get(String(m.organiser_id)) || '—',
            person: prof?.full_name || '—',
            app: String(m.client_name || 'AI app'),
            before: m.before ?? null,
            after: m.after ?? null,
        }
    })

    return (
        <AiActivityClient
            rows={rows}
            enabled={setting?.value !== 'false'}
            page={page}
            totalPages={Math.max(1, Math.ceil((count || 0) / pageSize))}
            loadError={!!error}
        />
    )
}
