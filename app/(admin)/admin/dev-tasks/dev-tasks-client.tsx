'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

export type DevTask = {
    id: string
    title: string
    description: string
    type: 'bug' | 'feature' | 'change' | 'question'
    priority: 'low' | 'medium' | 'high' | 'urgent'
    status: 'open' | 'in_progress' | 'done' | 'wont_fix'
    created_at: string
    updated_at: string
    profiles: { full_name: string | null } | null
}

const STATUS_COLUMNS: { key: DevTask['status']; label: string; dot: string }[] = [
    { key: 'open', label: 'Open', dot: 'bg-accent' },
    { key: 'in_progress', label: 'In Progress', dot: 'bg-warm-amber' },
    { key: 'done', label: 'Done', dot: 'bg-warm-green' },
    { key: 'wont_fix', label: "Won't Fix", dot: 'bg-muted' },
]

const TYPE_STYLE: Record<DevTask['type'], string> = {
    bug: 'text-accent bg-warm-red/10',
    feature: 'text-success bg-warm-green/10',
    change: 'text-warm-amberText bg-warm-amber/15',
    question: 'text-muted bg-background border border-border',
}

const PRIORITY_STYLE: Record<DevTask['priority'], string> = {
    urgent: 'text-accent bg-warm-red/10',
    high: 'text-warm-amberText bg-warm-amber/15',
    medium: 'text-muted bg-background border border-border',
    low: 'text-muted bg-background border border-border',
}

function timeAgo(iso: string) {
    const ms = Date.now() - new Date(iso).getTime()
    const mins = Math.floor(ms / 60000)
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.floor(hours / 24)}d ago`
}

export function DevTasksClient({ initialTasks }: { initialTasks: DevTask[] }) {
    const router = useRouter()
    const [tasks, setTasks] = useState(initialTasks)
    const [newOpen, setNewOpen] = useState(false)
    const [detail, setDetail] = useState<DevTask | null>(null)
    const [saving, setSaving] = useState(false)
    const [creating, setCreating] = useState(false)
    const [newForm, setNewForm] = useState({ title: '', description: '', type: 'bug' as DevTask['type'], priority: 'medium' as DevTask['priority'] })

    async function handleCreate() {
        if (!newForm.title.trim()) return
        setCreating(true)
        const res = await fetch('/api/admin/dev-tasks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(newForm),
        })
        setCreating(false)
        if (res.ok) {
            setNewOpen(false)
            setNewForm({ title: '', description: '', type: 'bug', priority: 'medium' })
            router.refresh()
        }
    }

    async function handleSave(updated: DevTask) {
        setSaving(true)
        const res = await fetch(`/api/admin/dev-tasks/${updated.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: updated.title,
                description: updated.description,
                type: updated.type,
                priority: updated.priority,
                status: updated.status,
            }),
        })
        setSaving(false)
        if (res.ok) {
            setTasks(prev => prev.map(t => (t.id === updated.id ? updated : t)))
            setDetail(null)
            router.refresh()
        }
    }

    return (
        <div className="max-w-[1500px]">
            <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
                <div>
                    <h1 className="font-heading text-4xl text-text tracking-wide">DEV TASKS</h1>
                    <p className="text-muted text-sm mt-1">Bugs, changes and feature requests — tracked here instead of Notion</p>
                </div>
                <button
                    onClick={() => setNewOpen(true)}
                    className="bg-accent text-white text-sm font-semibold px-5 py-2.5 rounded-xl shadow-soft hover:brightness-105 transition"
                >
                    + New
                </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
                {STATUS_COLUMNS.map(col => {
                    const colTasks = tasks.filter(t => t.status === col.key)
                    return (
                        <div key={col.key}>
                            <div className="flex items-center gap-2 mb-3 px-1">
                                <span className={`w-2.5 h-2.5 rounded-full ${col.dot}`} />
                                <p className="text-xs font-bold uppercase tracking-wider text-muted">{col.label}</p>
                                <span className="text-xs font-bold text-muted ml-auto bg-card border border-border rounded-full w-5 h-5 flex items-center justify-center">{colTasks.length}</span>
                            </div>
                            <div className="space-y-3">
                                {colTasks.map(t => (
                                    <div
                                        key={t.id}
                                        onClick={() => setDetail(t)}
                                        className={`cursor-pointer bg-card border border-border rounded-2xl shadow-soft p-4 hover:shadow-hover transition-shadow ${t.status === 'done' || t.status === 'wont_fix' ? 'opacity-75' : ''}`}
                                    >
                                        <div className="flex items-center gap-1.5 mb-2">
                                            <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${TYPE_STYLE[t.type]}`}>{t.type}</span>
                                            <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>
                                        </div>
                                        <p className={`text-sm font-semibold leading-snug text-text ${t.status === 'done' ? 'line-through decoration-muted/50' : ''}`}>{t.title}</p>
                                        <p className="text-xs text-muted mt-2">{t.profiles?.full_name ?? 'Unknown'} · {timeAgo(t.created_at)}</p>
                                    </div>
                                ))}
                                {colTasks.length === 0 && (
                                    <p className="text-xs text-muted px-1">Nothing here</p>
                                )}
                            </div>
                        </div>
                    )
                })}
            </div>

            {newOpen && (
                <div className="fixed inset-0 z-50 bg-text/45 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={() => setNewOpen(false)}>
                    <div className="bg-card rounded-2xl shadow-hover w-full max-w-lg p-6" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="font-heading text-2xl text-text tracking-wide">NEW TASK</h2>
                            <button onClick={() => setNewOpen(false)} className="text-muted hover:text-text">✕</button>
                        </div>
                        <div className="space-y-3.5">
                            <div>
                                <label className="text-[11px] uppercase tracking-wider text-muted">Title</label>
                                <input
                                    value={newForm.title}
                                    onChange={e => setNewForm(f => ({ ...f, title: e.target.value }))}
                                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm mt-1 text-text"
                                    placeholder="Short summary"
                                />
                            </div>
                            <div>
                                <label className="text-[11px] uppercase tracking-wider text-muted">Description</label>
                                <textarea
                                    rows={4}
                                    value={newForm.description}
                                    onChange={e => setNewForm(f => ({ ...f, description: e.target.value }))}
                                    className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm mt-1 text-text"
                                    placeholder="What's wrong, or what should change"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-[11px] uppercase tracking-wider text-muted">Type</label>
                                    <select
                                        value={newForm.type}
                                        onChange={e => setNewForm(f => ({ ...f, type: e.target.value as DevTask['type'] }))}
                                        className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm mt-1 text-text"
                                    >
                                        <option value="bug">Bug</option>
                                        <option value="feature">Feature</option>
                                        <option value="change">Change</option>
                                        <option value="question">Question</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="text-[11px] uppercase tracking-wider text-muted">Priority</label>
                                    <select
                                        value={newForm.priority}
                                        onChange={e => setNewForm(f => ({ ...f, priority: e.target.value as DevTask['priority'] }))}
                                        className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm mt-1 text-text"
                                    >
                                        <option value="low">Low</option>
                                        <option value="medium">Medium</option>
                                        <option value="high">High</option>
                                        <option value="urgent">Urgent</option>
                                    </select>
                                </div>
                            </div>
                        </div>
                        <div className="flex gap-3 mt-6">
                            <button onClick={() => setNewOpen(false)} className="flex-1 border border-border rounded-xl py-2.5 text-sm font-semibold hover:bg-background transition">Cancel</button>
                            <button
                                onClick={handleCreate}
                                disabled={creating || !newForm.title.trim()}
                                className="flex-1 bg-accent text-white rounded-xl py-2.5 text-sm font-semibold shadow-soft hover:brightness-105 transition disabled:opacity-60"
                            >
                                {creating ? 'Creating…' : 'Create task'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {detail && (
                <div className="fixed inset-0 z-50 bg-text/45 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={() => setDetail(null)}>
                    <div className="bg-card rounded-2xl shadow-hover w-full max-w-xl p-6" onClick={e => e.stopPropagation()}>
                        <div className="flex items-start justify-between mb-4 gap-4">
                            <div className="flex items-center gap-1.5">
                                <select
                                    value={detail.type}
                                    onChange={e => setDetail({ ...detail, type: e.target.value as DevTask['type'] })}
                                    className={`text-[11px] font-bold uppercase tracking-wider px-2 py-1 rounded-full border-0 ${TYPE_STYLE[detail.type]}`}
                                >
                                    <option value="bug">Bug</option>
                                    <option value="feature">Feature</option>
                                    <option value="change">Change</option>
                                    <option value="question">Question</option>
                                </select>
                                <select
                                    value={detail.priority}
                                    onChange={e => setDetail({ ...detail, priority: e.target.value as DevTask['priority'] })}
                                    className={`text-[11px] font-bold uppercase tracking-wider px-2 py-1 rounded-full border-0 ${PRIORITY_STYLE[detail.priority]}`}
                                >
                                    <option value="low">Low</option>
                                    <option value="medium">Medium</option>
                                    <option value="high">High</option>
                                    <option value="urgent">Urgent</option>
                                </select>
                            </div>
                            <button onClick={() => setDetail(null)} className="text-muted hover:text-text">✕</button>
                        </div>

                        <input
                            value={detail.title}
                            onChange={e => setDetail({ ...detail, title: e.target.value })}
                            className="w-full font-heading text-2xl text-text tracking-wide mb-2 leading-tight bg-transparent border-0 outline-none focus:ring-2 focus:ring-warm-red/25 rounded px-1 -mx-1"
                        />
                        <textarea
                            rows={4}
                            value={detail.description}
                            onChange={e => setDetail({ ...detail, description: e.target.value })}
                            className="w-full text-sm text-muted leading-relaxed mb-5 bg-background border border-border rounded-xl px-3.5 py-2.5"
                        />

                        <div className="border-t border-border pt-4">
                            <label className="text-[11px] uppercase tracking-wider text-muted">Status</label>
                            <select
                                value={detail.status}
                                onChange={e => setDetail({ ...detail, status: e.target.value as DevTask['status'] })}
                                className="w-full bg-background border border-border rounded-xl px-3.5 py-2.5 text-sm mt-1 font-semibold text-text"
                            >
                                <option value="open">Open</option>
                                <option value="in_progress">In Progress</option>
                                <option value="done">Done</option>
                                <option value="wont_fix">Won&apos;t Fix</option>
                            </select>
                        </div>

                        <p className="text-xs text-muted mt-4">Filed by {detail.profiles?.full_name ?? 'Unknown'} · {timeAgo(detail.created_at)}</p>

                        <div className="flex gap-3 mt-6">
                            <button onClick={() => setDetail(null)} className="flex-1 border border-border rounded-xl py-2.5 text-sm font-semibold hover:bg-background transition">Close</button>
                            <button
                                onClick={() => handleSave(detail)}
                                disabled={saving}
                                className="flex-1 bg-accent text-white rounded-xl py-2.5 text-sm font-semibold shadow-soft hover:brightness-105 transition disabled:opacity-60"
                            >
                                {saving ? 'Saving…' : 'Save changes'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
