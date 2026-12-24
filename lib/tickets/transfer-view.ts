// Builds the per-ticket rows for My Tickets (buyer view and "sent to you" view).
// Server only: reads ticket_transfers and checkins with the service role.

import { createAdminClient } from '@/lib/supabase/admin'
import {
    currentHolderId, childNeedsAdult, formatTransferTime, sortItemsStable, isTransferPending, sendBlockReason, transferCutoffAt,
    transferErrorMessage, type TransferEventFields, type TransferItemFields, type TransferTicketTypeFields,
} from '@/lib/tickets/transfer'

export interface TicketRowItem extends TransferItemFields {
    id: string
    ticket_type_id?: string | null
    quantity: number | null
    attendee_name?: string | null
    /** The ticket's own QR value (what the scanner checks). Only sent to the page for tickets the viewer holds. */
    qr_code?: string | null
    ticket_type?: (TransferTicketTypeFields & { name?: string | null }) | null
}

export interface TicketRow {
    itemId: string
    ticketName: string
    /** 'mine' = viewer holds it; 'pending' = viewer sent it, not claimed; 'sent' = viewer sent it and it was claimed */
    state: 'mine' | 'pending' | 'sent'
    pdfHref: string | null
    sentToName?: string
    sentAt?: string
    claimedAt?: string
    pendingTransferId?: string
    receivedFrom?: string
    canSend: boolean
    sendBlockedText?: string
    /** HX-01: QR to show on screen. Only for a ticket the viewer holds right now, on a live booking. */
    qrValue?: string
    /** This ticket has already been scanned in at the door. */
    checkedIn?: boolean
}

export interface TicketRowsResult {
    rows: TicketRow[]
    cutoffText: string | null
    transfersOff: boolean
    /** Any ticket on the order has been sent or is being sent: blocks a self-service refund. */
    anyTransfer: boolean
}

export async function buildTicketRows(args: {
    bookingId: string
    bookingRef: string
    bookingStatus: string
    buyerId: string | null
    viewerId: string
    viewerIsAnonymous: boolean
    event: TransferEventFields | null
    items: TicketRowItem[]
    refundOpen: boolean
}): Promise<TicketRowsResult> {
    const admin = createAdminClient()
    const itemIds = args.items.map(i => i.id)

    const [{ data: transfers, error: tErr }, { data: checkins, error: cErr }] = await Promise.all([
        admin.from('ticket_transfers')
            .select('id, booking_item_id, status, from_user_id, from_name, to_name, created_at, claimed_at, to_user_id')
            .eq('booking_id', args.bookingId)
            .in('status', ['pending', 'claimed'])
            .order('created_at', { ascending: false }),
        itemIds.length
            ? admin.from('checkins').select('booking_item_id').in('booking_item_id', itemIds)
            : Promise.resolve({ data: [] as { booking_item_id: string }[], error: null }),
    ])
    // 42P01 = table missing (migration 098 not applied yet): there can be no transfers then.
    if (tErr && tErr.code !== '42P01') console.error('[transfer] ticket rows: transfers read failed:', tErr.message)
    if (cErr) console.error('[transfer] ticket rows: check-ins read failed:', cErr.message)
    // If we can't read either, don't offer Send: we can't tell whether it would be refused.
    const readFailed = (!!tErr && tErr.code !== '42P01') || !!cErr
    const tlist = (transfers || []) as {
        id: string; booking_item_id: string; status: string; from_user_id: string; from_name: string | null
        to_name: string; created_at: string; claimed_at: string | null; to_user_id: string | null
    }[]
    const checkedIn = new Set(((checkins || []) as { booking_item_id: string }[]).map(c => c.booking_item_id))

    const rows: TicketRow[] = []
    for (const item of sortItemsStable(args.items)) {
        const holder = currentHolderId(item, args.buyerId)
        const ticketName = item.ticket_type?.name ?? 'Ticket'
        const pending = isTransferPending(item)
        const pendingT = pending ? tlist.find(t => t.booking_item_id === item.id && t.status === 'pending') : undefined
        const myLastSend = tlist.find(t => t.booking_item_id === item.id && t.status === 'claimed' && t.from_user_id === args.viewerId)
        const receivedT = tlist.find(t => t.booking_item_id === item.id && t.status === 'claimed' && t.to_user_id === args.viewerId)

        if (pending && pendingT && pendingT.from_user_id === args.viewerId) {
            rows.push({
                itemId: item.id, ticketName, state: 'pending', pdfHref: null,
                sentToName: pendingT.to_name, sentAt: formatTransferTime(pendingT.created_at),
                pendingTransferId: pendingT.id, canSend: false,
            })
            continue
        }
        if (pending && !pendingT && readFailed && holder === args.viewerId) {
            // Couldn't load who it was sent to: still show it, without the Cancel button.
            rows.push({ itemId: item.id, ticketName, state: 'pending', pdfHref: null, sentToName: 'a friend', sentAt: '', canSend: false })
            continue
        }
        if (holder !== args.viewerId) {
            // Only the person who sent it sees it here at all.
            if (myLastSend) {
                rows.push({
                    itemId: item.id, ticketName, state: 'sent', pdfHref: null,
                    sentToName: myLastSend.to_name, sentAt: formatTransferTime(myLastSend.created_at),
                    claimedAt: formatTransferTime(myLastSend.claimed_at), canSend: false,
                })
            }
            continue
        }
        if (pending) continue // defensive: pending and no matching transfer row for this viewer

        const block = args.event && !args.viewerIsAnonymous
            ? sendBlockReason({
                item, buyerId: args.buyerId, viewerId: args.viewerId, bookingStatus: args.bookingStatus,
                event: args.event, ticketType: item.ticket_type, checkedIn: checkedIn.has(item.id),
                refundOpen: args.refundOpen,
            })
            : 'not_holder'
        const blockFinal = block === null && args.viewerId === args.buyerId && childNeedsAdult(item.id, args.items, args.buyerId)
            ? 'child_needs_adult' : block
        // Legacy rows holding several tickets use the old numbered PDF link.
        const pdfHref = (item.quantity ?? 1) > 1
            ? `/api/tickets/${args.bookingRef}/pdf`
            : `/api/tickets/${args.bookingRef}/pdf?item=${item.id}`
        // HX-01: the on-screen QR is the same value the PDF prints. Never for a ticket that is
        // pending or sent (those rows never reach here), a cancelled/refunded order or a cancelled
        // event, and not for old rows that hold several tickets in one (those keep the PDF).
        const qrLive = args.bookingStatus === 'confirmed' && args.event?.status !== 'cancelled'
        const qrValue = qrLive && (item.quantity ?? 1) <= 1 && item.qr_code ? item.qr_code : undefined
        rows.push({
            itemId: item.id, ticketName, state: 'mine', pdfHref,
            qrValue, checkedIn: checkedIn.has(item.id),
            receivedFrom: receivedT?.from_name ?? undefined,
            canSend: blockFinal === null && !readFailed,
            sendBlockedText: args.viewerIsAnonymous
                ? 'Create a Hexlura account to send this ticket to a friend.'
                : blockFinal && !['not_holder', 'transfers_off', 'event_closed', 'not_confirmed'].includes(blockFinal)
                    ? transferErrorMessage(blockFinal)
                    : undefined,
        })
    }

    const transfersOff = args.event?.transfers_enabled === false
    const cutoff = args.event ? transferCutoffAt(args.event) : null
    const cutoffText = cutoff && cutoff > new Date() && !transfersOff
        ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }).format(cutoff)
        : null

    const anyTransfer = args.items.some(i => (i.transfer_count ?? 0) > 0 || !!i.transfer_status)
    return { rows, cutoffText, transfersOff, anyTransfer }
}
