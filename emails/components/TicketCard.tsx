import React from 'react'
import { fonts } from './kit'
import type { EmailTicket } from '../../lib/tickets/emailTickets'

const bg = '#1A0E2E'
const soft = '#A99BB8'

const perforation = [
    'radial-gradient(circle at 50% 0, #FFFFFF 8.5px, transparent 9px)',
    'radial-gradient(circle at 50% 100%, #FFFFFF 8.5px, transparent 9px)',
    'linear-gradient(#4A3A66 6px, transparent 6px)',
].join(',')

function accentFor(name: string) {
    if (/vip/i.test(name)) return '#E8B83A'
    if (/child|kid/i.test(name)) return '#3FCB98'
    return '#FF7A3D'
}

/** Narrow screens: less padding and a smaller stub, so the ticket stays side by side. */
export const ticketStyles = `@media only screen and (max-width:480px){
.hx-content{padding-left:14px !important;padding-right:14px !important}
.hx-stub{width:116px !important;padding-left:0 !important;padding-right:8px !important}
.hx-qr{width:96px !important;height:96px !important}
.hx-title{font-size:25px !important;line-height:28px !important}
}`

// The ticket column is narrow on a phone, so keep each line short enough not to wrap
const shortDate = (d: string) =>
    d.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*day\b,?/, '$1').replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]+/, '$1')
const shortTime = (t: string) => t.replace(/\s*UK Time$/, '').replace(/\b0(\d:)/g, '$1').replace(' - ', '\u2013')

function Info({ k, v }: { k: string; v: string }) {
    return (
        <div style={{ marginTop: '10px' }}>
            <div style={{ fontFamily: fonts.body, fontSize: '8px', fontWeight: 700, letterSpacing: '2px', color: soft }}>{k}</div>
            <div style={{ fontFamily: fonts.body, fontSize: '13px', fontWeight: 700, lineHeight: '18px', color: '#FFFFFF' }}>{v}</div>
        </div>
    )
}

export default function TicketCard({ ticket, eventName, eventDate, eventTime, venueName, holderName, bookingRef }: {
    ticket: EmailTicket
    eventName: string
    eventDate: string
    eventTime: string
    venueName: string
    holderName: string
    bookingRef: string
}) {
    const accent = accentFor(ticket.ticketName)

    return (
        <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ margin: '16px 0', backgroundColor: bg, borderRadius: '16px', borderCollapse: 'separate', borderSpacing: 0 }}>
            <tbody>
                <tr>
                    <td width="8" style={{ width: '8px', backgroundColor: accent, borderRadius: '16px 0 0 16px', fontSize: 0 }}>&nbsp;</td>
                    <td valign="top" style={{ padding: '14px 12px 16px 14px' }}>
                        <span style={{ fontFamily: fonts.body, fontSize: '9px', fontWeight: 700, letterSpacing: '2px', color: bg, backgroundColor: accent, borderRadius: '999px', padding: '3px 9px', textTransform: 'uppercase' }}>
                            {ticket.ticketName}
                        </span>
                        <div className="hx-title" style={{ fontFamily: fonts.heading, fontSize: '32px', lineHeight: '35px', letterSpacing: '1px', color: '#FFFFFF', marginTop: '10px' }}>
                            {eventName}
                        </div>
                        <Info k="DATE" v={shortDate(eventDate)} />
                        <Info k="TIME" v={shortTime(eventTime)} />
                        <Info k="VENUE" v={venueName} />
                        <Info k="NAME" v={holderName} />
                    </td>
                    {/* Tear line and notches are backgrounds, so they stretch with the ticket on any width */}
                    <td width="18" style={{ width: '18px', fontSize: 0, backgroundImage: perforation, backgroundRepeat: 'no-repeat, no-repeat, repeat-y', backgroundPosition: 'top center, bottom center, top center', backgroundSize: '18px 9px, 18px 9px, 2px 11px' }}>&nbsp;</td>
                    <td className="hx-stub" width="150" align="center" valign="middle" style={{ width: '150px', padding: '10px 12px 10px 8px', textAlign: 'center' }}>
                        <div style={{ display: 'inline-block', backgroundColor: '#FFFFFF', borderRadius: '10px', padding: '6px' }}>
                            <img className="hx-qr" src={`cid:${ticket.cid}`} width={118} height={118} alt={`QR code for ticket ${ticket.number}`} style={{ display: 'block' }} />
                        </div>
                        <div style={{ fontFamily: fonts.mono, fontSize: '9px', color: soft, marginTop: '8px' }}>{bookingRef}</div>
                        <div style={{ fontFamily: fonts.body, fontSize: '10px', fontWeight: 700, color: '#FFFFFF', marginTop: '3px' }}>
                            {ticket.number} of {ticket.total}
                        </div>
                        <div style={{ fontFamily: fonts.body, fontSize: '8px', fontWeight: 700, letterSpacing: '2px', color: accent, marginTop: '6px' }}>SCAN AT DOOR</div>
                    </td>
                </tr>
            </tbody>
        </table>
    )
}
