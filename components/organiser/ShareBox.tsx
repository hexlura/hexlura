'use client'

import { useEffect, useState } from 'react'

interface ShareBoxProps {
    title: string
    url: string
    dateText: string
    venueText: string
    /** Opened straight after publishing (?published=1) */
    justPublished?: boolean
}

// HX-26: share box for a published event. A ready caption the organiser can edit, then
// copy link, WhatsApp, Facebook, X, or the phone's own share sheet (Instagram, etc.).
// Opening a share link only opens that app; nothing is posted for the organiser.
export function ShareBox({ title, url, dateText, venueText, justPublished = false }: ShareBoxProps) {
    const [open, setOpen] = useState(justPublished)
    const [caption, setCaption] = useState(
        `${title}\n${dateText}${venueText ? ` · ${venueText}` : ''}\nTickets: ${url}`
    )
    const [copied, setCopied] = useState<'' | 'link' | 'caption'>('')
    const [canNativeShare, setCanNativeShare] = useState(false)

    useEffect(() => { setCanNativeShare(typeof navigator !== 'undefined' && !!navigator.share) }, [])

    // Drop ?published=1 from the address bar, so a refresh or a copied URL doesn't reopen it
    useEffect(() => {
        if (!justPublished) return
        const u = new URL(window.location.href)
        u.searchParams.delete('published')
        window.history.replaceState(null, '', u.toString())
    }, [justPublished])

    async function copy(text: string, what: 'link' | 'caption') {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(what)
            setTimeout(() => setCopied(''), 2000)
        } catch { /* clipboard blocked */ }
    }

    const enc = encodeURIComponent
    const btn = 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold border border-border bg-background hover:bg-card transition-colors'

    if (!open) {
        return (
            <div className="bg-card rounded-2xl shadow-card p-5 mb-6 flex items-center justify-between gap-4 flex-wrap">
                <div>
                    <p className="text-sm font-semibold">Share your event</p>
                    <p className="text-xs text-muted">Ready caption, WhatsApp, Facebook, X and more.</p>
                </div>
                <button type="button" onClick={() => setOpen(true)} className={btn}>Open share box</button>
            </div>
        )
    }

    return (
        <div id="share-box" className="bg-card rounded-2xl shadow-card p-6 mb-6 border-2 border-accent/30">
            <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                    <h2 className="text-sm font-semibold">{justPublished ? 'Your event is live. Share it now' : 'Share your event'}</h2>
                    <p className="text-xs text-muted mt-0.5">Edit the caption if you like, then pick where to share it.</p>
                </div>
                <button type="button" onClick={() => setOpen(false)} className="text-muted hover:text-text text-sm" aria-label="Close share box">✕</button>
            </div>

            <label htmlFor="share-caption" className="sr-only">Caption</label>
            <textarea
                id="share-caption"
                value={caption}
                onChange={e => setCaption(e.target.value.slice(0, 600))}
                rows={4}
                className="w-full px-3.5 py-2.5 rounded-lg bg-background border border-border text-sm mb-4"
            />

            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => copy(url, 'link')} className={btn}>{copied === 'link' ? 'Link copied!' : 'Copy link'}</button>
                <button type="button" onClick={() => copy(caption, 'caption')} className={btn}>{copied === 'caption' ? 'Caption copied!' : 'Copy caption'}</button>
                <a className={btn} target="_blank" rel="noopener noreferrer" href={`https://wa.me/?text=${enc(caption)}`}>WhatsApp</a>
                <a className={btn} target="_blank" rel="noopener noreferrer" href={`https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`}>Facebook</a>
                <a className={btn} target="_blank" rel="noopener noreferrer" href={`https://twitter.com/intent/tweet?text=${enc(caption)}`}>X</a>
                {canNativeShare && (
                    <button
                        type="button"
                        className={btn}
                        onClick={() => { navigator.share({ title, text: caption, url }).catch(() => { /* cancelled */ }) }}
                    >
                        More (Instagram…)
                    </button>
                )}
            </div>
            <p className="text-[11px] text-muted mt-3">For Instagram, copy the caption and add the link to your bio or story. A tracking link below shows which post sold tickets.</p>
        </div>
    )
}
