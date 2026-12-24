import { createServiceClient } from '@/lib/supabase/service'
import type { HeardFrom } from '@/lib/heard-from'

/**
 * HX-51 / HX-27: saves "How did you hear" and the tracking link on a booking that already
 * exists. A separate update on purpose: if it fails (or the columns aren't there yet), the
 * booking itself is untouched. Never throws.
 */
export async function saveBookingExtras(
    bookingId: string,
    eventId: string,
    extras: { heardFrom: HeardFrom | null; trackingCode: string | null },
): Promise<void> {
    if (!extras.heardFrom && !extras.trackingCode) return
    try {
        const svc = createServiceClient()
        const update: Record<string, string> = {}
        if (extras.heardFrom) update.heard_from = extras.heardFrom
        if (extras.trackingCode) {
            const { data: link } = await svc.from('tracking_links').select('id')
                .eq('event_id', eventId).eq('code', extras.trackingCode).maybeSingle()
            if (link?.id) update.tracking_link_id = link.id
        }
        if (!Object.keys(update).length) return
        const { error } = await svc.from('bookings').update(update).eq('id', bookingId)
        if (error) console.error('saveBookingExtras failed:', error.message)
    } catch (err) {
        console.error('saveBookingExtras failed:', err)
    }
}
