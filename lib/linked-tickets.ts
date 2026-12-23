// Linked tickets ("Child Entry"): a ticket type that can only be added together with other
// ticket types of the same event, e.g. a free child ticket for buyers of Gold, Silver or Premium.
//
// Stored on ticket_types (migration 097):
//   requires_ticket_type_ids  uuid[] | null  — the ticket types that unlock this one
//   per_linked_ticket         int    | null  — how many of this one each unlocking ticket allows
// NULL or an empty list means an ordinary ticket, exactly as before.
//
// The limit is counted inside one order: with per_linked_ticket = 1, 2 Gold in the basket allow up
// to 2 Child Entry. Because both sit in the same booking, cancelling or refunding that booking
// voids the child tickets with the adult ones (bookings are refunded and cancelled as a whole).

export const PER_LINKED_MIN = 1
export const PER_LINKED_MAX = 10

export interface LinkableTicket {
    id: string
    name: string
    requires_ticket_type_ids?: string[] | null
    per_linked_ticket?: number | null
}

/** The ticket types that unlock this one ([] for an ordinary ticket). */
export function requiredTicketIds(t: Pick<LinkableTicket, 'requires_ticket_type_ids'>): string[] {
    const ids = t.requires_ticket_type_ids
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.length > 0) : []
}

/** True when this ticket can only be added together with other tickets. */
export function isLinkedTicket(t: Pick<LinkableTicket, 'requires_ticket_type_ids'>): boolean {
    return requiredTicketIds(t).length > 0
}

/** How many of this ticket each unlocking ticket allows (defaults to 1). */
export function perLinkedTicket(t: Pick<LinkableTicket, 'per_linked_ticket'>): number {
    const n = t.per_linked_ticket
    return typeof n === 'number' && Number.isInteger(n) && n >= PER_LINKED_MIN ? Math.min(n, PER_LINKED_MAX) : 1
}

/**
 * How many of a linked ticket the buyer may add, given the quantities of the other tickets in the
 * order. Linked tickets never unlock other linked tickets, so only ordinary tickets count.
 */
export function linkedAllowance(
    t: LinkableTicket,
    qtyById: Record<string, number>,
    typesById: Record<string, LinkableTicket>,
): number {
    let unlocking = 0
    for (const id of requiredTicketIds(t)) {
        const unlocker = typesById[id]
        if (!unlocker || isLinkedTicket(unlocker)) continue
        unlocking += Math.max(0, qtyById[id] || 0)
    }
    return unlocking * perLinkedTicket(t)
}

/** "A, B or C" from the unlocking tickets' names (only those the buyer can see). */
export function unlockingNames(t: LinkableTicket, typesById: Record<string, LinkableTicket>): string {
    const names = requiredTicketIds(t)
        .map((id) => typesById[id])
        .filter((u): u is LinkableTicket => !!u && !isLinkedTicket(u))
        .map((u) => u.name)
    if (names.length <= 1) return names[0] ?? ''
    return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
}

/**
 * Server-side check of an order: every linked ticket line must fit within what the other lines
 * unlock. Returns an error message for the first line that doesn't, or null when all is fine.
 * typesById must hold every ticket type in the order (prices and rules from the DB).
 */
export function checkLinkedTickets(
    lines: { ticket_type_id: string; quantity: number }[],
    typesById: Record<string, LinkableTicket>,
): string | null {
    const qtyById: Record<string, number> = {}
    for (const l of lines) qtyById[l.ticket_type_id] = l.quantity

    for (const l of lines) {
        const t = typesById[l.ticket_type_id]
        if (!t || !isLinkedTicket(t)) continue
        const allowed = linkedAllowance(t, qtyById, typesById)
        if (l.quantity > allowed) {
            if (allowed === 0) return `${t.name} can only be added together with another ticket for this event`
            return `You can add up to ${allowed} ${t.name} with the tickets in your order`
        }
    }
    return null
}

/** Tickets that count for an event's listed price ("From £x", "Free Event"): linked ones don't. */
export function listingTicketTypes<T extends Pick<LinkableTicket, 'requires_ticket_type_ids'>>(types: T[]): T[] {
    const ordinary = types.filter((t) => !isLinkedTicket(t))
    return ordinary.length > 0 ? ordinary : types
}
