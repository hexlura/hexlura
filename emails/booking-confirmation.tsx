import React from 'react'
import BaseEmail from './components/BaseEmail'
import TicketCard, { ticketStyles } from './components/TicketCard'
import type { EmailTicket } from '../lib/tickets/emailTickets'
import { allocateFee } from '../lib/fees'
import { A, Button, Card, CardTitle, EventFacts, Eyebrow, Icon, Lead, Note, RefBox, Row, Title, TotalRow } from './components/kit'

interface TicketItem {
    name: string
    quantity: number
    /** Line total at ticket price (unit price × quantity), in pence */
    pricePence: number
}

interface BookingConfirmationProps {
    buyerName: string
    eventName: string
    eventDate: string
    eventTime: string
    venueName: string
    venueAddress: string
    bookingRef: string
    ticketItems: TicketItem[]
    /** Fees are never shown separately: lines carry all fees, and the total notes them as one figure */
    bookingFeePence?: number
    processingFeePence?: number
    discountPence?: number
    totalPaid: string
    downloadUrl: string
    /** One per physical ticket; each needs its inline QR attachment (buildEmailTickets) */
    tickets?: EmailTicket[]
}

export default function BookingConfirmation({
    buyerName,
    eventName,
    eventDate,
    eventTime,
    venueName,
    venueAddress,
    bookingRef,
    ticketItems,
    bookingFeePence = 0,
    processingFeePence = 0,
    discountPence = 0,
    totalPaid,
    downloadUrl,
    tickets = [],
}: BookingConfirmationProps) {
    const feePence = bookingFeePence + processingFeePence
    const lineFees = allocateFee(ticketItems.map(t => t.pricePence), feePence)
    const venue = `${venueName}${venueAddress ? `, ${venueAddress}` : ''}`

    return (
        <BaseEmail previewText={`Your tickets for ${eventName} are confirmed!`} tag="Your tickets" headStyle={ticketStyles}>
            <Icon glyph="✓" tone="green" />
            <Eyebrow>Booking confirmed</Eyebrow>
            <Title>YOU&apos;RE GOING!</Title>
            <Lead>{buyerName ? `Hi ${buyerName}, your` : 'Your'} tickets have been confirmed.</Lead>

            <RefBox label="BOOKING REFERENCE" value={bookingRef} />

            {tickets.length > 0 ? (
                tickets.map(ticket => (
                    <TicketCard
                        key={ticket.cid}
                        ticket={ticket}
                        eventName={eventName}
                        eventDate={eventDate}
                        eventTime={eventTime}
                        venueName={venueName}
                        holderName={buyerName}
                        bookingRef={bookingRef}
                    />
                ))
            ) : (
                <Card>
                    <CardTitle>{eventName}</CardTitle>
                    <EventFacts date={eventDate} time={eventTime} venue={venue} />
                </Card>
            )}
            {tickets.length > 0 && venueAddress ? <Note center>{venue}</Note> : null}
            {tickets.length > 0 && tickets.length < tickets[0].total && (
                <Note center>Showing {tickets.length} of {tickets[0].total} tickets. Download your tickets to get all of them.</Note>
            )}

            <Card>
                {ticketItems.map((item, i) => (
                    <Row key={i} label={`${item.quantity} × ${item.name}`}>
                        £{((item.pricePence + lineFees[i]) / 100).toFixed(2)}
                    </Row>
                ))}
                {discountPence > 0 && (
                    <Row label="Discount" tone="green">
                        -£{(discountPence / 100).toFixed(2)}
                    </Row>
                )}
                <TotalRow
                    label="Total paid"
                    value={totalPaid}
                    note={feePence > 0 ? `includes £${(feePence / 100).toFixed(2)} in fees` : undefined}
                />
            </Card>

            <Button href={downloadUrl}>Download your tickets →</Button>

            <Note center>
                Show your QR code at the door. Each QR code is valid for one scan only.
                {tickets.length > 0 ? ' If you cannot see it, turn on images in your email app or download your tickets.' : ''}
            </Note>
            <Note center>
                Questions? Contact <A href="mailto:support@hexlura.com">support@hexlura.com</A>
            </Note>
        </BaseEmail>
    )
}
