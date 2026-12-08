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
