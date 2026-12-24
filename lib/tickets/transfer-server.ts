// Server-only side of ticket transfer: claim tokens, expiry and the emails.
// Every function here catches its own errors around email so a mail failure never
// undoes or blocks the transfer itself.

import { createHash, randomBytes } from 'crypto'
import { Resend } from 'resend'
import { render } from '@react-email/components'
import { createAdminClient } from '@/lib/supabase/admin'
import { TransferOfferEmail, TransferReceivedEmail, TransferUpdateEmail, TransferVoidedEmail } from '@/emails/ticket-transfer'
import { formatVenueLine } from '@/lib/format-address'
import { revealVenue } from '@/lib/venue-private'

function appUrl() {
    return process.env.NEXT_PUBLIC_APP_URL || 'https://hexlura.com'
}

function resend() {
    return new Resend(process.env.RESEND_API_KEY || 'placeholder')
}

/** A long random token for the claim link, and the hash we store (the raw token is never saved). */
export function createClaimToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url')
    return { token, hash: hashClaimToken(token) }
}

export function hashClaimToken(token: string): string {
    return createHash('sha256').update(token).digest('hex')
}

export function claimUrl(token: string): string {
    return `${appUrl()}/transfer/${token}`
}

interface EventRow {
    title: string
    start_at: string
    venue_name: string | null
    venue_address: string | null
}

export function eventBits(event: EventRow, ticketName: string) {
    const start = new Date(event.start_at)
    return {
        eventTitle: event.title,
        eventDate: new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' }).format(start),
        eventTime: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }).format(start) + ' (UK time)',
        venue: formatVenueLine(event.venue_name, event.venue_address) || 'TBC',
        ticketName,
    }
}

export function formatClaimBy(iso: string): string {
    return new Intl.DateTimeFormat('en-GB', {
        weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London',
    }).format(new Date(iso))
}

const FROM = 'Hexlura <noreply@hexlura.com>'

export async function sendTransferOfferEmail(args: {
    to: string; toName: string; fromName: string; token: string; expiresAt: string; event: EventRow; ticketName: string
}): Promise<boolean> {
    try {
        const html = await render(TransferOfferEmail({
            ...eventBits(args.event, args.ticketName),
            toName: args.toName,
            fromName: args.fromName,
            toEmail: args.to,
            claimUrl: claimUrl(args.token),
            claimBy: formatClaimBy(args.expiresAt),
        }))
        const { error } = await resend().emails.send({
            from: FROM, replyTo: 'support@hexlura.com', to: args.to,
            subject: `${args.fromName} sent you a ticket for ${args.event.title}`,
            html,
        })
        if (error) { console.error('[transfer] offer email failed:', error); return false }
        return true
    } catch (err) {
        console.error('[transfer] offer email failed:', err)
        return false
    }
}

/** After a claim: the friend gets their ticket (PDF attached), the sender gets told. */
export async function sendTransferClaimedEmails(transferId: string): Promise<void> {
    try {
        const admin = createAdminClient()
        const { data: t, error: tErr } = await admin
            .from('ticket_transfers')
            .select('id, from_user_id, from_name, to_name, to_user_id, booking_item_id, booking_id')
            .eq('id', transferId)
            .single()
        if (tErr || !t) { console.error('[transfer] claimed emails: transfer read failed:', tErr?.message); return }

        const { data: item, error: itemErr } = await admin
            .from('booking_items')
            .select('id, qr_code, attendee_name, attendee_email, ticket_type:ticket_types(name), booking:bookings(booking_ref, event_id, event:events(title, category, start_at, end_at, venue_name, venue_address, organiser_id))')
            .eq('id', t.booking_item_id)
            .single()
        if (itemErr || !item) { console.error('[transfer] claimed emails: ticket read failed:', itemErr?.message); return }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const it = item as any
        // HX-19: the friend now holds a ticket, so their email and PDF carry the full address
        const event = await revealVenue(it.booking?.event_id, it.booking?.event as EventRow & { category?: string; end_at?: string | null; organiser_id?: string } | null)
        if (!event) return
        const ticketName = it.ticket_type?.name ?? 'Ticket'
        const bits = eventBits(event, ticketName)
        const ticketsUrl = `${appUrl()}/bookings`

        const { data: fromProfile } = await admin.from('profiles').select('email, full_name').eq('id', t.from_user_id).single()

        // Friend: ticket PDF with the new QR
        if (it.attendee_email && it.qr_code) {
            let organiserName: string | undefined
            if (event.organiser_id) {
                const { data: org } = await admin.from('organiser_profiles').select('org_name').eq('id', event.organiser_id).single()
                organiserName = (org as { org_name?: string } | null)?.org_name
            }
            const { generateTicketPdf } = await import('@/lib/tickets/generateTicketPdf')
            const pdf = await generateTicketPdf({
                eventName: event.title,
                eventCategory: event.category,
                eventDate: bits.eventDate,
                eventTime: bits.eventTime,
                venueName: event.venue_name || 'TBC',
                venueAddress: event.venue_address || '',
                organiserName,
                bookingRef: it.booking?.booking_ref ?? '',
                holderName: it.attendee_name || t.to_name,
                ticketName,
                token: it.qr_code,
                isCancelled: false,
                ticketIndex: 1,
                ticketTotal: 1,
            })
            const html = await render(TransferReceivedEmail({ ...bits, toName: it.attendee_name || t.to_name, fromName: t.from_name || 'Your friend', ticketsUrl }))
            const { error } = await resend().emails.send({
                from: FROM, replyTo: 'support@hexlura.com', to: it.attendee_email,
                subject: `Your ticket for ${event.title} is ready`,
                html,
                attachments: [{ filename: `${it.booking?.booking_ref ?? 'hexlura'}-ticket.pdf`, content: pdf }],
            })
            if (error) console.error('[transfer] received email failed:', error)
        }

        // Sender
        const fromEmail = (fromProfile as { email?: string } | null)?.email
        if (fromEmail) {
            const html = await render(TransferUpdateEmail({ ...bits, fromName: t.from_name || 'there', toName: t.to_name, kind: 'claimed', ticketsUrl }))
            const { error } = await resend().emails.send({
                from: FROM, replyTo: 'support@hexlura.com', to: fromEmail,
                subject: `${t.to_name} claimed your ticket for ${event.title}`,
                html,
            })
            if (error) console.error('[transfer] claimed email failed:', error)
        }
        await admin.from('notifications').insert({
            user_id: t.from_user_id,
            type: 'ticket_transfer',
            title: 'Ticket claimed',
            body: `${t.to_name} claimed the ticket you sent for ${event.title}.`,
            link: '/bookings',
        })
    } catch (err) {
        console.error('[transfer] claimed emails failed:', err)
    }
}

/**
 * Give back every ticket whose claim time has passed (optionally only for one booking),
 * and tell each sender once. Cheap when there is nothing to do: one indexed query.
 */
export async function returnExpiredTransfers(bookingId?: string): Promise<void> {
    try {
        const admin = createAdminClient()
        const { data: ids, error } = await admin.rpc('transfer_return_expired', { p_booking_id: bookingId ?? null })
        if (error) {
            // PGRST202 = function not there yet (migration 098 not applied): nothing to return.
            if (error.code !== 'PGRST202') console.error('[transfer] return expired failed:', error.message)
            return
        }
        const returned = (ids as unknown as string[] | null) ?? []
        for (const id of returned) await notifyReturned(typeof id === 'string' ? id : (id as { transfer_return_expired?: string }).transfer_return_expired ?? '')
    } catch (err) {
        console.error('[transfer] return expired failed:', err)
    }
}

async function notifyReturned(transferId: string): Promise<void> {
    if (!transferId) return
    const admin = createAdminClient()
    // Claim the right to notify, so two callers can't both email.
    const { data: rows, error: claimErr } = await admin
        .from('ticket_transfers')
        .update({ return_notified_at: new Date().toISOString() })
        .eq('id', transferId)
        .is('return_notified_at', null)
        .select('from_user_id, from_name, to_name, booking_item_id')
    if (claimErr) { console.error('[transfer] returned notice failed:', claimErr.message); return }
    const t = rows?.[0]
    if (!t) return
    const { data: item, error: itemErr } = await admin
        .from('booking_items')
        .select('ticket_type:ticket_types(name), booking:bookings(event:events(title, start_at, venue_name, venue_address))')
        .eq('id', t.booking_item_id)
        .single()
    if (itemErr) { console.error('[transfer] returned notice: ticket read failed:', itemErr.message); return }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const it = item as any
    const event = it?.booking?.event as EventRow | null
    if (!event) return
    const bits = eventBits(event, it?.ticket_type?.name ?? 'Ticket')
    const { data: fromProfile } = await admin.from('profiles').select('email').eq('id', t.from_user_id).single()
    const fromEmail = (fromProfile as { email?: string } | null)?.email
    if (fromEmail) {
        try {
            const html = await render(TransferUpdateEmail({ ...bits, fromName: t.from_name || 'there', toName: t.to_name, kind: 'returned', ticketsUrl: `${appUrl()}/bookings` }))
            const { error } = await resend().emails.send({
                from: FROM, replyTo: 'support@hexlura.com', to: fromEmail,
                subject: `Your ticket for ${event.title} is back with you`,
                html,
            })
            if (error) console.error('[transfer] returned email failed:', error)
        } catch (err) {
            console.error('[transfer] returned email failed:', err)
        }
    }
    await admin.from('notifications').insert({
        user_id: t.from_user_id,
        type: 'ticket_transfer',
        title: 'Ticket back with you',
        body: `${t.to_name} didn't claim the ticket for ${event.title} in time, so it's yours again.`,
        link: '/bookings',
    })
}

/**
 * When an order is refunded, anyone holding a ticket that was sent to them from it
 * is told their ticket no longer works. No-op for orders without transfers.
 */
export async function notifyHoldersTicketVoided(bookingId: string, opts: { email?: boolean } = {}): Promise<void> {
    const sendEmail = opts.email !== false
    try {
        const admin = createAdminClient()
        const { data: booking, error: bErr } = await admin
            .from('bookings')
            .select('user_id, event:events(title, start_at, venue_name, venue_address)')
            .eq('id', bookingId)
            .single()
        if (bErr) { console.error('[transfer] voided notice: booking read failed:', bErr.message); return }
        if (!booking) return
        const { data: items, error: iErr } = await admin
            .from('booking_items')
            .select('*, ticket_type:ticket_types(name)')
            .eq('booking_id', bookingId)
            .not('holder_user_id', 'is', null)
        // 42703 = column missing (migration 098 not applied yet): nothing can have been sent then.
        if (iErr) { if (iErr.code !== '42703') console.error('[transfer] voided notice: items read failed:', iErr.message); return }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const held = ((items || []) as any[]).filter(i => i.holder_user_id && i.holder_user_id !== booking.user_id)
        if (!held.length) return
        const event = booking.event as unknown as EventRow | null
        if (!event) return
        for (const i of held) {
            if (sendEmail && i.attendee_email) {
                try {
                    const html = await render(TransferVoidedEmail({ ...eventBits(event, i.ticket_type?.name ?? 'Ticket'), holderName: i.attendee_name || 'there' }))
                    const { error } = await resend().emails.send({
                        from: FROM, replyTo: 'support@hexlura.com', to: i.attendee_email,
                        subject: `Your ticket for ${event.title} has been cancelled`,
                        html,
                    })
                    if (error) console.error('[transfer] voided email failed:', error)
                } catch (err) {
                    console.error('[transfer] voided email failed:', err)
                }
            }
            await admin.from('notifications').insert({
                user_id: i.holder_user_id,
                type: 'ticket_transfer',
                title: 'Ticket cancelled',
                body: `The order your ticket for ${event.title} came from was refunded, so the ticket no longer works.`,
                link: '/bookings',
            })
        }
    } catch (err) {
        console.error('[transfer] voided notice failed:', err)
    }
}
