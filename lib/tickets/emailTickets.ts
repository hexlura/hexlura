import QRCode from 'qrcode'
import type { TicketDescriptor } from './descriptors'

/** More than this and Gmail starts clipping the message, so the rest are left to the download link. */
const MAX_QR_IN_EMAIL = 20

export interface EmailTicket {
    /** Content-ID of the inline QR image attached to the same email */
    cid: string
    ticketName: string
    number: number
    total: number
}

// QR codes travel as inline (cid) images: Gmail strips data: URIs, and a hosted
// image URL would expose the ticket token to anyone who has the link.
export async function buildEmailTickets(descriptors: TicketDescriptor[]) {
    const shown = descriptors.slice(0, MAX_QR_IN_EMAIL)

    const tickets: EmailTicket[] = shown.map((d, i) => ({
        cid: `ticket-qr-${i + 1}`,
        ticketName: d.ticketName,
        number: i + 1,
        total: descriptors.length,
    }))

    const attachments = await Promise.all(shown.map(async (d, i) => ({
        filename: `ticket-qr-${i + 1}.png`,
        content: await QRCode.toBuffer(d.token, { width: 440, margin: 1 }),
        contentType: 'image/png',
        contentId: tickets[i].cid,
    })))

    return { tickets, attachments }
}
