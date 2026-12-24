'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

const outlineBtn = 'px-4 py-2 rounded-full border border-accent text-accent text-xs font-semibold hover:bg-warm-red/5 transition whitespace-nowrap'
const greyBtn = 'px-4 py-2 rounded-full border border-border text-muted text-xs font-semibold hover:text-text transition whitespace-nowrap'

/** "Send" on one ticket: name + email, then the claim link to share if they want. */
export function SendTicketButton({ itemId, ticketName, eventTitle, cutoffText }: {
    itemId: string; ticketName: string; eventTitle: string; cutoffText: string | null
}) {
    const router = useRouter()
    const [open, setOpen] = useState(false)
    const [name, setName] = useState('')
    const [email, setEmail] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [sent, setSent] = useState<{ claimUrl: string; emailSent: boolean } | null>(null)
    const [copied, setCopied] = useState(false)

    async function send(e: React.FormEvent) {
        e.preventDefault()
        setLoading(true)
        setError('')
        try {
            const res = await fetch('/api/transfers/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ item_id: itemId, to_name: name, to_email: email }),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) { setError(data.error || 'Something went wrong. Please try again.'); setLoading(false); return }
            setSent({ claimUrl: data.claim_url, emailSent: !!data.email_sent })
            setLoading(false)
        } catch {
            setError('Something went wrong. Please try again.')
            setLoading(false)
        }
    }

    async function copy() {
        if (!sent) return
        try { await navigator.clipboard.writeText(sent.claimUrl); setCopied(true) } catch { /* clipboard blocked */ }
    }

    function done() {
        setOpen(false)
        setSent(null)
        router.refresh()
    }

    if (!open) {
        return <button type="button" onClick={() => setOpen(true)} className={outlineBtn}>Send</button>
    }

    return (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Send this ticket">
            <div className="w-full sm:max-w-md bg-card rounded-t-2xl sm:rounded-2xl p-5 shadow-hover max-h-[90vh] overflow-y-auto pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5">
                {sent ? (
                    <>
                        <p className="font-heading text-2xl tracking-wide">TICKET SENT</p>
                        <p className="text-sm text-muted mt-1">
                            {sent.emailSent
                                ? <>We&apos;ve emailed {name} a link to claim it.</>
                                : <>We couldn&apos;t send the email just now. Share the link below with {name}.</>}{' '}
                            Only someone signed in as {email.trim().toLowerCase()} can claim it.
                        </p>
                        <div className="mt-4 grid gap-2">
                            <button type="button" onClick={copy} className="w-full rounded-full border border-border py-2.5 text-sm font-semibold">
                                {copied ? 'Link copied' : 'Copy claim link'}
                            </button>
                            <a
                                href={`https://wa.me/?text=${encodeURIComponent(`I've sent you a ticket for ${eventTitle} on Hexlura. Claim it here: ${sent.claimUrl}`)}`}
                                target="_blank" rel="noopener noreferrer"
                                className="w-full text-center rounded-full border border-border py-2.5 text-sm font-semibold"
                            >
                                Share on WhatsApp
                            </a>
                            <button type="button" onClick={done} className="w-full rounded-full bg-accent text-white py-2.5 text-sm font-semibold">Done</button>
                        </div>
                    </>
                ) : (
                    <form onSubmit={send}>
                        <p className="font-semibold">Send this ticket</p>
                        <p className="text-xs text-muted mb-4">{ticketName} · {eventTitle}</p>
                        <label htmlFor={`tn-${itemId}`} className="text-xs font-semibold">Friend&apos;s full name</label>
                        <input id={`tn-${itemId}`} value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="off"
                            className="w-full mt-1 mb-3 rounded-xl border border-border px-3 py-2.5 text-base bg-white" />
                        <label htmlFor={`te-${itemId}`} className="text-xs font-semibold">Friend&apos;s email</label>
                        <input id={`te-${itemId}`} type="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} autoComplete="off"
                            className="w-full mt-1 mb-3 rounded-xl border border-border px-3 py-2.5 text-base bg-white" />
                        <div className="rounded-xl bg-warm-amber/10 text-warm-amberText text-xs p-3 mb-4">
                            Your QR code for this ticket stops working as soon as you send it.
                            {cutoffText ? <> If it isn&apos;t claimed by {cutoffText} (UK time), it comes back to you.</> : null}
                            {' '}You can cancel until it&apos;s claimed.
                        </div>
                        {error && <p role="alert" className="text-sm text-warm-red mb-3">{error}</p>}
                        <div className="flex gap-2">
                            <button type="button" onClick={() => setOpen(false)} className="flex-1 rounded-full border border-border py-2.5 text-sm font-semibold">Back</button>
                            <button type="submit" disabled={loading} className="flex-1 rounded-full bg-accent text-white py-2.5 text-sm font-semibold disabled:opacity-60">
                                {loading ? 'Sending…' : 'Send ticket'}
                            </button>
                        </div>
                        <p className="text-[11px] text-muted text-center mt-3">Sending is free. Tickets can&apos;t be sold on Hexlura.</p>
                    </form>
                )}
            </div>
        </div>
    )
}

/** Take a sent ticket back before it's claimed. */
export function CancelTransferButton({ transferId }: { transferId: string }) {
    const router = useRouter()
    const [confirming, setConfirming] = useState(false)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')

    async function cancel() {
        setLoading(true)
        setError('')
        try {
            const res = await fetch('/api/transfers/cancel', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ transfer_id: transferId }),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) { setError(data.error || 'Something went wrong.'); setLoading(false); return }
            router.refresh()
        } catch {
            setError('Something went wrong.')
            setLoading(false)
        }
    }

    if (!confirming) return <button type="button" onClick={() => setConfirming(true)} className={greyBtn}>Cancel</button>
    return (
        <div className="flex flex-col items-end gap-1">
            <div className="flex gap-2">
                <button type="button" onClick={() => setConfirming(false)} className={greyBtn}>Keep it sent</button>
                <button type="button" onClick={cancel} disabled={loading} className={outlineBtn}>{loading ? 'Cancelling…' : 'Take it back'}</button>
            </div>
            {error && <p role="alert" className="text-xs text-warm-red">{error}</p>}
        </div>
    )
}
