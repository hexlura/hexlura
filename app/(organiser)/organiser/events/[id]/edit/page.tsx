import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { EventForm } from '@/components/organiser/EventForm'
import type { Event, TicketType } from '@/types'
import { resolveOrganiserId } from '@/lib/organiser-access'
import type { Metadata } from 'next'
import { revealVenue } from '@/lib/venue-private'

// DEV-55: tab title for this page (was the site-wide default)
export const metadata: Metadata = { title: { absolute: 'Edit event | Hexlura Organiser' } }

interface EditEventPageProps {
    params: { id: string }
}

export default async function EditEventPage({ params }: EditEventPageProps) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) redirect('/organiser/pending')

    const serviceClient = createServiceClient()

    const { data: eventRow } = await serviceClient
        .from('events')
        .select('*')
        .eq('id', params.id)
        .eq('organiser_id', organiserId)
        .single()
    // HX-19: the organiser edits the real address even while it's hidden from the public
    const event = await revealVenue(eventRow?.id, eventRow)

    if (!event) notFound()

    const { data: ticketTypes } = await serviceClient
        .from('ticket_types')
        .select('*')
        .eq('event_id', params.id)
        .order('sort_order')

    return (
        <div className="max-w-7xl">
            <Link href={`/organiser/events/${params.id}`} className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-text transition-colors mb-4">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="m15 18-6-6 6-6" /></svg>
                Back to Event
            </Link>
            <div className="mb-8">
                <h1 className="font-heading text-4xl tracking-wide">EDIT EVENT</h1>
                <p className="text-muted text-sm mt-1">{event.title}</p>
            </div>
            <EventForm
                organiserId={organiserId}
                event={event as Event}
                ticketTypes={(ticketTypes || []) as TicketType[]}
            />
        </div>
    )
}
