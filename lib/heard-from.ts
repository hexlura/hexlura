// HX-51: "How did you hear about us?" at checkout. Optional. Values match the
// bookings_heard_from_check constraint in migration 100.
export const HEARD_FROM_OPTIONS = [
    { value: 'instagram', label: 'Instagram' },
    { value: 'tiktok', label: 'TikTok' },
    { value: 'facebook', label: 'Facebook' },
    { value: 'whatsapp', label: 'WhatsApp group or message' },
    { value: 'friend', label: 'A friend' },
    { value: 'google', label: 'Google search' },
    { value: 'ai_assistant', label: 'ChatGPT or another AI assistant' },
    { value: 'poster', label: 'Poster or flyer' },
    { value: 'organiser', label: 'The organiser told me' },
    { value: 'other', label: 'Other' },
] as const

export type HeardFrom = typeof HEARD_FROM_OPTIONS[number]['value']

export function parseHeardFrom(v: unknown): HeardFrom | null {
    return typeof v === 'string' && HEARD_FROM_OPTIONS.some(o => o.value === v) ? (v as HeardFrom) : null
}

export function heardFromLabel(v: string | null | undefined): string {
    return HEARD_FROM_OPTIONS.find(o => o.value === v)?.label || 'Not answered'
}
