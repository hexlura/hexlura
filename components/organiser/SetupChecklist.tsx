'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

export interface ChecklistStep { key: string; label: string; href: string; done: boolean }

// HX-46: first-time checklist on the organiser dashboard. Steps tick themselves from real
// data (worked out on the server). Hidden once every step is done; "Hide for now" hides it
// in this browser until something new is left to do.
export function SetupChecklist({ steps }: { steps: ChecklistStep[] }) {
    const doneCount = steps.filter(s => s.done).length
    const signature = steps.map(s => (s.done ? '1' : '0')).join('')
    const [hidden, setHidden] = useState(true)

    useEffect(() => {
        try { setHidden(localStorage.getItem('hex_setup_checklist_hidden') === signature) } catch { setHidden(false) }
    }, [signature])

    if (hidden) return null
    const pct = Math.round((doneCount / steps.length) * 100)

    return (
        <div className="bg-card rounded-2xl shadow-card p-6 mb-6">
            <div className="flex items-start justify-between gap-4 mb-3">
                <div>
                    <h2 className="text-sm font-semibold">Get set up</h2>
                    <p className="text-xs text-muted mt-0.5">{doneCount} of {steps.length} done</p>
                </div>
                <button
                    type="button"
                    onClick={() => { try { localStorage.setItem('hex_setup_checklist_hidden', signature) } catch { /* ignore */ } setHidden(true) }}
                    className="text-xs text-muted hover:text-text"
                >
                    Hide for now
                </button>
            </div>
            <div className="h-1.5 bg-background rounded-full overflow-hidden mb-4">
                <div className="h-full bg-gradient-to-r from-accent to-warm-orange rounded-full" style={{ width: `${pct}%` }} />
            </div>
            <ol className="space-y-2">
                {steps.map(s => (
                    <li key={s.key}>
                        <Link href={s.href} className={`flex items-center gap-3 text-sm rounded-xl px-2 py-1.5 hover:bg-background ${s.done ? 'text-muted' : ''}`}>
                            <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-[11px] ${s.done ? 'bg-warm-green text-white' : 'border border-border'}`} aria-hidden="true">
                                {s.done ? '✓' : ''}
                            </span>
                            <span className={s.done ? 'line-through' : 'font-medium'}>{s.label}</span>
                            <span className="sr-only">{s.done ? '(done)' : '(to do)'}</span>
                        </Link>
                    </li>
                ))}
            </ol>
        </div>
    )
}
