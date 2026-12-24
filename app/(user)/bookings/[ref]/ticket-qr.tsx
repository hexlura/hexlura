'use client'

import { useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'

// HX-01: the ticket's QR on screen, so it can be scanned at the door from the phone.
// Same value as the PDF ticket. Hidden behind a tap so the page stays short with many tickets.
export default function TicketQR({ value, label, checkedIn, startOpen }: {
    value: string; label: string; checkedIn?: boolean; startOpen?: boolean
}) {
    const [open, setOpen] = useState(!!startOpen)
    return (
        <div className="w-full">
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                aria-expanded={open}
                className="px-4 py-2 rounded-full border border-text text-text text-xs font-semibold hover:bg-background transition whitespace-nowrap"
            >
                {open ? 'Hide QR' : 'Show QR'}
            </button>
            {open && (
                <div className="mt-3 flex flex-col items-center text-center">
                    <div className="bg-white p-4 rounded-xl border border-border">
                        <QRCodeSVG value={value} size={220} level="M" marginSize={1} aria-label={`QR code for ${label}`} />
                    </div>
                    <p className="text-[11px] text-muted mt-2 font-mono break-all">{value.slice(0, 8).toUpperCase()}</p>
                    {checkedIn ? (
                        <p className="text-xs font-semibold text-warm-green mt-1">Already checked in</p>
                    ) : (
                        <p className="text-xs text-muted mt-1">Show this at the door. Turn your screen brightness up.</p>
                    )}
                </div>
            )}
        </div>
    )
}
