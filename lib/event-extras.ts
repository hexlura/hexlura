/**
 * HX-20: FAQs and line-up on the event page. Stored as JSON on events (migration 100).
 * These helpers clean whatever is stored (or typed in the form) into a safe, bounded list,
 * so the page never trusts the raw JSON. Plain text only: rendered as text, never as HTML.
 *
 * No imports on purpose, so scripts/test-buildkit-ten.mts can run it with plain node.
 */

export interface EventFaq { q: string; a: string }
export interface LineupEntry { name: string; time: string; note: string }

export const MAX_FAQS = 20
export const MAX_LINEUP = 30
export const FAQ_Q_MAX = 200
export const FAQ_A_MAX = 1000
export const LINEUP_NAME_MAX = 80
export const LINEUP_NOTE_MAX = 120

function str(v: unknown, max: number): string {
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

// Answers keep their line breaks (a short list reads better that way); runs of blank lines shrink.
function multiline(v: unknown, max: number): string {
    if (typeof v !== 'string') return ''
    return v.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
        .replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}

/** "22:00", "10pm", "Doors 9pm"… free text, kept short */
function timeText(v: unknown): string {
    return str(v, 20)
}

export function cleanFaqs(raw: unknown): EventFaq[] {
    if (!Array.isArray(raw)) return []
    const out: EventFaq[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const q = str((item as Record<string, unknown>).q, FAQ_Q_MAX)
        const a = multiline((item as Record<string, unknown>).a, FAQ_A_MAX)
        if (!q || !a) continue
        out.push({ q, a })
        if (out.length >= MAX_FAQS) break
    }
    return out
}

export function cleanLineup(raw: unknown): LineupEntry[] {
    if (!Array.isArray(raw)) return []
    const out: LineupEntry[] = []
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue
        const name = str((item as Record<string, unknown>).name, LINEUP_NAME_MAX)
        if (!name) continue
        out.push({
            name,
            time: timeText((item as Record<string, unknown>).time),
            note: str((item as Record<string, unknown>).note, LINEUP_NOTE_MAX),
        })
        if (out.length >= MAX_LINEUP) break
    }
    return out
}
