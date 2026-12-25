import { metadataCorsOptionsRequestHandler } from 'mcp-handler'
import { supabaseAuthServerMetadataUrl } from '@/lib/mcp/oauth-meta'

// Some MCP clients (older spec) look for the authorization server metadata on the MCP server's own
// origin. Pass Supabase Auth's document through unchanged (it is public), so those clients find it.

export const dynamic = 'force-dynamic'

export async function GET() {
    try {
        const res = await fetch(supabaseAuthServerMetadataUrl(), { cache: 'no-store' })
        const text = await res.text()
        return new Response(text, {
            status: res.status,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' },
        })
    } catch (e) {
        console.error('[mcp] auth server metadata fetch failed:', e)
        return new Response(JSON.stringify({ error: 'unavailable' }), { status: 502, headers: { 'Content-Type': 'application/json' } })
    }
}

export const OPTIONS = metadataCorsOptionsRequestHandler()
