import { lookup } from 'dns/promises'
import { isIP } from 'net'
import { McpAccessError } from './context'

// Downloads a poster image from a link the person gave, safely:
// https only, no redirects, public internet addresses only (no localhost, private or cloud metadata
// ranges), 10 s timeout, max 5 MB, and the bytes must really be JPEG, PNG or WebP.

const MAX_BYTES = 5 * 1024 * 1024

function isPrivateV4(ip: string): boolean {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}
function isPrivateV6(ip: string): boolean {
    const x = ip.toLowerCase()
    if (x === '::' || x === '::1') return true
    if (x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb') || x.startsWith('ff')) return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x)
    return mapped ? isPrivateV4(mapped[1]) : false
}
function isPrivate(ip: string): boolean {
    return isIP(ip) === 4 ? isPrivateV4(ip) : isPrivateV6(ip)
}

function sniff(b: Uint8Array): { mime: string; ext: string } | null {
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: 'image/png', ext: 'png' }
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { mime: 'image/webp', ext: 'webp' }
    return null
}

export async function fetchPosterImage(url: URL): Promise<{ bytes: Uint8Array; mime: string; ext: string }> {
    if (url.protocol !== 'https:') throw new McpAccessError('The image link must start with https://')
    if (url.username || url.password) throw new McpAccessError('That image link is not allowed.')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => [])
    if (addrs.length === 0) throw new McpAccessError('Could not reach that image link.')
    if (addrs.some(a => isPrivate(a.address))) throw new McpAccessError('That image link is not allowed.')

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10_000)
    try {
        const res = await fetch(url, { redirect: 'manual', signal: ctrl.signal, cache: 'no-store', headers: { accept: 'image/jpeg,image/png,image/webp' } })
        if (res.status >= 300 && res.status < 400) throw new McpAccessError('That image link redirects somewhere else. Use the direct image link.')
        if (!res.ok || !res.body) throw new McpAccessError(`Could not download the image (status ${res.status}).`)
        const declared = Number(res.headers.get('content-length') || 0)
        if (declared > MAX_BYTES) throw new McpAccessError('The image is bigger than 5 MB.')
        const reader = res.body.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.length
            if (size > MAX_BYTES) { ctrl.abort(); throw new McpAccessError('The image is bigger than 5 MB.') }
            chunks.push(value)
        }
        const bytes = new Uint8Array(size)
        let off = 0
        for (const c of chunks) { bytes.set(c, off); off += c.length }
        const kind = sniff(bytes)
        if (!kind) throw new McpAccessError('That link is not a JPEG, PNG or WebP image.')
        return { bytes, ...kind }
    } catch (e) {
        if (e instanceof McpAccessError) throw e
        if ((e as Error)?.name === 'AbortError') throw new McpAccessError('The image took too long to download.')
        throw new McpAccessError('Could not download the image from that link.')
    } finally {
        clearTimeout(timer)
    }
}
