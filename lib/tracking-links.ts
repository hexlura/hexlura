// HX-27: shared, browser-safe helpers for organiser tracking links. No server imports here
// (components/events/TrackingLinkCapture.tsx uses it).

/** Cookie value is "<eventId>:<code>", last tracking link opened wins, 30 days. */
export const TRACKING_COOKIE = 'hex_src'

export const TRACKING_CODE_RE = /^[a-z0-9-]{2,30}$/

/** The code from the cookie, but only when it was set on this same event. */
export function trackingCodeForEvent(cookieValue: string | undefined | null, eventId: string): string | null {
    if (!cookieValue || !eventId) return null
    let raw = cookieValue
    try { raw = decodeURIComponent(cookieValue) } catch { /* keep raw */ }
    const i = raw.lastIndexOf(':')
    if (i < 0) return null
    const id = raw.slice(0, i)
    const code = raw.slice(i + 1).toLowerCase()
    return id === eventId && TRACKING_CODE_RE.test(code) ? code : null
}

/** "IG bio" -> "ig-bio": the code an organiser's label turns into */
export function codeFromLabel(label: string): string {
    return label.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
}
