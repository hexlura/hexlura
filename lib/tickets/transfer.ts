// Ticket transfer ("Send to someone", HX-03) — shared rules.
//
// The database functions in migration 098 are the source of truth: they lock the ticket and
// re-check everything at send/claim time. These helpers mirror the same rules so pages can
// show the right button and message, and so every place that lists or emails tickets agrees
// on who holds a ticket now.
//
// Kept free of server-only imports so scripts/test-ticket-transfer.mts can run it with plain node.

export interface TransferItemFields {
    quantity?: number | null
    holder_user_id?: string | null
    transfer_status?: string | null
    transfer_count?: number | null
}

export interface TransferEventFields {
    status?: string | null
    start_at: string
    transfers_enabled?: boolean | null
    transfer_cutoff_minutes?: number | null
    transfer_max?: number | null
}

export interface TransferTicketTypeFields {
    is_group?: boolean | null
    requires_ticket_type_ids?: string[] | null
    per_linked_ticket?: number | null
}

export const DEFAULT_TRANSFER_CUTOFF_MINUTES = 120
export const DEFAULT_TRANSFER_MAX = 3

// Choices shown to organisers. 0 = right up to the event start.
export const TRANSFER_CUTOFF_OPTIONS: { minutes: number; label: string }[] = [
    { minutes: 0, label: 'When the event starts' },
    { minutes: 60, label: '1 hour before the event starts' },
    { minutes: 120, label: '2 hours before the event starts' },
    { minutes: 360, label: '6 hours before the event starts' },
    { minutes: 720, label: '12 hours before the event starts' },
    { minutes: 1440, label: '24 hours before the event starts' },
    { minutes: 2880, label: '48 hours before the event starts' },
]

export const TRANSFER_MAX_OPTIONS = [1, 2, 3, 5, 10]

/** The user who holds a ticket now. NULL holder = the booking's buyer, exactly as before transfers existed. */
export function currentHolderId(item: TransferItemFields, buyerId: string | null | undefined): string | null {
    return item.holder_user_id || buyerId || null
}

/** True while a ticket has been sent and nobody has claimed it yet (no one holds a working QR). */
export function isTransferPending(item: TransferItemFields): boolean {
    return item.transfer_status === 'pending'
}

/**
 * Tickets the buyer still holds and can use: not sent away, not waiting to be claimed.
 * Use this wherever the buyer gets QR codes (PDF, confirmation emails, resends).
 */
export function isHeldByBuyer(item: TransferItemFields, buyerId: string | null | undefined): boolean {
    return !isTransferPending(item) && currentHolderId(item, buyerId) === (buyerId || null)
}

/** True if this ticket now belongs to someone other than the buyer. */
export function isTransferredAway(item: TransferItemFields, buyerId: string | null | undefined): boolean {
    return !!item.holder_user_id && item.holder_user_id !== buyerId
}

export function transferCutoffAt(event: TransferEventFields): Date {
    const minutes = event.transfer_cutoff_minutes ?? DEFAULT_TRANSFER_CUTOFF_MINUTES
    return new Date(new Date(event.start_at).getTime() - minutes * 60_000)
}

export function isLinkedChildTicket(tt: TransferTicketTypeFields | null | undefined): boolean {
    return Array.isArray(tt?.requires_ticket_type_ids) && tt!.requires_ticket_type_ids!.length > 0
}

export type SendBlock =
    | 'transfers_off' | 'event_closed' | 'not_confirmed' | 'cutoff_passed' | 'already_pending'
    | 'limit_reached' | 'group_ticket' | 'child_ticket' | 'child_needs_adult' | 'checked_in' | 'refund_open' | 'not_holder'

/**
 * Why the current holder can't send this ticket, or null if they can.
 * Same checks as transfer_ticket_send() in migration 098, plus the Child Entry rule
 * (kept here so the SQL doesn't depend on Child Entry's columns).
 */
export function sendBlockReason(args: {
    item: TransferItemFields
    buyerId: string | null | undefined
    viewerId: string
    bookingStatus: string | null | undefined
    event: TransferEventFields
    ticketType?: TransferTicketTypeFields | null
    checkedIn: boolean
    refundOpen: boolean
    now?: Date
}): SendBlock | null {
    const now = args.now ?? new Date()
    if (currentHolderId(args.item, args.buyerId) !== args.viewerId) return 'not_holder'
    if (args.bookingStatus !== 'confirmed') return 'not_confirmed'
    if (args.event.status !== 'published') return 'event_closed'
    if (args.event.transfers_enabled === false) return 'transfers_off'
    if (now >= transferCutoffAt(args.event)) return 'cutoff_passed'
    if (isTransferPending(args.item)) return 'already_pending'
    if ((args.item.transfer_count ?? 0) >= (args.event.transfer_max ?? DEFAULT_TRANSFER_MAX)) return 'limit_reached'
    // Group tickets, and old rows that hold several tickets under one QR, stay together.
    if (args.ticketType?.is_group || (args.item.quantity ?? 1) > 1) return 'group_ticket'
    if (isLinkedChildTicket(args.ticketType)) return 'child_ticket'
    if (args.checkedIn) return 'checked_in'
    if (args.refundOpen) return 'refund_open'
    return null
}

export const TRANSFER_ERROR_MESSAGES: Record<string, string> = {
    not_found: 'This ticket could not be found.',
    not_holder: 'Only the person holding this ticket can send it.',
    not_confirmed: 'Only confirmed tickets can be sent.',
    event_closed: 'This event is no longer open, so its tickets can\u2019t be sent.',
    transfers_off: 'The organiser has turned off ticket transfers for this event.',
    cutoff_passed: 'Ticket transfers for this event have closed.',
    already_pending: 'This ticket has already been sent and is waiting to be claimed.',
    limit_reached: 'This ticket has been passed on the most times this event allows.',
    group_ticket: 'Group tickets can\u2019t be sent on.',
    child_ticket: 'Child Entry tickets can\u2019t be sent on their own.',
    child_needs_adult: 'This ticket is the adult ticket for a Child Entry on this order, so it has to stay with you.',
    checked_in: 'This ticket has already been used at the door.',
    refund_open: 'A refund has been requested for this order, so its tickets can\u2019t be sent.',
    no_qr: 'This ticket can\u2019t be sent. Please contact support.',
    same_person: 'You can\u2019t send a ticket to yourself.',
    bad_input: 'Please enter your friend\u2019s full name and a valid email address.',
    // claim
    already_claimed: 'This ticket has already been claimed.',
    no_longer_available: 'This ticket is no longer available to claim.',
    wrong_account: 'This ticket was sent to a different email address.',
    own_ticket: 'You sent this ticket, so you can\u2019t claim it yourself.',
    expired: 'The time to claim this ticket has passed, so it went back to the sender.',
}

export function transferErrorMessage(code: string | null | undefined): string {
    return (code && TRANSFER_ERROR_MESSAGES[code]) || 'Something went wrong. Please try again.'
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function normaliseEmail(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const email = raw.trim().toLowerCase()
    if (email.length > 254 || !EMAIL_RE.test(email)) return null
    return email
}

export function normaliseName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const name = raw.replace(/\s+/g, ' ').trim()
    if (name.length < 2 || name.length > 80) return null
    // No markup or control characters in a name that goes into emails and PDFs.
    if (/[<>\u0000-\u001f]/.test(name)) return null
    return name
}

/** "9 Dec 14:02" in UK time, as shown on My Tickets and the attendee list. */
export function formatTransferTime(iso: string | null | undefined): string {
    if (!iso) return ''
    return new Intl.DateTimeFormat('en-GB', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London',
    }).format(new Date(iso))
}

// booking_items has no created_at, and Postgres returns a row it just updated last.
// Sending a ticket updates its row, so without a fixed order "Ticket 1" would turn into
// "Ticket 4" after a send. Sort by ticket type, then id, wherever tickets are numbered
// (Child Entry tickets last).
export function sortItemsStable<T extends {
    id: string; ticket_type_id?: string | null; ticket_type?: { requires_ticket_type_ids?: string[] | null } | null
}>(items: T[]): T[] {
    return [...items].sort((a, b) => {
        // Child Entry (linked) tickets after the tickets that unlock them.
        const la = isLinkedChildTicket(a.ticket_type) ? 1 : 0
        const lb = isLinkedChildTicket(b.ticket_type) ? 1 : 0
        if (la !== lb) return la - lb
        const ta = a.ticket_type_id ?? ''
        const tb = b.ticket_type_id ?? ''
        if (ta !== tb) return ta < tb ? -1 : 1
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
}

/**
 * Child Entry (linked tickets) and transfers: a Child Entry stays with the buyer and can't be sent.
 * So the buyer must also keep enough of the adult tickets that unlock it: sending one away is refused
 * when the buyer's remaining adult tickets would no longer cover the Child Entry tickets on the order.
 * `items` is every ticket on the booking, with its ticket type. Tickets a friend now holds, or that
 * are waiting to be claimed, don't count as the buyer's.
 */
export function childNeedsAdult<T extends TransferItemFields & {
    id: string; ticket_type_id?: string | null; ticket_type?: TransferTicketTypeFields | null
}>(sendingItemId: string, items: T[], buyerId: string | null | undefined): boolean {
    const children = items.filter(i => isLinkedChildTicket(i.ticket_type))
    if (!children.length) return false
    const sending = items.find(i => i.id === sendingItemId)
    if (!sending || isLinkedChildTicket(sending.ticket_type)) return false
    const kept = items.filter(i => i.id !== sendingItemId && !isLinkedChildTicket(i.ticket_type) && isHeldByBuyer(i, buyerId))
    // Group children by their ticket type, and check each type against what the kept tickets unlock.
    const byType = new Map<string, { tt: TransferTicketTypeFields; count: number }>()
    for (const c of children) {
        const key = c.ticket_type_id ?? JSON.stringify(c.ticket_type?.requires_ticket_type_ids ?? [])
        const cur = byType.get(key) ?? { tt: c.ticket_type!, count: 0 }
        cur.count += Math.max(1, c.quantity ?? 1)
        byType.set(key, cur)
    }
    for (const { tt, count } of Array.from(byType.values())) {
        const unlockIds = new Set(tt.requires_ticket_type_ids ?? [])
        // Only matters if the ticket being sent is one that unlocks this Child Entry.
        if (!sending.ticket_type_id || !unlockIds.has(sending.ticket_type_id)) continue
        const per = typeof tt.per_linked_ticket === 'number' && tt.per_linked_ticket >= 1 ? Math.min(tt.per_linked_ticket, 10) : 1
        const adults = kept.filter(k => k.ticket_type_id && unlockIds.has(k.ticket_type_id))
            .reduce((n, k) => n + Math.max(1, k.quantity ?? 1), 0)
        if (count > adults * per) return true
    }
    return false
}
