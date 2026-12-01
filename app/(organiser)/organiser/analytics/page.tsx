import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import { AnalyticsClient } from './analytics-client'
import { resolveOrganiserId } from '@/lib/organiser-access'

const PAGE_SIZE = 1000 // PostgREST row cap per request
const CHUNK = 100 // keeps .in() URLs short for large event sets

function chunk<T>(arr: T[], size: number): T[][] {
    const out: T[][] = []
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
    return out
}

export default async function AnalyticsPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) redirect('/organiser/pending')

    const serviceClient = createServiceClient()

    const { data: events } = await serviceClient
        .from('events')
        .select('id, title, category, start_at, status')
        .eq('organiser_id', organiserId)
        .order('start_at', { ascending: false })

    const eventIds = (events || []).map(e => e.id)

    type BookingRow = { id: string; event_id: string; ticket_subtotal_pence: number | null; discount_pence: number | null; created_at: string }
    const bookings: BookingRow[] = []
    if (eventIds.length) {
        for (const ids of chunk(eventIds, CHUNK)) {
            for (let from = 0; ; from += PAGE_SIZE) {
                const { data } = await serviceClient
                    .from('bookings')
                    .select('id, event_id, ticket_subtotal_pence, discount_pence, created_at')
                    .in('event_id', ids)
                    .eq('status', 'confirmed')
                    .range(from, from + PAGE_SIZE - 1)
                bookings.push(...((data || []) as BookingRow[]))
                if (!data || data.length < PAGE_SIZE) break
            }
        }
    }

    const bookingIds = bookings.map(b => b.id)

    type ItemRow = { booking_id: string; quantity: number; ticket_type_id: string | null; ticket_type: { name?: string; event_id?: string } | null }
    const items: ItemRow[] = []
    for (const ids of chunk(bookingIds, CHUNK)) {
        const { data } = await serviceClient
            .from('booking_items')
            .select('booking_id, quantity, ticket_type_id, ticket_type:ticket_types(name, event_id)')
            .in('booking_id', ids)
        items.push(...((data || []) as unknown as ItemRow[]))
    }

    return (
        <div className="max-w-7xl">
            <AnalyticsClient
                events={(events || []) as { id: string; title: string; category: string; start_at: string; status: string }[]}
                bookings={bookings}
                items={items}
            />
        </div>
    )
}
