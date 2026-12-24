'use client'

import { useEffect, useState } from 'react'

// Cookie consent, shared by the banner, Google Analytics and the Meta Pixel (HX-54).
// The banner stores 'accepted' or 'declined' in localStorage and fires this event on Accept.
export const CONSENT_STORAGE_KEY = 'hexlura_cookie_consent'
export const CONSENT_ACCEPTED_EVENT = 'hexlura-consent-accepted'

/** Cookie the server reads (checkout) to know the visitor accepted. Mirrors localStorage. */
export const CONSENT_COOKIE = 'hexlura_consent'

/** Keeps the server-readable cookie in step with the banner choice. */
export function writeConsentCookie(value: 'accepted' | 'declined') {
    try {
        document.cookie = `${CONSENT_COOKIE}=${value}; max-age=${60 * 60 * 24 * 365}; path=/; SameSite=Lax; Secure`
    } catch { /* cookies blocked */ }
}

export function hasAnalyticsConsent(): boolean {
    if (typeof window === 'undefined') return false
    try {
        return window.localStorage.getItem(CONSENT_STORAGE_KEY) === 'accepted'
    } catch {
        return false
    }
}

/** True once the visitor has pressed Accept on the cookie banner (now or on an earlier visit). */
export function useAnalyticsConsent(): boolean {
    const [consented, setConsented] = useState(false)
    useEffect(() => {
        if (hasAnalyticsConsent()) {
            setConsented(true)
            // Visitors who accepted before the cookie existed get it now, so checkout can see it.
            if (!document.cookie.split('; ').some(c => c === `${CONSENT_COOKIE}=accepted`)) writeConsentCookie('accepted')
        }
        const onConsent = () => setConsented(true)
        window.addEventListener(CONSENT_ACCEPTED_EVENT, onConsent)
        return () => window.removeEventListener(CONSENT_ACCEPTED_EVENT, onConsent)
    }, [])
    return consented
}

declare global {
    interface Window {
        fbq?: (...args: unknown[]) => void
        _fbq?: unknown
        __hxFbqQueue?: unknown[][]
    }
}

/**
 * Sends a Meta Pixel call only when the visitor has accepted cookies. If they have, but the Pixel
 * script hasn't started yet (it loads after the page), the call waits in a small queue that
 * MetaPixelInit replays once the Pixel is set up. Without consent nothing is sent or stored.
 */
export function fbqIfConsented(...args: unknown[]) {
    if (typeof window === 'undefined' || !hasAnalyticsConsent()) return
    if (window.fbq) {
        window.fbq(...args)
        return
    }
    window.__hxFbqQueue = window.__hxFbqQueue || []
    if (window.__hxFbqQueue.length < 50) window.__hxFbqQueue.push(args)
}
