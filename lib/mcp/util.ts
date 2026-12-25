import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { McpAccessError } from './context'

/**
 * Accepts either a UK wall-clock time "YYYY-MM-DDTHH:mm" (read as Europe/London, like the event
 * form) or a full ISO time with Z or an offset. Returns a UTC ISO string, or null if not a date.
 */
export function parseEventTime(input: string): string | null {
    const s = input.trim()
    const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(s)
    if (local) {
        const [, y, mo, d, h, mi] = local.map(Number)
        if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
        const noonUtc = new Date(Date.UTC(y, mo - 1, d, 12, 0))
        const noonLondon = parseInt(new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/London', hour: 'numeric', hourCycle: 'h23',
        }).format(noonUtc))
        const offset = noonLondon - 12
        const out = new Date(Date.UTC(y, mo - 1, d, h - offset, mi))
        return isNaN(out.getTime()) ? null : out.toISOString()
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return null
    const d = new Date(s)
    return isNaN(d.getTime()) ? null : d.toISOString()
}

/** UK display time, e.g. "Sat 7 Mar 2027, 19:30 (UK time)". */
export function ukTime(iso: string | null | undefined): string | null {
    if (!iso) return null
    const d = new Date(iso)
    if (isNaN(d.getTime())) return null
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(d) + ' (UK time)'
}

export function pounds(pence: number | null | undefined): string {
    return `£${((pence ?? 0) / 100).toFixed(2)}`
}

export function toSlug(title: string): string {
    return title.toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80)
}

export function siteUrl(path = ''): string {
    const base = (process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://www.hexlura.com').replace(/\/$/, '')
    return `${base}${path}`
}

export function ok(data: unknown): CallToolResult {
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

export function fail(message: string): CallToolResult {
    return { content: [{ type: 'text', text: message }], isError: true }
}

/** Turns thrown errors into a tool error the AI can read, without leaking internals. */
export function toToolError(e: unknown, tool: string): CallToolResult {
    if (e instanceof McpAccessError) return fail(e.message)
    console.error(`[mcp] ${tool} failed:`, e)
    return fail('Something went wrong on Hexlura. Please try again in a moment.')
}

/** Plain text only: strips control characters and trims to a length. */
export function cleanText(s: string, max: number): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}
