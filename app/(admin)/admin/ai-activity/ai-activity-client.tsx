'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'

export type ActivityRow = {
    id: string; when: string; tool: string; organiser: string; person: string; app: string
    before: unknown; after: unknown
}

function fmt(iso: string) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
}

function short(v: unknown): string {
    if (v === null || v === undefined) return '—'
    const s = JSON.stringify(v)
    return s.length > 400 ? `${s.slice(0, 400)}…` : s
}

export default function AiActivityClient({ rows, enabled, page, totalPages, loadError }: {
    rows: ActivityRow[]; enabled: boolean; page: number; totalPages: number; loadError: boolean
}) {
    const [on, setOn] = useState(enabled)
    const [saving, setSaving] = useState(false)
    const [err, setErr] = useState('')
    const [open, setOpen] = useState<string | null>(null)

    async function toggle() {
        const next = !on
        if (!window.confirm(next ? 'Switch the AI connector ON for all organisers?' : 'Switch the AI connector OFF? Every AI app loses access until it is switched back on.')) return
        setSaving(true)
        setErr('')
        const res = await fetch('/api/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'mcp_enabled', value: String(next) }) })
        setSaving(false)
        if (!res.ok) { setErr('Could not save. Please try again.'); return }
        setOn(next)
    }

    return (
        <div>
            <h1 className="font-heading text-3xl tracking-wide mb-1">AI ACTIVITY</h1>
            <p className="text-sm text-muted mb-6">Every change organisers made through AI apps (the Hexlura MCP connector).</p>

            <div className="bg-card rounded-2xl shadow-card p-5 mb-6 flex items-center justify-between gap-4">
                <div>
                    <p className="text-sm font-semibold">AI connector is {on ? 'ON' : 'OFF'}</p>
                    <p className="text-xs text-muted">Off blocks every AI app for every organiser straight away (test accounts excepted).</p>
                    {err && <p className="text-xs text-warm-red mt-1">{err}</p>}
                </div>
                <button type="button" onClick={toggle} disabled={saving}
                    className={`px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-60 ${on ? 'border border-border hover:bg-background' : 'bg-accent text-white'}`}>
                    {saving ? 'Saving…' : on ? 'Switch off' : 'Switch on'}
                </button>
            </div>

            <div className="bg-card rounded-2xl shadow-card overflow-x-auto">
                <table className="w-full text-sm">
                    <thead>
                        <tr className="text-left text-xs text-muted border-b border-border">
                            <th className="py-3 px-4">When</th><th className="py-3 px-4">Organiser</th><th className="py-3 px-4">Person</th>
                            <th className="py-3 px-4">AI app</th><th className="py-3 px-4">Change</th><th className="py-3 px-4" />
                        </tr>
                    </thead>
                    <tbody>
                        {loadError && <tr><td colSpan={6} className="py-6 px-4 text-muted">Could not load the log.</td></tr>}
                        {!loadError && rows.length === 0 && <tr><td colSpan={6} className="py-6 px-4 text-muted">No AI changes yet.</td></tr>}
                        {rows.map(r => (
                            <Fragment key={r.id}>
                                <tr className="border-b border-border">
                                    <td className="py-3 px-4 whitespace-nowrap">{fmt(r.when)}</td>
                                    <td className="py-3 px-4">{r.organiser}</td>
                                    <td className="py-3 px-4">{r.person}</td>
                                    <td className="py-3 px-4">{r.app}</td>
                                    <td className="py-3 px-4 font-mono text-xs">{r.tool}</td>
                                    <td className="py-3 px-4 text-right">
                                        <button type="button" className="text-xs text-accent hover:underline" onClick={() => setOpen(open === r.id ? null : r.id)}>
                                            {open === r.id ? 'Hide' : 'Before / after'}
                                        </button>
                                    </td>
                                </tr>
                                {open === r.id && (
                                    <tr className="border-b border-border bg-background">
                                        <td colSpan={6} className="py-3 px-4 text-xs font-mono break-all">
                                            <p><span className="text-muted">Before:</span> {short(r.before)}</p>
                                            <p className="mt-1"><span className="text-muted">After:</span> {short(r.after)}</p>
                                        </td>
                                    </tr>
                                )}
                            </Fragment>
                        ))}
                    </tbody>
                </table>
            </div>

            {totalPages > 1 && (
                <div className="flex gap-3 mt-4 text-sm">
                    {page > 1 && <Link href={`/admin/ai-activity?page=${page - 1}`} className="text-accent">← Newer</Link>}
                    <span className="text-muted">Page {page} of {totalPages}</span>
                    {page < totalPages && <Link href={`/admin/ai-activity?page=${page + 1}`} className="text-accent">Older →</Link>}
                </div>
            )}
        </div>
    )
}
