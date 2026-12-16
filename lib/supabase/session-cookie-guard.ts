// Guards against a broken Supabase session cookie.
//
// Supabase stores the session as JSON in the `sb-<ref>-auth-token` cookie (optionally split into
// `.0`, `.1` … chunks and prefixed `base64-`). If a browser ends up holding a value that does not
// decode to a JSON object (for example a session that was JSON-encoded twice, so it parses to a
// string), supabase-js's _recoverAndRefresh() does `session.user = …` on that string, throws
// "Cannot create property 'user' on string '<whole session>'" and console.error()s it — which put
// the visitor's access and refresh tokens into our Vercel logs in plain text.
//
// We find such cookies before Supabase reads them, hide them from the Supabase client (so it just
// sees "signed out") and expire them on the response, so the browser drops the bad value.

const AUTH_COOKIE = /^(sb-[A-Za-z0-9]+-auth-token)(?:\.(\d+))?$/
const BASE64_PREFIX = 'base64-'

function decodeBase64Url(value: string): string | null {
    try {
        let b64 = value.replace(/-/g, '+').replace(/_/g, '/')
        while (b64.length % 4) b64 += '='
        const binary = atob(b64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        return new TextDecoder().decode(bytes)
    } catch {
        return null
    }
}

function isSessionObject(raw: string): boolean {
    let text: string | null = raw
    if (text.startsWith(BASE64_PREFIX)) text = decodeBase64Url(text.slice(BASE64_PREFIX.length))
    if (text === null) return false
    try {
        const parsed = JSON.parse(text)
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    } catch {
        return false
    }
}

/** Names of auth-token cookies (base and chunks) whose combined value is not a session object. */
export function brokenSessionCookieNames(cookies: { name: string; value: string }[]): Set<string> {
    const groups = new Map<string, { base?: string; chunks: { idx: number; name: string; value: string }[]; names: string[] }>()
    for (const c of cookies) {
        const m = AUTH_COOKIE.exec(c.name)
        if (!m) continue
        const key = m[1]
        const g = groups.get(key) ?? { chunks: [], names: [] }
        g.names.push(c.name)
        if (m[2] === undefined) g.base = c.value
        else g.chunks.push({ idx: Number(m[2]), name: c.name, value: c.value })
        groups.set(key, g)
    }

    const broken = new Set<string>()
    groups.forEach((g) => {
        // Same order as @supabase/ssr combineChunks: the unchunked cookie wins, else .0, .1, … until a gap.
        let combined = g.base
        if (combined === undefined) {
            const byIdx = new Map(g.chunks.map((c) => [c.idx, c.value]))
            const parts: string[] = []
            for (let i = 0; byIdx.has(i); i++) parts.push(byIdx.get(i)!)
            combined = parts.length ? parts.join('') : undefined
        }
        if (combined && !isSessionObject(combined)) g.names.forEach((n) => broken.add(n))
    })
    return broken
}
