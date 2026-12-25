import { createClient as createAnonClient } from '@supabase/supabase-js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import { createServiceClient } from '@/lib/supabase/service'

// Token check for the MCP endpoint.
//
// AI apps sign in through Supabase Auth's OAuth 2.1 server, which issues ordinary Supabase user
// JWTs with a `client_id` claim naming the AI app. We verify the token against Supabase Auth itself
// (not just decode it), same trust level as lib/supabase/getRequestUser.ts, and then insist the token
// came from an OAuth grant: a plain website session token has no client_id and is refused, so every
// MCP call is tied to an AI app the person allowed, and revoking that app cuts it off.

export interface McpAuthExtra {
    userId: string
    email: string | null
    clientId: string
    clientName: string
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    try {
        const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
        const payload = JSON.parse(json)
        return payload && typeof payload === 'object' ? payload as Record<string, unknown> : null
    } catch {
        return null
    }
}

const clientNameCache = new Map<string, { name: string; at: number }>()

async function lookupClientName(clientId: string): Promise<string> {
    const cached = clientNameCache.get(clientId)
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.name
    let name = 'AI app'
    try {
        const service = createServiceClient()
        const { data, error } = await service.auth.admin.oauth.getClient(clientId)
        if (error) console.error('[mcp] client lookup failed:', error.message)
        if (data?.client_name) name = data.client_name.slice(0, 80)
    } catch (e) {
        console.error('[mcp] client lookup threw:', e)
    }
    clientNameCache.set(clientId, { name, at: Date.now() })
    return name
}

export async function verifyMcpToken(_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
    if (!bearerToken || bearerToken.length > 8192) return undefined

    const payload = decodeJwtPayload(bearerToken)
    const clientId = typeof payload?.client_id === 'string' ? payload.client_id : null
    if (!clientId) return undefined // not an OAuth-issued token

    const anon = createAnonClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
        }
    )
    const { data: { user }, error } = await anon.auth.getUser(bearerToken)
    if (error || !user) return undefined

    const exp = typeof payload?.exp === 'number' ? payload.exp : undefined
    const extra: McpAuthExtra = {
        userId: user.id,
        email: user.email ?? null,
        clientId,
        clientName: await lookupClientName(clientId),
    }
    return {
        token: bearerToken,
        clientId,
        scopes: [],
        expiresAt: exp,
        extra: extra as unknown as Record<string, unknown>,
    }
}

export function authExtra(authInfo: AuthInfo | undefined): McpAuthExtra | null {
    const extra = authInfo?.extra as unknown as McpAuthExtra | undefined
    if (!extra?.userId || !extra.clientId) return null
    return extra
}
