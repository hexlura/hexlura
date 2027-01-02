// Only Claude and ChatGPT may use the connector. An app's name is self-declared (dynamic client
// registration), so we check where sign-in sends the person back to instead: the code that becomes
// the token only ever goes to that address.
const ALLOWED_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com'])

export const APP_NOT_ALLOWED = 'Hexlura only connects with Claude and ChatGPT.'

export function isAllowedRedirect(uri: string | null | undefined): boolean {
    if (!uri) return false
    try {
        const u = new URL(uri)
        return u.protocol === 'https:' && ALLOWED_HOSTS.has(u.hostname)
    } catch {
        return false
    }
}
