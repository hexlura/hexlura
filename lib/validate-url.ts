// Organisers paste social/profile links freely (DEV-21: cut-off/dead links like
// "instagram.com/rhyt" were being saved and shown as-is). This only checks the URL
// is well-formed with a real host — it can't detect a 404, just a clearly broken paste.
export function isPlausibleUrl(value: string): boolean {
    const trimmed = value.trim()
    if (!trimmed) return true
    let withScheme = trimmed
    if (!/^https?:\/\//i.test(withScheme)) withScheme = `https://${withScheme}`
    try {
        const url = new URL(withScheme)
        return url.hostname.includes('.') && url.hostname.length > 3
    } catch {
        return false
    }
}

// DEV-21 (recheck 9 Dec): a format check alone let "instagram.com rhyt"-style pastes through
// for some platforms. Each social field now has to be a link on that platform's own site with
// a profile path, and a bare handle ("@name" or "name") is turned into the full link.
const SOCIAL_RULES: Record<string, { hosts: string[]; base: string; handle?: RegExp }> = {
    instagram: { hosts: ['instagram.com', 'instagr.am'], base: 'https://instagram.com/', handle: /^[a-z0-9._]{1,30}$/i },
    facebook: { hosts: ['facebook.com', 'fb.com', 'fb.me'], base: 'https://facebook.com/', handle: /^[a-z0-9.]{5,50}$/i },
    tiktok: { hosts: ['tiktok.com'], base: 'https://tiktok.com/@', handle: /^[a-z0-9._]{2,24}$/i },
    youtube: { hosts: ['youtube.com', 'youtu.be'], base: 'https://youtube.com/@', handle: /^[a-z0-9._-]{3,30}$/i },
    twitter: { hosts: ['x.com', 'twitter.com'], base: 'https://x.com/', handle: /^[a-z0-9_]{1,15}$/i },
    linkedin: { hosts: ['linkedin.com'], base: 'https://linkedin.com/in/' },
    spotify: { hosts: ['open.spotify.com', 'spotify.com', 'spotify.link'], base: 'https://open.spotify.com/' },
    soundcloud: { hosts: ['soundcloud.com', 'on.soundcloud.com'], base: 'https://soundcloud.com/' },
}

function hostMatches(hostname: string, allowed: string[]): boolean {
    const h = hostname.toLowerCase().replace(/^(www|m|mobile)\./, '')
    return allowed.some(a => h === a || h.endsWith(`.${a}`))
}

/**
 * Checks and normalises one social link. Returns the cleaned https link, '' for an empty
 * field, or null when the value isn't a usable link for that platform.
 */
export function normaliseSocialLink(platform: string, value: string): string | null {
    const trimmed = value.trim()
    if (!trimmed) return ''
    const rule = SOCIAL_RULES[platform]
    if (!rule) return isPlausibleUrl(trimmed) ? trimmed : null

    // Bare handle, e.g. "@hexlura_official" or "hexlura_official" (anything that isn't a link)
    const firstPart = trimmed.replace(/^https?:\/\//i, '').split(/[/?#\s]/)[0]
    const looksLikeLink = /^https?:\/\//i.test(trimmed) || trimmed.includes('/') || hostMatches(firstPart, rule.hosts)
    if (!looksLikeLink) {
        const handle = trimmed.replace(/^@/, '')
        return rule.handle && rule.handle.test(handle) ? `${rule.base}${handle}` : null
    }

    if (/\s/.test(trimmed)) return null
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    let url: URL
    try {
        url = new URL(withScheme)
    } catch {
        return null
    }
    if (!hostMatches(url.hostname, rule.hosts)) return null
    const path = url.pathname.replace(/\/+$/, '')
    if (!path || path === '/') return null
    if (rule.handle && platform !== 'facebook' && platform !== 'youtube') {
        const first = path.split('/').filter(Boolean)[0].replace(/^@/, '')
        if (!rule.handle.test(first)) return null
    }
    url.protocol = 'https:'
    return url.toString().replace(/\/$/, '')
}
