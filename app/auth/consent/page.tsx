import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isMcpEnabled, McpAccessError, resolveMcpContext } from '@/lib/mcp/context'
import ConsentClient from './consent-client'

// OAuth consent page for AI apps (Claude, ChatGPT, ...) connecting to Hexlura through the MCP
// connector. Supabase Auth's OAuth 2.1 server sends people here with ?authorization_id=... (set as
// the "authorization path" in the Supabase dashboard). The person must be signed in; we check they
// are allowed to use the connector BEFORE offering Allow, so admins and door staff only get Deny.

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Allow an AI app · Hexlura', robots: { index: false, follow: false } }

const ID_RE = /^[A-Za-z0-9_-]{8,200}$/

export default async function ConsentPage({ searchParams }: { searchParams: { authorization_id?: string } }) {
    const authorizationId = searchParams.authorization_id || ''
    if (!ID_RE.test(authorizationId)) {
        return (
            <section>
                <h1 className="font-heading text-3xl tracking-wide mb-2">LINK NOT VALID</h1>
                <p className="text-muted text-sm">This sign-in link is broken or has expired. Start connecting again from your AI app.</p>
            </section>
        )
    }

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user || user.is_anonymous) {
        redirect(`/auth/login?next=${encodeURIComponent(`/auth/consent?authorization_id=${authorizationId}`)}`)
    }

    let blocked: string | null = null
    let orgName = ''
    let canWrite = false
    try {
        if (!(await isMcpEnabled(user.email))) throw new McpAccessError('The Hexlura AI connector is switched off at the moment.')
        const ctx = await resolveMcpContext(user.id)
        orgName = ctx.orgName
        canWrite = ctx.canWrite
    } catch (e) {
        if (e instanceof McpAccessError) blocked = e.message
        else {
            console.error('[consent] access check failed:', e)
            blocked = 'Something went wrong on Hexlura. Please try again in a moment.'
        }
    }

    return (
        <ConsentClient
            authorizationId={authorizationId}
            email={user.email ?? ''}
            orgName={orgName}
            canWrite={canWrite}
            blocked={blocked}
        />
    )
}
