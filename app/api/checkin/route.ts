import { NextResponse, NextRequest } from 'next/server'
import { getRequestUser } from '@/lib/supabase/getRequestUser'
import { createAdminClient } from '@/lib/supabase/admin'
import { isHeldByBuyer } from '@/lib/tickets/transfer'
import { returnExpiredTransfers } from '@/lib/tickets/transfer-server'
import { resolveDoorStaffContext, isEventAssigned } from '@/lib/checkin/authorize'
import { checkinLimiter } from '@/lib/rate-limit'

export async function POST(req: NextRequest) {
    try {
        const body = await req.json()
        const { qr_token, booking_ref, booking_item_id, event_id } = body

        if (!qr_token && !booking_ref && !booking_item_id) {
            return NextResponse.json({ success: false, message: 'Invalid ticket — not found in system', code: 'INVALID' })
        }

        // Auth check — Bearer token (mobile app) or cookie session (web app)
        const user = await getRequestUser(req)
        if (!user) return NextResponse.json({ success: false, message: 'Unauthorized', code: 'INVALID' }, { status: 401 })

        // Per staff member, not per IP: several scanners at one venue share the venue wifi's IP.
        const { success } = await checkinLimiter(user.id)
        if (!success) {
            return NextResponse.json(
                { error: 'Too many scan attempts. Please slow down.' },
                { status: 429 }
            )
        }

        const adminClient = createAdminClient()

        const ctx = await resolveDoorStaffContext(user.id)
        if (!ctx.isAuthorized) {
            return NextResponse.json({ success: false, message: 'Unauthorized', code: 'INVALID' }, { status: 403 })
        }
        const needsEventCheck = !ctx.isAdmin

        // Step 1 — Find the ticket
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let bookingItem: any = null

        if (booking_item_id) {
            const { data, error: biErr } = await adminClient
                .from('booking_items')
                .select(`
                    *,
                    ticket_type:ticket_types(name),
                    booking:bookings(id, status, event_id,
                        event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)
                    )
                `)
                .eq('id', booking_item_id)
                .maybeSingle()
            if (biErr) console.error('Checkin lookup by item_id failed:', biErr.message, biErr.code)
            bookingItem = data
        } else if (qr_token) {
            // Try by qr_code UUID first
            const { data: byQr, error: qrErr } = await adminClient
                .from('booking_items')
                .select(`
                    *,
                    ticket_type:ticket_types(name),
                    booking:bookings(id, status, event_id,
                        event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)
                    )
                `)
                .eq('qr_code', qr_token)
                .maybeSingle()
            if (qrErr) console.error('Checkin lookup by qr_code failed:', qrErr.message, qrErr.code, 'token:', qr_token)
            bookingItem = byQr

            // A QR that was given away (ticket transfer, migration 098) no longer matches any ticket.
            // Tell the door why, instead of "not found". A send that ran out of time is given back
            // first, so the sender's QR works again.
            if (!bookingItem) {
                const { data: oldQr } = await adminClient
                    .from('ticket_transfers')
                    .select('id, status, booking_id, expires_at')
                    .eq('from_qr_code', qr_token)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle()
                if (oldQr?.status === 'pending' && new Date(oldQr.expires_at) <= new Date()) {
                    await returnExpiredTransfers(oldQr.booking_id)
                    const { data: restored } = await adminClient
                        .from('booking_items')
                        .select(`
                    *,
                    ticket_type:ticket_types(name),
                    booking:bookings(id, status, event_id,
                        event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)
                    )
                `)
                        .eq('qr_code', qr_token)
                        .maybeSingle()
                    bookingItem = restored
                } else if (oldQr?.status === 'claimed') {
                    return NextResponse.json({ success: false, message: 'Not valid — this ticket was transferred to someone else. Ask the guest for their new ticket.', code: 'INVALID' })
                } else if (oldQr?.status === 'pending') {
                    return NextResponse.json({ success: false, message: 'Not valid — this ticket has been sent to someone else and is waiting to be claimed.', code: 'INVALID' })
                }
            }

            // Fallback: qr_token might be a booking_ref (old tickets encoded ref instead of UUID)
            if (!bookingItem) {
                console.log('QR lookup miss, trying as booking_ref:', qr_token)
                const { data: booking, error: bkErr } = await adminClient
                    .from('bookings')
                    .select('id, status, event_id, user_id, event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)')
                    .eq('booking_ref', qr_token)
                    .maybeSingle()
                if (bkErr) console.error('Checkin booking_ref fallback failed:', bkErr.message)
                if (booking) {
                    const { data: items } = await adminClient
                        .from('booking_items')
                        .select('*, ticket_type:ticket_types(name)')
                        .eq('booking_id', (booking as { id: string }).id)
                    // Only a ticket the buyer still holds: one sent to a friend must be scanned with the friend's own QR.
                    const own = (items || []).find(i => isHeldByBuyer(i as { holder_user_id?: string | null; transfer_status?: string | null }, (booking as { user_id?: string | null }).user_id))
                    if (own) {
                        bookingItem = { ...own, booking }
                    } else if (items && items.length) {
                        return NextResponse.json({ success: false, message: 'The tickets on this booking were sent to other people. Scan their own QR codes.', code: 'INVALID' })
                    }
                }
            }
        } else if (booking_ref) {
            const { data: booking, error: refErr } = await adminClient
                .from('bookings')
                .select('id, status, event_id, user_id, event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)')
                .eq('booking_ref', booking_ref)
                .maybeSingle()
            if (refErr) console.error('Checkin booking_ref lookup failed:', refErr.message)

            if (booking) {
                const { data: items, error: itemsErr } = await adminClient
                    .from('booking_items')
                    .select('*, ticket_type:ticket_types(name)')
                    .eq('booking_id', (booking as { id: string }).id)
                if (itemsErr) console.error('Checkin items lookup failed:', itemsErr.message)
                // Only a ticket the buyer still holds: one sent to a friend must be scanned with the friend's own QR.
                const own = (items || []).find(i => isHeldByBuyer(i as { holder_user_id?: string | null; transfer_status?: string | null }, (booking as { user_id?: string | null }).user_id))
                if (own) {
                    bookingItem = { ...own, booking }
                } else if (items && items.length) {
                    return NextResponse.json({ success: false, message: 'The tickets on this booking were sent to other people. Scan their own QR codes.', code: 'INVALID' })
                }
            }
        }

        if (!bookingItem || !bookingItem.booking) {
            return NextResponse.json({ success: false, message: 'Invalid ticket — not found in system', code: 'INVALID' })
        }

        const bk = bookingItem.booking
        const event = bk.event

        // Step 1b — For door_staff roles, verify assignment to this specific event
        if (needsEventCheck) {
            const { data: eventRow } = await adminClient
                .from('events')
                .select('organiser_id')
                .eq('id', bk.event_id)
                .single()

            if (!eventRow || !isEventAssigned(ctx, eventRow.organiser_id)) {
                return NextResponse.json({ success: false, message: 'Not authorized for this event', code: 'INVALID' }, { status: 403 })
            }
        }

        // Step 2 — Check event match
        if (event_id && bk.event_id !== event_id) {
            return NextResponse.json({
                success: false,
                message: `This ticket is for ${event?.title ?? 'another event'}, not this event`,
                code: 'WRONG_EVENT',
            })
        }

        // Step 2b — A ticket that has been sent and not yet claimed has no working QR (ticket transfer).
        if (bookingItem.transfer_status === 'pending') {
            return NextResponse.json({ success: false, message: 'This ticket has been sent to someone else and is waiting to be claimed, so it can\u2019t be used yet.', code: 'INVALID' })
        }

        // Step 3 — Check event status
        if (event?.status === 'cancelled') {
            return NextResponse.json({ success: false, message: 'This event has been cancelled', code: 'CANCELLED' })
        }

        // Step 4 — Check event timing (only enforced if organiser has set explicit times)
        if (event?.checkin_start_at || event?.checkin_end_at) {
            const now = new Date()

            if (event.checkin_start_at) {
                const checkinOpens = new Date(event.checkin_start_at)
                if (now < checkinOpens) {
                    const formattedOpen = new Intl.DateTimeFormat('en-GB', {
                        hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London',
                    }).format(checkinOpens)
                    return NextResponse.json({
                        success: false,
                        message: `Check-in opens at ${formattedOpen}`,
                        code: 'TOO_EARLY',
                    })
                }
            }

            if (event.checkin_end_at) {
                const checkinCloses = new Date(event.checkin_end_at)
                if (now > checkinCloses) {
                    return NextResponse.json({ success: false, message: 'Check-in has closed for this event', code: 'EVENT_ENDED' })
                }
            }
        }

        // Step 5 — Check booking status
        if (bk.status === 'refunded') {
            return NextResponse.json({ success: false, message: 'Ticket cancelled — refund was issued', code: 'CANCELLED_TICKET' })
        }
        if (bk.status === 'cancelled') {
            return NextResponse.json({ success: false, message: 'This ticket has been cancelled or refunded', code: 'CANCELLED_TICKET' })
        }

        // Steps 6+7 — Atomically check-already-scanned and insert in one locked RPC call,
        // so two near-simultaneous scans of the same ticket can't both succeed (migration 088).
        const groupTotal = bookingItem.quantity > 1 ? bookingItem.quantity : 1

        // record_checkin_v2 (migration 098) also checks, under the same lock as a ticket transfer,
        // that the QR we read is still this ticket's QR. Until 098 is applied the function doesn't
        // exist, so fall back to record_checkin (088) exactly as before.
        const checkinArgs = {
            p_booking_item_id: bookingItem.id,
            p_group_total: groupTotal,
            p_qr_token: bookingItem.qr_code || booking_ref || 'manual',
            p_checked_in_by: user.id,
        }
        let { data: rpcRows, error: rpcError } = await adminClient.rpc('record_checkin_v2', {
            ...checkinArgs,
            p_expected_qr: bookingItem.qr_code ?? null,
        })
        if (rpcError && (rpcError.code === 'PGRST202' || rpcError.code === '42883')) {
            ({ data: rpcRows, error: rpcError } = await adminClient.rpc('record_checkin', checkinArgs))
        }

        if (rpcError) {
            return NextResponse.json({ success: false, message: 'Failed to record check-in', code: 'INVALID' }, { status: 500 })
        }

        if (rpcRows?.[0]?.rejected) {
            return NextResponse.json({ success: false, message: 'Not valid — this ticket has just been sent to someone else.', code: 'INVALID' })
        }

        const inserted = rpcRows?.[0]

        if (!inserted) {
            if (groupTotal > 1) {
                return NextResponse.json({
                    success: false,
                    message: `All ${groupTotal} members of this group have already checked in`,
                    code: 'ALREADY_SCANNED',
                })
            }
            const { data: existingScans } = await adminClient
                .from('checkins')
                .select('checked_in_at')
                .eq('booking_item_id', bookingItem.id)
                .order('checked_in_at', { ascending: true })
                .limit(1)
            const checkedAt = existingScans?.[0] ? new Date(existingScans[0].checked_in_at) : new Date()
            const formattedTime = new Intl.DateTimeFormat('en-GB', {
                hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London',
            }).format(checkedAt)
            const formattedDate = new Intl.DateTimeFormat('en-GB', {
                day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Europe/London',
            }).format(checkedAt)
            return NextResponse.json({
                success: false,
                message: `Already checked in at ${formattedTime} on ${formattedDate}`,
                code: 'ALREADY_SCANNED',
            })
        }

        const checkedInAt = new Intl.DateTimeFormat('en-GB', {
            hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London',
        }).format(new Date(inserted.checked_in_at))

        const isGroup = groupTotal > 1
        const newCount = inserted.group_index

        return NextResponse.json({
            success: true,
            message: isGroup
                ? `Group check-in ${newCount} of ${groupTotal}`
                : 'Welcome! Checked in successfully',
            code: 'SUCCESS',
            data: {
                attendee_name: bookingItem.attendee_name || 'Attendee',
                ticket_type: bookingItem.ticket_type?.name || 'Ticket',
                event_name: event?.title || '',
                checked_in_at: checkedInAt,
            },
        })
    } catch (err) {
        console.error('Checkin error:', err)
        return NextResponse.json({ success: false, message: 'Server error', code: 'INVALID' }, { status: 500 })
    }
}
