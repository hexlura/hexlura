import { generateProtectedResourceMetadata, getPublicOrigin, metadataCorsOptionsRequestHandler } from 'mcp-handler'
import { supabaseIssuer } from '@/lib/mcp/oauth-meta'

// RFC 9728 protected-resource metadata for the MCP server. Tells AI apps that sign-in is done by
// Supabase Auth's OAuth 2.1 server. Served at /.well-known/oauth-protected-resource and at the
// path-suffixed form (/.well-known/oauth-protected-resource/api/mcp/mcp) that some clients ask for.

export const dynamic = 'force-dynamic'

export function GET(req: Request) {
    const origin = getPublicOrigin(req)
    const host = new URL(origin).hostname
    const resource = host.startsWith('mcp.') || host.startsWith('mcp-test.') ? `${origin}/` : `${origin}/api/mcp/mcp`
    const body = generateProtectedResourceMetadata({
        authServerUrls: [supabaseIssuer()],
        resourceUrl: resource,
        additionalMetadata: { resource_name: 'Hexlura', scopes_supported: [] as string[] },
    })
    return new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' },
    })
}

export const OPTIONS = metadataCorsOptionsRequestHandler()
