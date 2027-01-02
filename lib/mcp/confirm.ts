import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { createServiceClient } from '@/lib/supabase/service'

// Two-step writes without a new table.
//
// Step 1: a write tool called WITHOUT confirm_code changes nothing. It returns a preview (before/after)
// and a confirm code. Step 2: the AI calls the same tool with the same inputs plus that code, after the
// person has said yes in the chat.
//
// The code is a signed token (HMAC) that binds: the person, the organiser account, the tool, a hash of
// the exact inputs, a hash of the row as it was at preview time, a random nonce and a 10-minute expiry.
// So a code can't be reused for other inputs, another account, or after the row changed underneath.
// Single use: the nonce is claimed atomically (hit_rate_limit, migration 084) before the change is
// applied, and a nonce already logged in audit_logs is refused.

const TTL_MS = 10 * 60_000

function secret(): Buffer {
    const explicit = process.env.MCP_CONFIRM_SECRET
    if (explicit && explicit.length >= 32) return Buffer.from(explicit)
    const base = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!base) throw new Error('MCP confirm secret is not configured')
    return createHmac('sha256', base).update('hexlura-mcp-confirm-v1').digest()
}

function stableStringify(value: unknown): string {
    if (value === undefined) return 'null'
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).filter(k => obj[k] !== undefined).sort()
        .map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

export function hashOf(value: unknown): string {
    return createHmac('sha256', 'hexlura-mcp-hash').update(stableStringify(value)).digest('base64url').slice(0, 22)
}

interface ConfirmPayload { v: 1; u: string; o: string; t: string; a: string; s: string; n: string; e: number }

function sign(body: string): string {
    return createHmac('sha256', secret()).update(body).digest('base64url')
}

export function issueConfirmCode(p: { userId: string; organiserId: string; tool: string; args: unknown; snapshot: unknown }): { code: string; expiresAt: string } {
    const payload: ConfirmPayload = {
        v: 1, u: p.userId, o: p.organiserId, t: p.tool,
        a: hashOf(p.args), s: hashOf(p.snapshot),
        n: randomBytes(9).toString('base64url'),
        e: Date.now() + TTL_MS,
    }
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
    return { code: `${body}.${sign(body)}`, expiresAt: new Date(payload.e).toISOString() }
}

export type ConfirmCheck = { ok: true; nonce: string } | { ok: false; reason: string }

export async function checkConfirmCode(code: string, p: { userId: string; organiserId: string; tool: string; args: unknown; snapshot: unknown }): Promise<ConfirmCheck> {
    if (typeof code !== 'string' || code.length > 600) return { ok: false, reason: 'The confirm code is not valid.' }
    const [body, mac] = code.split('.')
    if (!body || !mac) return { ok: false, reason: 'The confirm code is not valid.' }
    const expected = Buffer.from(sign(body))
    const given = Buffer.from(mac)
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
        return { ok: false, reason: 'The confirm code is not valid.' }
    }
    let payload: ConfirmPayload
    try {
        payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    } catch {
        return { ok: false, reason: 'The confirm code is not valid.' }
    }
    if (payload.v !== 1 || payload.u !== p.userId || payload.o !== p.organiserId || payload.t !== p.tool) {
        return { ok: false, reason: 'This confirm code belongs to a different change.' }
    }
    if (Date.now() > payload.e) return { ok: false, reason: 'The confirm code has expired (10 minutes). Ask for a new preview.' }
    if (payload.a !== hashOf(p.args)) {
        return { ok: false, reason: 'The inputs are different from the preview. Ask for a new preview with these inputs.' }
    }
    if (payload.s !== hashOf(p.snapshot)) {
        return { ok: false, reason: 'This changed on Hexlura since the preview. Ask for a new preview.' }
    }

    const service = createServiceClient()
    const { data, error } = await service
        .from('audit_logs').select('id').like('action', 'mcp.%')
        .eq('metadata->>confirm_nonce', payload.n).limit(1)
    if (error) throw error
    if (data && data.length > 0) return { ok: false, reason: 'This confirm code was already used.' }

    // The log entry is only written after the change, so claim the code first: this counter is atomic
    // in the database, and of two calls arriving together only one gets it. A failed change therefore
    // uses up the code too; the person asks for a new preview.
    const { data: claimed, error: claimError } = await service.rpc('hit_rate_limit', {
        p_key: `mcp-confirm:${payload.n}`, p_window_seconds: 86_400, p_max: 1,
    })
    if (claimError) throw claimError
    if (claimed !== true) return { ok: false, reason: 'This confirm code was already used.' }

    return { ok: true, nonce: payload.n }
}
