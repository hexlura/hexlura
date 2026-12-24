'use client'

import { useCallback, useEffect, useState } from 'react'

interface LinkRow {
    id: string
    label: string
    code: string
    visits: number
    orders: number
    tickets: number
    revenue_pence: number
}

const SUGGESTIONS = ['IG bio', 'WhatsApp group', 'Poster', 'Facebook', 'TikTok']

// HX-27: per-channel tracking links for one event, with visits, tickets and ticket money per link.
export function TrackingLinksCard({ eventId, eventUrl }: { eventId: string; eventUrl: string }) {
    const [links, setLinks] = useState<LinkRow[]>([])
    const [loading, setLoading] = useState(true)
    const [unavailable, setUnavailable] = useState(false)
    const [label, setLabel] = useState('')
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [copiedId, setCopiedId] = useState('')

    const load = useCallback(async () => {
        try {
            const res = await fetch(`/api/organiser/events/${eventId}/tracking-links`, { cache: 'no-store' })
            const data = await res.json()
            setLinks(data.links || [])
            setUnavailable(!!data.unavailable)
        } catch { setError('Could not load your links.') }
        setLoading(false)
    }, [eventId])

    useEffect(() => { void load() }, [load])

    async function create(name: string) {
        if (!name.trim()) return
        setBusy(true); setError('')
        const res = await fetch(`/api/organiser/events/${eventId}/tracking-links`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: name }),
        })
        const data = await res.json().catch(() => ({}))
        setBusy(false)
        if (!res.ok) { setError(data.error || 'Could not create the link.'); return }
        setLinks(l => [...l, data.link]); setLabel('')
    }

    async function remove(id: string) {
        if (!window.confirm('Delete this link? Sales already made through it stay counted in your bookings.')) return
        const res = await fetch(`/api/organiser/events/${eventId}/tracking-links?link=${id}`, { method: 'DELETE' })
        if (res.ok) setLinks(l => l.filter(x => x.id !== id))
    }

    async function copy(row: LinkRow) {
        try {
            await navigator.clipboard.writeText(`${eventUrl}?src=${row.code}`)
            setCopiedId(row.id); setTimeout(() => setCopiedId(''), 2000)
        } catch { /* clipboard blocked */ }
    }

    const fmt = (p: number) => `£${(p / 100).toFixed(2)}`
    const unused = SUGGESTIONS.filter(s => !links.some(l => l.label.toLowerCase() === s.toLowerCase()))

    return (
        <div className="bg-card rounded-2xl shadow-card p-6">
            <h2 className="text-sm font-semibold">Tracking links</h2>
            <p className="text-xs text-muted mt-0.5 mb-4">Make a link for each place you share the event, and see which one sells tickets.</p>

            {loading ? <p className="text-sm text-muted">Loading…</p> : unavailable ? (
                <p className="text-sm text-muted">Tracking links aren&apos;t switched on yet.</p>
            ) : (
                <>
                    {links.length > 0 && (
                        <div className="overflow-x-auto -mx-2 mb-4">
                            <table className="w-full text-sm min-w-[480px]">
                                <thead>
                                    <tr className="text-left text-xs text-muted">
                                        <th className="px-2 py-2 font-semibold">Link</th>
                                        <th className="px-2 py-2 font-semibold text-right">Visits</th>
                                        <th className="px-2 py-2 font-semibold text-right">Tickets</th>
                                        <th className="px-2 py-2 font-semibold text-right">Revenue</th>
                                        <th className="px-2 py-2" />
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border">
                                    {links.map(l => (
                                        <tr key={l.id}>
                                            <td className="px-2 py-2.5">
                                                <p className="font-medium">{l.label}</p>
                                                <p className="text-[11px] text-muted break-all">?src={l.code}</p>
                                            </td>
                                            <td className="px-2 py-2.5 text-right">{l.visits}</td>
                                            <td className="px-2 py-2.5 text-right">{l.tickets}</td>
                                            <td className="px-2 py-2.5 text-right">{fmt(l.revenue_pence)}</td>
                                            <td className="px-2 py-2.5 text-right whitespace-nowrap">
                                                <button type="button" onClick={() => copy(l)} className="text-xs font-semibold text-accent hover:underline mr-3">
                                                    {copiedId === l.id ? 'Copied!' : 'Copy link'}
                                                </button>
                                                <button type="button" onClick={() => remove(l.id)} className="text-xs text-muted hover:text-warm-red">Delete</button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    <form onSubmit={e => { e.preventDefault(); void create(label) }} className="flex gap-2">
                        <input
                            value={label}
                            onChange={e => setLabel(e.target.value.slice(0, 40))}
                            placeholder='Name, like "IG bio"'
                            aria-label="Link name"
                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg bg-background border border-border text-sm"
                        />
                        <button type="submit" disabled={busy || !label.trim()} className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-accent text-white disabled:opacity-50">
                            {busy ? 'Adding…' : 'Add link'}
                        </button>
                    </form>
                    {unused.length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-3">
                            {unused.map(s => (
                                <button key={s} type="button" disabled={busy} onClick={() => create(s)} className="px-3 py-1.5 rounded-full border border-border text-xs text-muted hover:text-text">
                                    + {s}
                                </button>
                            ))}
                        </div>
                    )}
                    {error && <p className="text-xs font-semibold text-accent mt-2">{error}</p>}
                    <p className="text-[11px] text-muted mt-3">A sale counts for the last tracking link the buyer opened for this event, within 30 days.</p>
                </>
            )}
        </div>
    )
}
