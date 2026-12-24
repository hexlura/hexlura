import React from 'react'
import BaseEmail from './components/BaseEmail'
import { Button, Card, CardTitle, Divider, EventFacts, Eyebrow, Icon, Lead, Note, Notice, P, SupportLink, Title } from './components/kit'

// Ticket transfer emails (HX-03). One file, four short messages.

interface EventBits {
    eventTitle: string
    eventDate: string
    eventTime: string
    venue: string
    ticketName: string
}

const strong: React.CSSProperties = { color: '#1A0E0C' }

/** To the friend: someone sent you a ticket, claim it. */
export function TransferOfferEmail(p: EventBits & { toName: string; fromName: string; toEmail: string; claimUrl: string; claimBy: string }) {
    return (
        <BaseEmail previewText={`${p.fromName} sent you a ticket for ${p.eventTitle}`} tag="Ticket">
            <Icon glyph="✉" tone="green" />
            <Eyebrow>A ticket for you</Eyebrow>
            <Title>{p.fromName.toUpperCase()} SENT YOU A TICKET</Title>
            <Lead>
                Hi {p.toName}, <strong style={strong}>{p.fromName}</strong> has sent you a ticket for <strong style={strong}>{p.eventTitle}</strong>.
            </Lead>
            <Card>
                <CardTitle>{p.ticketName}</CardTitle>
                <EventFacts date={p.eventDate} time={p.eventTime} venue={p.venue} />
            </Card>
            <Button href={p.claimUrl}>Claim my ticket →</Button>
            <Notice title="How to claim">
                Sign in, or create a free Hexlura account, with {p.toEmail}. Claim it by {p.claimBy} (UK time), or it goes back to {p.fromName}.
            </Notice>
            <Divider />
            <Note>If you weren&apos;t expecting this, you can ignore this email. Questions? <SupportLink /></Note>
        </BaseEmail>
    )
}

/** To the friend, after claiming: your ticket, PDF attached. */
export function TransferReceivedEmail(p: EventBits & { toName: string; fromName: string; ticketsUrl: string }) {
    return (
        <BaseEmail previewText={`Your ticket for ${p.eventTitle} is ready`} tag="Ticket">
            <Icon glyph="✓" tone="green" />
            <Eyebrow>Ticket claimed</Eyebrow>
            <Title>YOUR TICKET IS READY</Title>
            <Lead>
                Hi {p.toName}, the ticket from {p.fromName} is now yours. Your own QR code is in the PDF attached and in My Tickets.
            </Lead>
            <Card>
                <CardTitle>{p.eventTitle}</CardTitle>
                <EventFacts date={p.eventDate} time={p.eventTime} venue={p.venue} />
            </Card>
            <Button href={p.ticketsUrl}>Open My Tickets →</Button>
            <P>Show the QR code at the door. Each ticket can be scanned once.</P>
        </BaseEmail>
    )
}

/** To the sender: claimed, or came back. */
export function TransferUpdateEmail(p: EventBits & { fromName: string; toName: string; kind: 'claimed' | 'returned'; ticketsUrl: string }) {
    const claimed = p.kind === 'claimed'
    return (
        <BaseEmail previewText={claimed ? `${p.toName} claimed your ticket` : `Your ticket for ${p.eventTitle} came back to you`} tag="Ticket">
            <Icon glyph={claimed ? '✓' : '↩'} tone={claimed ? 'green' : 'amber'} />
            <Eyebrow>Ticket transfer</Eyebrow>
            <Title>{claimed ? 'YOUR TICKET WAS CLAIMED' : 'YOUR TICKET IS BACK'}</Title>
            <Lead>
                {claimed
                    ? <>Hi {p.fromName}, <strong style={strong}>{p.toName}</strong> claimed the {p.ticketName} ticket you sent for <strong style={strong}>{p.eventTitle}</strong>. It now has their own QR code, and yours no longer works for it.</>
                    : <>Hi {p.fromName}, {p.toName} didn&apos;t claim the {p.ticketName} ticket in time, so it&apos;s yours again. Your original QR code works again.</>}
            </Lead>
            <Card>
                <CardTitle>{p.eventTitle}</CardTitle>
                <EventFacts date={p.eventDate} time={p.eventTime} venue={p.venue} />
            </Card>
            <Button href={p.ticketsUrl}>Open My Tickets →</Button>
        </BaseEmail>
    )
}

/** To someone holding a sent ticket, when the order it came from is refunded. */
export function TransferVoidedEmail(p: EventBits & { holderName: string }) {
    return (
        <BaseEmail previewText={`Your ticket for ${p.eventTitle} has been cancelled`} tag="Ticket">
            <Icon glyph="✕" tone="red" />
            <Eyebrow>Ticket cancelled</Eyebrow>
            <Title>YOUR TICKET HAS BEEN CANCELLED</Title>
            <Lead>
                Hi {p.holderName}, the order your {p.ticketName} ticket for <strong style={strong}>{p.eventTitle}</strong> came from has been refunded, so the ticket no longer works.
            </Lead>
            <Card>
                <CardTitle>{p.eventTitle}</CardTitle>
                <EventFacts date={p.eventDate} time={p.eventTime} venue={p.venue} />
            </Card>
            <P>The refund went to the person who paid for the order. Questions? <SupportLink /></P>
        </BaseEmail>
    )
}
