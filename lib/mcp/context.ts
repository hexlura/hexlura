import { createServiceClient } from '@/lib/supabase/service'
import { getLatestLegalDocument } from '@/lib/legal'

// Who is calling and which organiser account they act for.
//
// The organiser is ALWAYS taken from the signed-in person, never from tool input, so an AI app can
// never ask for another organiser's data. Same access rules as the organiser dashboard:
// - admins are refused (v1 is for organisers only)
// - door staff are refused (check-in only)
// - the account must be approved, not suspended, and on the latest Terms
// Writes follow the site's database rules: on the website only the account OWNER can change events,
// tickets and promo codes (RLS), so MCP write tools are owner-only too. Team members
// (co-organiser, event manager) get the read tools.

export type McpRole = 'owner' | 'co_organiser' | 'event_manager'

export interface McpOrganiserContext {
    userId: string
    organiserId: string
    orgName: string
    role: McpRole
    canWrite: boolean
}

export class McpAccessError extends Error {}

// OFF unless an admin has switched it on. MCP_TEST_EMAILS (server env, comma-separated) lists
// accounts that may use it while it is off for everyone else, for testing sign-in.
export async function isMcpEnabled(email?: string | null): Promise<boolean> {
    const testers = (process.env.MCP_TEST_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean)
    if (email && testers.includes(email.toLowerCase())) return true
    const service = createServiceClient()
    const { data, error } = await service
        .from('platform_settings').select('value').eq('key', 'mcp_enabled').maybeSingle()
    if (error) {
        console.error('[mcp] mcp_enabled read failed:', error.message)
        return false // fail closed
    }
    // Not set = off. Admin switches it on at /admin/ai-activity.
    return data?.value === 'true'
}

export async function resolveMcpContext(userId: string): Promise<McpOrganiserContext> {
    const service = createServiceClient()

    const { data: profile, error: profileErr } = await service
        .from('profiles').select('role').eq('id', userId).maybeSingle()
    if (profileErr) throw profileErr
    if (profile?.role === 'admin') {
        throw new McpAccessError('Admin accounts cannot use the Hexlura AI connector. Sign in with an organiser account.')
    }

    let organiserId: string | null = null
    let role: McpRole = 'owner'

    const { data: owned, error: ownedErr } = await service
        .from('organiser_profiles').select('id').eq('user_id', userId).maybeSingle()
    if (ownedErr) throw ownedErr
    if (owned) {
        organiserId = owned.id
    } else {
        const { data: teams, error: teamErr } = await service
            .from('organiser_team')
            .select('organiser_id, privilege')
            .eq('user_id', userId)
            .eq('status', 'active')
            .neq('privilege', 'door_staff')
            .limit(1)
        if (teamErr) throw teamErr
        const team = teams?.[0]
        if (team) {
            organiserId = team.organiser_id
            role = team.privilege === 'co_organiser' ? 'co_organiser' : 'event_manager'
        }
    }
    if (!organiserId) {
        throw new McpAccessError('This Hexlura account is not an organiser account (door staff cannot use the AI connector).')
    }

    const { data: org, error: orgErr } = await service
        .from('organiser_profiles')
        .select('id, org_name, is_approved, is_suspended, terms_version')
        .eq('id', organiserId).maybeSingle()
    if (orgErr) throw orgErr
    if (!org) throw new McpAccessError('Organiser account not found.')
    if (!org.is_approved) throw new McpAccessError('This organiser account is waiting for Hexlura approval.')
    if (org.is_suspended) throw new McpAccessError('This organiser account is suspended. Contact Hexlura support.')

    const latestTerms = await getLatestLegalDocument('terms')
    if (latestTerms && org.terms_version !== latestTerms.version) {
        throw new McpAccessError('Please accept the latest Hexlura organiser terms on hexlura.com first, then try again.')
    }

    return {
        userId,
        organiserId,
        orgName: org.org_name || 'Your organiser account',
        role,
        canWrite: role === 'owner',
    }
}

/** Throws unless the event belongs to the caller's organiser account. Returns the event row. */
export async function requireOwnEvent<T extends Record<string, unknown>>(
    ctx: McpOrganiserContext, eventId: string, columns: string
): Promise<T> {
    if (!UUID_RE.test(eventId)) throw new McpAccessError('That event id is not valid.')
    const service = createServiceClient()
    const { data, error } = await service
        .from('events').select(`organiser_id, ${columns}`).eq('id', eventId).maybeSingle()
    if (error) throw error
    const row = data as unknown as (T & { organiser_id: string }) | null
    if (!row || row.organiser_id !== ctx.organiserId) throw new McpAccessError('Event not found in your account.')
    return row
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
