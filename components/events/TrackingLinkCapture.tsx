'use client'

import { useEffect } from 'react'
import { TRACKING_COOKIE, TRACKING_CODE_RE } from '@/lib/tracking-links'

// HX-27: an organiser's tracking link is the event link plus ?src=CODE ("IG bio", "Poster"…).
// On arrival: remember the code for this event (last link wins, 30 days) so checkout can count
// the sale against it, and count one visit. Bots are filtered server-side. Renders nothing.
const MAX_AGE = 60 * 60 * 24 * 30

export default function TrackingLinkCapture({ eventId }: { eventId: string }) {
    useEffect(() => {
        const code = new URLSearchParams(window.location.search).get('src')
        if (!code || !TRACKING_CODE_RE.test(code.toLowerCase())) return
        const value = `${eventId}:${code.toLowerCase()}`
        document.cookie = `${TRACKING_COOKIE}=${encodeURIComponent(value)}; max-age=${MAX_AGE}; path=/; SameSite=Lax`
        // One visit per browser session per link, so a refresh doesn't count twice
        const seenKey = `hex_src_seen:${value}`
        try { if (sessionStorage.getItem(seenKey)) return; sessionStorage.setItem(seenKey, '1') } catch { /* private mode */ }
        void fetch('/api/track/visit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_id: eventId, code: code.toLowerCase() }),
            keepalive: true,
        }).catch(() => { /* best effort */ })
    }, [eventId])
    return null
}
