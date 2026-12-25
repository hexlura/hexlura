import { createServiceClient } from '@/lib/supabase/service'
import type { McpOrganiserContext } from './context'
import type { McpAuthExtra } from './auth'

// Every change made through the AI connector is saved in audit_logs (service-role insert only,
// migration 078), with action "mcp.<tool>". Admins see them on /admin/ai-activity and organisers see
// their own through the get_ai_activity tool and /organiser/settings/ai-apps.

export async function logMcpChange(p: {
    ctx: McpOrganiserContext
    auth: McpAuthExtra
    tool: string
    entityType: 'event' | 'ticket_type' | 'promo_code'
    entityId: string
    eventId: string | null
    before: unknown
    after: unknown
    nonce: string
}): Promise<void> {
    const service = createServiceClient()
    const { error } = await service.from('audit_logs').insert({
        actor_id: p.ctx.userId,
        action: `mcp.${p.tool}`,
        entity_type: p.entityType,
        entity_id: p.entityId,
        metadata: {
            source: 'mcp',
            organiser_id: p.ctx.organiserId,
            event_id: p.eventId,
            client_id: p.auth.clientId,
            client_name: p.auth.clientName,
            tool: p.tool,
            before: p.before ?? null,
            after: p.after ?? null,
            confirm_nonce: p.nonce,
        },
    })
    // The change already happened; a failed log line must be loud, not silent.
    if (error) console.error(`[mcp] audit log insert failed (${p.tool}):`, error.message)
}
