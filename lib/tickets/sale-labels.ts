// HX-11 and HX-18: small labels on a ticket type on the event page. Pure helpers (no DB).

export interface SaleLabelTicket {
    quantity_total: number
    quantity_sold: number
    sale_starts_at?: string | null
    sale_ends_at?: string | null
}

/** HX-11: the ticket's start-selling time is still in the future. */
export function isNotOnSaleYet(t: SaleLabelTicket, now: Date = new Date()): boolean {
    return !!t.sale_starts_at && new Date(t.sale_starts_at).getTime() > now.getTime()
}

/** "Fri 9 Jan, 10:00" in UK time, for "On sale …". */
export function formatOnSaleAt(iso: string): string {
    const d = new Date(iso)
    const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' }).format(d)
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }).format(d)
    return `${day}, ${time}`
}

/**
 * HX-18 "Last few": shown when 10 or fewer are left AND that is no more than 20% of the
 * ticket's total. So a 20-ticket allocation shows it from 4 left, 100 tickets from 10 left,
 * and a 5-ticket allocation from 1 left. Never on a sold-out ticket.
 */
export const LAST_FEW_MAX_LEFT = 10
export const LAST_FEW_MAX_SHARE = 0.2

export function isLastFew(t: SaleLabelTicket): boolean {
    const total = t.quantity_total || 0
    const left = total - (t.quantity_sold || 0)
    if (total <= 0 || left <= 0) return false
    return left <= LAST_FEW_MAX_LEFT && left <= total * LAST_FEW_MAX_SHARE
}
