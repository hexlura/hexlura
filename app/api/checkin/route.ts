import { NextResponse, NextRequest } from 'next/server'
import { getRequestUser } from '@/lib/supabase/getRequestUser'
import { createAdminClient } from '@/lib/supabase/admin'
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
                    id, qr_code, attendee_name, quantity,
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
                    id, qr_code, attendee_name, quantity,
                    ticket_type:ticket_types(name),
                    booking:bookings(id, status, event_id,
                        event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)
                    )
                `)
                .eq('qr_code', qr_token)
                .maybeSingle()
            if (qrErr) console.error('Checkin lookup by qr_code failed:', qrErr.message, qrErr.code, 'token:', qr_token)
            bookingItem = byQr

            // Fallback: qr_token might be a booking_ref (old tickets encoded ref instead of UUID)
            if (!bookingItem) {
                console.log('QR lookup miss, trying as booking_ref:', qr_token)
                const { data: booking, error: bkErr } = await adminClient
                    .from('bookings')
                    .select('id, status, event_id, event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)')
                    .eq('booking_ref', qr_token)
                    .maybeSingle()
                if (bkErr) console.error('Checkin booking_ref fallback failed:', bkErr.message)
                if (booking) {
                    const { data: items } = await adminClient
                        .from('booking_items')
                        .select('id, qr_code, attendee_name, quantity, ticket_type:ticket_types(name)')
                        .eq('booking_id', (booking as { id: string }).id)
                        .limit(1)
                    if (items && items[0]) {
                        bookingItem = { ...items[0], booking }
                    }
                }
            }
        } else if (booking_ref) {
            const { data: booking, error: refErr } = await adminClient
                .from('bookings')
                .select('id, status, event_id, event:events(id, title, start_at, end_at, status, checkin_start_at, checkin_end_at)')
                .eq('booking_ref', booking_ref)
                .maybeSingle()
            if (refErr) console.error('Checkin booking_ref lookup failed:', refErr.message)

            if (booking) {
                const { data: items, error: itemsErr } = await adminClient
                    .from('booking_items')
                    .select('id, qr_code, attendee_name, quantity, ticket_type:ticket_types(name)')
                    .eq('booking_id', (booking as { id: string }).id)
                    .limit(1)
                if (itemsErr) console.error('Checkin items lookup failed:', itemsErr.message)
                if (items && items[0]) {
                    bookingItem = { ...items[0], booking }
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

        const { data: rpcRows, error: rpcError } = await adminClient.rpc('record_checkin', {
            p_booking_item_id: bookingItem.id,
            p_group_total: groupTotal,
            p_qr_token: bookingItem.qr_code || booking_ref || 'manual',
            p_checked_in_by: user.id,
        })

        if (rpcError) {
            return NextResponse.json({ success: false, message: 'Failed to record check-in', code: 'INVALID' }, { status: 500 })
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
