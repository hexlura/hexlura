import Link from 'next/link'
import type { Metadata } from 'next'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { hashClaimToken, returnExpiredTransfers, eventBits, formatClaimBy } from '@/lib/tickets/transfer-server'
import ClaimButton from './claim-button'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
    title: 'Claim your ticket | Hexlura',
    robots: { index: false, follow: false },
}

function maskEmail(email: string): string {
    const [local, domain] = email.split('@')
    if (!domain) return email
    const shown = local.length <= 2 ? local[0] ?? '' : local.slice(0, 2)
    return `${shown}${'•'.repeat(Math.max(2, Math.min(6, local.length - shown.length)))}@${domain}`
}

export default async function ClaimTicketPage({ params }: { params: { token: string } }) {
    const token = /^[A-Za-z0-9_-]{20,100}$/.test(params.token) ? params.token : ''
    const admin = createAdminClient()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let transfer: any = null
    if (token) {
        const { data } = await admin
            .from('ticket_transfers')
            .select('id, booking_id, status, from_name, to_name, to_email, to_user_id, expires_at, booking_item:booking_items(ticket_type:ticket_types(name)), event:events(title, slug, start_at, venue_name, venue_address, banner_url, status)')
            .eq('token_hash', hashClaimToken(token))
            .maybeSingle()
        transfer = data
        if (transfer?.status === 'pending' && new Date(transfer.expires_at) <= new Date()) {
            await returnExpiredTransfers(transfer.booking_id)
            transfer.status = 'returned'
        }
    }

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!transfer || !transfer.event) {
        return (
            <Shell>
                <Box title="Ticket not found">This link isn&apos;t valid. Check you opened the whole link from the email.</Box>
            </Shell>
        )
    }

    const bits = eventBits(transfer.event, transfer.booking_item?.ticket_type?.name ?? 'Ticket')
    const nextPath = `/transfer/${token}`
    const viewerEmail = user?.email?.toLowerCase() ?? null
    const isRecipient = !!viewerEmail && viewerEmail === transfer.to_email

    let body: React.ReactNode
    if (transfer.status === 'claimed') {
        body = transfer.to_user_id && transfer.to_user_id === user?.id
            ? <Box title="You've claimed this ticket">It&apos;s in <Link href="/bookings" className="text-accent font-semibold underline">My Tickets</Link>.</Box>
            : <Box title="Already claimed">This ticket has already been claimed.</Box>
    } else if (transfer.status !== 'pending' || transfer.event.status !== 'published') {
        body = <Box title="No longer available">This ticket can&apos;t be claimed any more. It was cancelled by the sender, the time to claim it ran out, or the event is no longer on sale.</Box>
    } else if (!user || user.is_anonymous) {
        body = (
            <>
                <Box title="Sign in to claim">
                    This ticket was sent to <strong>{maskEmail(transfer.to_email)}</strong>. Sign in, or create a free account, with that email to claim it.
                </Box>
                <div className="grid gap-3">
                    <Link href={`/auth/login?next=${encodeURIComponent(nextPath)}`} className="block text-center rounded-full bg-accent text-white font-semibold py-3">Sign in</Link>
                    <Link href={`/auth/register?next=${encodeURIComponent(nextPath)}`} className="block text-center rounded-full border border-accent text-accent font-semibold py-3">Create a free account</Link>
                </div>
            </>
        )
    } else if (!isRecipient) {
        body = (
            <Box title="Different account">
                You&apos;re signed in as <strong>{user.email}</strong>, but this ticket was sent to <strong>{maskEmail(transfer.to_email)}</strong>. Sign out, then open this link again and sign in with that email.
            </Box>
        )
    } else {
        body = (
            <>
                <Box title="This ticket was sent to">
                    <strong>{user.email}</strong>
                </Box>
                <ClaimButton token={token} />
            </>
        )
    }

    return (
        <Shell>
            <div className="rounded-2xl overflow-hidden border border-border bg-card shadow-soft mb-5">
                {transfer.event.banner_url
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={transfer.event.banner_url} alt="" className="w-full h-36 object-cover" />
                    : <div className="h-24 bg-gradient-to-br from-[#7a0f1c] to-[#a31f2f]" />}
                <div className="p-5">
                    <p className="text-xs text-muted mb-1">{transfer.from_name || 'Someone'} sent you a ticket</p>
                    <h1 className="font-heading text-3xl tracking-wide leading-tight">{transfer.event.title}</h1>
                    <p className="text-sm font-semibold mt-1">1 × {bits.ticketName}</p>
                    <p className="text-sm text-muted mt-2">{bits.eventDate} · {bits.eventTime}</p>
                    <p className="text-sm text-muted">{bits.venue}</p>
                    {transfer.status === 'pending' && (
                        <p className="text-xs text-muted mt-3">Claim by {formatClaimBy(transfer.expires_at)} (UK time)</p>
                    )}
                </div>
            </div>
            {body}
        </Shell>
    )
}

function Shell({ children }: { children: React.ReactNode }) {
    return <section className="max-w-md mx-auto px-4 py-10">{children}</section>
}

function Box({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="rounded-2xl border border-border bg-card p-5 mb-4">
            <p className="font-semibold mb-1">{title}</p>
            <p className="text-sm text-muted">{children}</p>
        </div>
    )
}
