// Which ticket types a buyer can still buy right now, for the "From £x" price on cards.

type PriceableTicket = {
    price_pence: number
    quantity_total?: number | null
    quantity_sold?: number | null
    sale_ends_at?: string | null
    is_visible?: boolean | null
}

// Same rule as the booking widget: no stock left, or the organiser's stop-selling date has passed.
export function isTicketTypeSoldOut(t: PriceableTicket, now: Date = new Date()): boolean {
    const total = t.quantity_total ?? 0
    const sold = t.quantity_sold ?? 0
    return total - sold <= 0 || (!!t.sale_ends_at && new Date(t.sale_ends_at) < now)
}

// Ticket types to base a "From" price on: the ones still on sale, so a sold-out
// early bird no longer sets the lowest price. If none are on sale, fall back to all of
// them, so the card still shows a price next to its sold-out state.
export function typesForFromPrice<T extends PriceableTicket>(types: T[], now: Date = new Date()): T[] {
    const onSale = types.filter(t => !isTicketTypeSoldOut(t, now))
    return onSale.length > 0 ? onSale : types
}
