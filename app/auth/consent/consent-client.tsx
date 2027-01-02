'use client'

import { useEffect, useState } from 'react'
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'
import { APP_NOT_ALLOWED, isAllowedRedirect } from '@/lib/mcp/allowed-apps'

interface Props {
    authorizationId: string
    email: string
    orgName: string
    canWrite: boolean
    blocked: string | null
}

type Details = { clientName: string; clientUri: string | null; redirectHost: string; allowed: boolean }

function hostOf(u: string | null | undefined): string {
    if (!u) return ''
    try { return new URL(u).host } catch { return '' }
}

export default function ConsentClient({ authorizationId, email, orgName, canWrite, blocked: accountBlocked }: Props) {
    const [details, setDetails] = useState<Details | null>(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState<'' | 'allow' | 'deny'>('')

    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const supabase = createClient()
            const { data, error: err } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)
            if (cancelled) return
            if (err || !data) {
                setError('This sign-in request has expired or is not valid. Start connecting again from your AI app.')
                return
            }
            if (!('authorization_id' in data)) {
                // Already allowed earlier: Supabase sends the person straight back to the app,
                // unless they are not allowed to use the connector any more.
                const allowed = isAllowedRedirect(data.redirect_url)
                if (!accountBlocked && allowed) { window.location.assign(data.redirect_url); return }
                setDetails({ clientName: 'This AI app', clientUri: null, redirectHost: hostOf(data.redirect_url), allowed })
                return
            }
            const d = data as OAuthAuthorizationDetails
            setDetails({
                clientName: d.client?.name || 'An AI app',
                clientUri: d.client?.uri || null,
                redirectHost: hostOf(d.redirect_uri),
                allowed: isAllowedRedirect(d.redirect_uri),
            })
        })()
        return () => { cancelled = true }
    }, [authorizationId, accountBlocked])

    const blocked = accountBlocked || (details && !details.allowed ? APP_NOT_ALLOWED : null)

    async function decide(allow: boolean) {
        setBusy(allow ? 'allow' : 'deny')
        setError('')
        const supabase = createClient()
        const res = allow
            ? await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
            : await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true })
        if (res.error || !res.data?.redirect_url) {
            setError('That did not work. Start connecting again from your AI app.')
            setBusy('')
            return
        }
        window.location.assign(res.data.redirect_url)
    }

    if (error && !details) {
        return (
            <section>
                <h1 className="font-heading text-3xl tracking-wide mb-2">CAN&apos;T CONNECT</h1>
                <p className="text-muted text-sm">{error}</p>
            </section>
        )
    }

    if (!details) {
        return <p className="text-muted text-sm">Loading…</p>
    }

    return (
        <section>
            <h1 className="font-heading text-3xl tracking-wide mb-1">CONNECT AN AI APP</h1>
            <p className="text-sm mb-5">
                <strong>{details.clientName}</strong> wants to use your Hexlura organiser account.
            </p>

            {blocked ? (
                <p className="text-sm text-accent bg-warm-red/10 rounded-lg px-3.5 py-2.5 mb-5">{blocked}</p>
            ) : (
                <div className="rounded-2xl border border-border bg-background p-4 text-sm space-y-2 mb-5">
                    <p><span className="text-muted">Account:</span> {orgName}</p>
                    <p><span className="text-muted">Signed in as:</span> {email}</p>
                    <p className="font-semibold pt-1">It will be able to:</p>
                    <ul className="list-disc pl-5 space-y-1 text-muted">
                        <li>See your events, ticket sales, bookings (buyer names only), check-ins, promo codes and payouts</li>
                        {canWrite
                            ? <li>Create and change events, tickets and promo codes, but only after you confirm each change in the chat</li>
                            : <li>Read only: as a team member it can&apos;t change anything</li>}
                    </ul>
                    <p className="text-muted pt-1">It can&apos;t cancel events, give refunds, or touch Stripe, bank or payout settings. Every change is logged, and you can disconnect it any time in Settings.</p>
                    {details.redirectHost && <p className="text-xs text-muted pt-1">You&apos;ll be sent back to {details.redirectHost}</p>}
                </div>
            )}

            {error && <p className="text-sm text-accent bg-warm-red/10 rounded-lg px-3.5 py-2.5 mb-4">{error}</p>}

            <div className="flex flex-col gap-3">
                {!blocked && (
                    <button
                        type="button" onClick={() => decide(true)} disabled={!!busy}
                        className="w-full py-3 rounded-full bg-accent text-white font-semibold shadow-glow hover:brightness-110 transition disabled:opacity-60 disabled:shadow-none"
                    >
                        {busy === 'allow' ? 'Allowing…' : 'Allow'}
                    </button>
                )}
                <button
                    type="button" onClick={() => decide(false)} disabled={!!busy}
                    className="w-full py-3 rounded-full border border-border bg-card text-sm font-semibold hover:bg-background transition disabled:opacity-60"
                >
                    {busy === 'deny' ? 'Cancelling…' : blocked ? 'Close' : 'Deny'}
                </button>
            </div>
        </section>
    )
}
