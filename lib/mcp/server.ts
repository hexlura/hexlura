import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import { authExtra, type McpAuthExtra } from './auth'
import { APP_NOT_ALLOWED } from './allowed-apps'
import { isMcpEnabled, resolveMcpContext, type McpOrganiserContext } from './context'
import { fail, toToolError } from './util'
import { registerReadTools } from './tools/read'
import { registerWriteTools } from './tools/write'

export type Runner = (
    extra: { authInfo?: AuthInfo },
    tool: string,
    fn: (ctx: McpOrganiserContext, auth: McpAuthExtra) => Promise<CallToolResult>,
) => Promise<CallToolResult>

// Every tool call: check the token's person, that the connector is switched on, and resolve the
// organiser account fresh (so a suspension or a removed team member takes effect immediately).
const run: Runner = async (extra, tool, fn) => {
    const auth = authExtra(extra.authInfo)
    if (!auth) return fail('Not signed in to Hexlura. Reconnect the Hexlura connector.')
    if (!auth.clientAllowed) return fail(APP_NOT_ALLOWED)
    try {
        if (!(await isMcpEnabled(auth.email))) return fail('The Hexlura AI connector is switched off at the moment.')
        const ctx = await resolveMcpContext(auth.userId)
        return await fn(ctx, auth)
    } catch (e) {
        return toToolError(e, tool)
    }
}

export const MCP_INSTRUCTIONS = [
    'You are connected to one Hexlura organiser account (UK event ticketing).',
    'Money is in pence in inputs (1500 = £15.00). Times are UK time like 2027-03-06T19:30.',
    'Every change is two-step: call the tool without confirm_code to get a preview, show it to the person, and only call again with confirm_code after they clearly say yes.',
    'Cancelling events, refunds, Stripe, bank and payout settings are done on hexlura.com: use get_site_link.',
    'Buyer emails and phone numbers are never shared.',
].join(' ')

export function registerHexluraTools(server: McpServer) {
    registerReadTools(server, run)
    registerWriteTools(server, run)
}
