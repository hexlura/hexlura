import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { registerHexluraTools, MCP_INSTRUCTIONS } from '@/lib/mcp/server'
import { verifyMcpToken } from '@/lib/mcp/auth'

// Hexlura's MCP server (remote connector for Claude, ChatGPT and other AI apps).
// Public address: https://mcp.hexlura.com (rewritten here by middleware) or /api/mcp/mcp.
// Stateless Streamable HTTP; no SSE, no Redis. Sign-in: Supabase Auth OAuth 2.1 (see
// app/.well-known/oauth-protected-resource). Tools: lib/mcp/tools/*.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const handler = createMcpHandler(
    (server) => { registerHexluraTools(server) },
    {
        serverInfo: { name: 'Hexlura', version: '1.0.0' },
        instructions: MCP_INSTRUCTIONS,
    },
    { basePath: '/api/mcp', disableSse: true, maxDuration: 60, verboseLogs: false },
)

const authed = withMcpAuth(handler, verifyMcpToken, { required: true })

export { authed as GET, authed as POST, authed as DELETE }
