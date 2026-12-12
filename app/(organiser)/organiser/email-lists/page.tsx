'use client'

export const dynamic = 'force-dynamic'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'

interface EmailList {
    id: string
    name: string
    created_at: string
    entry_count: number
}

// Icon-chip colours cycle across the cards, as in the design
const CHIPS = [
    'bg-warm-red/10 text-warm-red',
    'bg-warm-orange/10 text-warm-orangeText',
    'bg-warm-yellow/10 text-warm-yellowText',
]

const fmtDate = (iso: string) =>
    new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

export default function EmailListsPage() {
    const [lists, setLists] = useState<EmailList[]>([])
    const [loading, setLoading] = useState(true)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [showNew, setShowNew] = useState(false)
    const [name, setName] = useState('')
    const [description, setDescription] = useState('')
    const [creating, setCreating] = useState(false)
    const [error, setError] = useState('')
    const [renamingId, setRenamingId] = useState<string | null>(null)
    const [renameValue, setRenameValue] = useState('')
    const [renameBusy, setRenameBusy] = useState(false)
    const [deletingId, setDeletingId] = useState<string | null>(null)
    const [deleteBusy, setDeleteBusy] = useState(false)

    const fetchLists = useCallback(async () => {
        setLoading(true)
        try {
            const res = await fetch('/api/organiser/email-lists')
            if (!res.ok) throw new Error(`lists ${res.status}`)
            const json = await res.json()
            setLists(json.lists || [])
            setLoadError(null)
        } catch (e) {
            console.error('[EmailLists] load failed:', e)
            setLoadError('Could not load your lists. Please refresh and try again.')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { fetchLists() }, [fetchLists])

    // Escape closes the modal
    useEffect(() => {
        if (!showNew) return
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowNew(false) }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [showNew])

    function openNew() {
        setName('')
        setDescription('')
        setError('')
        setShowNew(true)
    }

    async function handleCreate(e: React.FormEvent) {
        e.preventDefault()
        setError('')
        setCreating(true)
        const res = await fetch('/api/organiser/email-lists', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, description: description.trim() || undefined }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
            setError(json.error || 'Failed to create list.')
        } else {
            setName('')
            setDescription('')
            setShowNew(false)
            fetchLists()
        }
        setCreating(false)
    }

    function openRename(list: EmailList) {
        setRenamingId(list.id)
        setRenameValue(list.name)
    }

    async function handleRename(e: React.FormEvent) {
        e.preventDefault()
        if (!renamingId) return
        setRenameBusy(true)
        const res = await fetch(`/api/organiser/email-lists/${renamingId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: renameValue }),
        })
        if (res.ok) {
            setRenamingId(null)
            fetchLists()
        }
        setRenameBusy(false)
    }

    async function handleDelete() {
        if (!deletingId) return
        setDeleteBusy(true)
        const res = await fetch(`/api/organiser/email-lists/${deletingId}`, { method: 'DELETE' })
        if (res.ok) {
            setLists(prev => prev.filter(l => l.id !== deletingId))
        }
        setDeletingId(null)
        setDeleteBusy(false)
    }

    const modalInput = 'w-full bg-background border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25'

    return (
        <div className="max-w-7xl">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-4">
                <div>
                    <h1 className="font-heading text-4xl tracking-wide">EMAIL LISTS</h1>
                    <p className="text-muted text-sm mt-1">Build subscriber lists to promote your events</p>
                </div>
                <button
                    type="button"
                    onClick={openNew}
                    className="bg-text text-white px-5 py-3 rounded-xl text-sm font-semibold shadow-soft hover:shadow-hover hover:-translate-y-0.5 transition-all flex items-center gap-2"
                >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>
                    New List
                </button>
            </div>

            {loading ? (
                <p className="text-muted text-sm text-center py-16">Loading lists…</p>
            ) : loadError ? (
                <p className="text-warm-red text-sm text-center py-16">{loadError}</p>
            ) : lists.length === 0 ? (
                <div className="bg-card rounded-2xl shadow-card p-16 text-center">
                    <p className="text-muted text-sm">No lists yet. Create your first one with New List.</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                    {lists.map((list, i) => (
                        <div
                            key={list.id}
                            className="relative block bg-card rounded-2xl shadow-card p-6 hover:shadow-hover transition-shadow"
                        >
                            <div className="absolute top-4 right-4 flex gap-1">
                                <button
                                    type="button"
                                    onClick={(e) => { e.preventDefault(); openRename(list) }}
                                    title="Rename list"
                                    className="h-7 px-2 rounded-lg flex items-center gap-1 text-xs font-medium text-muted bg-background hover:text-text transition-colors"
                                >
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                                    Rename
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => { e.preventDefault(); setDeletingId(list.id) }}
                                    title="Delete list"
                                    className="h-7 px-2 rounded-lg flex items-center gap-1 text-xs font-medium text-muted bg-background hover:text-accent transition-colors"
                                >
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18" /><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6" /></svg>
                                    Delete
                                </button>
                            </div>
                            <Link href={`/organiser/email-lists/${list.id}`} className="block">
                                <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-4 ${CHIPS[i % CHIPS.length]}`}>
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
                                </div>
                                <p className="font-medium truncate pr-36">{list.name}</p>
                                <p className="text-xs text-muted mt-1">{list.entry_count.toLocaleString()} subscriber{list.entry_count === 1 ? '' : 's'}</p>
                                <p className="text-xs text-muted mt-3">Created {fmtDate(list.created_at)}</p>
                            </Link>
                        </div>
                    ))}
                </div>
            )}

            {/* New List modal */}
            {showNew && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => setShowNew(false)} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <form onSubmit={handleCreate} className="relative bg-card rounded-2xl shadow-hover w-full max-w-lg max-h-[90vh] overflow-y-auto">
                        <div className="flex items-center justify-between px-6 py-5 border-b border-border">
                            <div>
                                <h2 className="font-heading text-2xl tracking-wide">NEW LIST</h2>
                                <p className="text-muted text-xs mt-0.5">Create a subscriber list to promote future events</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowNew(false)}
                                aria-label="Close"
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:bg-background hover:text-text transition-colors shrink-0"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <div className="p-6 flex flex-col gap-4">
                            <div>
                                <label className="text-xs text-muted block mb-1.5">List name</label>
                                <input
                                    type="text"
                                    value={name}
                                    onChange={e => setName(e.target.value)}
                                    placeholder="e.g. VIP Subscribers"
                                    maxLength={100}
                                    required
                                    autoFocus
                                    className={modalInput}
                                />
                            </div>
                            <div>
                                <label className="text-xs text-muted block mb-1.5">Description (optional)</label>
                                <textarea
                                    rows={3}
                                    value={description}
                                    onChange={e => setDescription(e.target.value)}
                                    placeholder="What is this list for?"
                                    maxLength={300}
                                    className={modalInput}
                                />
                            </div>
                            {error && <p className="text-warm-red text-xs">{error}</p>}
                        </div>
                        <div className="flex items-center justify-end gap-3 px-6 py-5 border-t border-border">
                            <button
                                type="button"
                                onClick={() => setShowNew(false)}
                                className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={creating}
                                className="bg-accent text-white px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60"
                            >
                                {creating ? 'Creating…' : 'Create List'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Rename modal */}
            {renamingId && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => setRenamingId(null)} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <form onSubmit={handleRename} className="relative bg-card rounded-2xl shadow-hover w-full max-w-sm p-6">
                        <h2 className="font-heading text-xl tracking-wide mb-4">RENAME LIST</h2>
                        <input
                            type="text"
                            value={renameValue}
                            onChange={e => setRenameValue(e.target.value)}
                            maxLength={100}
                            required
                            autoFocus
                            className={modalInput}
                        />
                        <div className="flex items-center justify-end gap-3 mt-5">
                            <button
                                type="button"
                                onClick={() => setRenamingId(null)}
                                className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={renameBusy}
                                className="bg-accent text-white px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60"
                            >
                                {renameBusy ? 'Saving…' : 'Save'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Delete confirm */}
            {deletingId && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => setDeletingId(null)} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <div className="relative bg-card rounded-2xl shadow-hover w-full max-w-sm p-6">
                        <h2 className="font-heading text-xl tracking-wide mb-2">DELETE LIST?</h2>
                        <p className="text-muted text-sm mb-5">This permanently deletes the list and all its subscribers. This can&apos;t be undone.</p>
                        <div className="flex items-center justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setDeletingId(null)}
                                className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleDelete}
                                disabled={deleteBusy}
                                className="bg-accent text-white px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60"
                            >
                                {deleteBusy ? 'Deleting…' : 'Delete'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
