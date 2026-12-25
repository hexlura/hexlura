'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'

const card = 'bg-card rounded-2xl shadow-card p-6 mb-6'
const cardTitle = 'text-sm font-semibold mb-4'

const CHANGE_LABELS: Record<string, string> = {
    create_event_draft: 'Created a draft event',
    update_event: 'Changed event details',
    set_event_poster: 'Set the event poster',
    add_ticket_type: 'Added a ticket type',
    update_ticket_type: 'Changed a ticket type',
    publish_event: 'Published an event',
    set_event_listing: 'Changed listed / unlisted',
    create_promo_code: 'Created a promo code',
    update_promo_code: 'Changed a promo code',
}

type Grant = { clientId: string; name: string; uri: string | null; grantedAt: string }

function fmt(iso: string) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
}

export default function AiAppsClient({ connectorUrl, activity, activityError }: {
    connectorUrl: string
    activity: { id: string; when: string; change: string; app: string }[]
    activityError: boolean
}) {
    const [grants, setGrants] = useState<Grant[] | null>(null)
    const [grantsError, setGrantsError] = useState('')
    const [busy, setBusy] = useState('')
    const [copied, setCopied] = useState(false)

    const load = useCallback(async () => {
        setGrantsError('')
        const supabase = createClient()
        const { data, error } = await supabase.auth.oauth.listGrants()
        if (error) {
            console.error('listGrants failed:', error)
            setGrants([])
            setGrantsError('Could not load connected apps right now.')
            return
        }
        setGrants((data || []).map(g => ({ clientId: g.client.id, name: g.client.name || 'AI app', uri: g.client.uri || null, grantedAt: g.granted_at })))
    }, [])

    useEffect(() => { void load() }, [load])

    async function disconnect(g: Grant) {
        if (!window.confirm(`Disconnect ${g.name}? It will lose access straight away.`)) return
        setBusy(g.clientId)
        const supabase = createClient()
        const { error } = await supabase.auth.oauth.revokeGrant({ clientId: g.clientId })
        setBusy('')
        if (error) { setGrantsError(`Could not disconnect ${g.name}. Please try again.`); return }
        await load()
    }

    return (
        <div className="max-w-3xl">
            <Link href="/organiser/settings" className="text-xs text-muted hover:text-text">← Settings</Link>
            <h1 className="font-heading text-3xl tracking-wide mt-2 mb-6">AI APPS</h1>

            <div className={card}>
                <h2 className={cardTitle}>Connect an AI app</h2>
                <p className="text-sm text-muted mb-3">In Claude: Settings → Connectors → Add custom connector. In ChatGPT: Settings → Apps → Create. Paste this link, then sign in to Hexlura and press Allow.</p>
                <div className="flex flex-col sm:flex-row gap-2">
                    <code className="flex-1 bg-background border border-border rounded-xl px-4 py-2.5 text-sm break-all">{connectorUrl}</code>
                    <button
                        type="button"
                        onClick={async () => { await navigator.clipboard.writeText(connectorUrl); setCopied(true); setTimeout(() => setCopied(false), 2000) }}
                        className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold"
                    >{copied ? 'Copied ✓' : 'Copy link'}</button>
                </div>
                <p className="text-xs text-muted mt-3">The AI app asks you before every change. It can&apos;t cancel events, give refunds, or change Stripe, bank or payout settings.</p>
            </div>

            <div className={card}>
                <h2 className={cardTitle}>Connected apps</h2>
                {grants === null ? <p className="text-sm text-muted">Loading…</p>
                    : grants.length === 0 ? <p className="text-sm text-muted">{grantsError || 'No AI apps connected.'}</p>
                        : (
                            <ul className="divide-y divide-border">
                                {grants.map(g => (
                                    <li key={g.clientId} className="flex items-center justify-between gap-4 py-3">
                                        <div>
                                            <p className="text-sm font-semibold">{g.name}</p>
                                            <p className="text-xs text-muted">Connected {fmt(g.grantedAt)}</p>
                                        </div>
                                        <button type="button" disabled={busy === g.clientId} onClick={() => disconnect(g)}
                                            className="px-4 py-2 rounded-xl border border-border text-xs font-semibold hover:bg-background disabled:opacity-60">
                                            {busy === g.clientId ? 'Disconnecting…' : 'Disconnect'}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                {grants && grants.length > 0 && grantsError && <p className="text-warm-red text-xs mt-3">{grantsError}</p>}
            </div>

            <div className={card}>
                <h2 className={cardTitle}>Changes made by AI apps</h2>
                {activityError ? <p className="text-sm text-muted">Could not load the change log right now.</p>
                    : activity.length === 0 ? <p className="text-sm text-muted">No changes yet.</p>
                        : (
                            <ul className="divide-y divide-border">
                                {activity.map(a => (
                                    <li key={a.id} className="py-2.5 flex justify-between gap-4 text-sm">
                                        <span>{CHANGE_LABELS[a.change] || a.change} <span className="text-muted">· {a.app}</span></span>
                                        <span className="text-xs text-muted whitespace-nowrap">{fmt(a.when)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
            </div>
        </div>
    )
}
