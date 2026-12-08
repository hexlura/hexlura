import type { SupabaseClient } from '@supabase/supabase-js'

// "Only N left" — matches the common ticketing-platform threshold; not shown
// anywhere else in the app today, so there's no existing constant to reuse.
export const LOW_STOCK_THRESHOLD = 10

/**
 * Notifies the organiser (in-app only) when a ticket type crosses into low
 * stock or sells out completely. Takes the sold count immediately before and
 * after this sale's increment so the notification fires exactly once per
 * crossing, even under concurrent checkouts for the same ticket type.
 */
export async function notifyStockLevelIfCrossed(
    supabase: SupabaseClient,
    params: {
        ticketTypeId: string
        quantitySoldBefore: number
        quantitySoldAfter: number
        quantityTotal: number
        ticketTypeName: string
        eventId: string
    },
): Promise<void> {
    const { quantitySoldBefore, quantitySoldAfter, quantityTotal, ticketTypeName, eventId } = params
    const remainingBefore = quantityTotal - quantitySoldBefore
    const remainingAfter = quantityTotal - quantitySoldAfter

    const soldOut = remainingAfter <= 0 && remainingBefore > 0
    const lowStock = !soldOut && remainingAfter <= LOW_STOCK_THRESHOLD && remainingBefore > LOW_STOCK_THRESHOLD
    if (!soldOut && !lowStock) return

    const { data: event } = await supabase
        .from('events')
        .select('title, organiser_id')
        .eq('id', eventId)
        .single()
    if (!event) return

    const { data: orgProfile } = await supabase
        .from('organiser_profiles')
        .select('user_id')
        .eq('id', event.organiser_id)
        .single()
    if (!orgProfile?.user_id) return

    await supabase.from('notifications').insert({
        user_id: orgProfile.user_id,
        type: soldOut ? 'ticket_sold_out' : 'ticket_low_stock',
        title: soldOut ? 'Ticket type sold out' : 'Ticket stock running low',
        body: soldOut
            ? `"${ticketTypeName}" for ${event.title} just sold out.`
            : `Only ${remainingAfter} left of "${ticketTypeName}" for ${event.title}.`,
        link: `/organiser/events/${eventId}/edit`,
    })
}
