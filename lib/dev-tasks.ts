export type DevTaskAttachment = { url: string; type: 'image' | 'video'; name: string }

// Validates attachments coming from the client before they touch the DB —
// these are URLs our own upload route just handed back, but never trust
// request-body shape without checking it.
export function isValidAttachments(value: unknown): value is DevTaskAttachment[] {
    if (!Array.isArray(value)) return false
    return value.every(a =>
        a && typeof a === 'object' &&
        typeof (a as DevTaskAttachment).url === 'string' &&
        ((a as DevTaskAttachment).type === 'image' || (a as DevTaskAttachment).type === 'video') &&
        typeof (a as DevTaskAttachment).name === 'string'
    )
}
