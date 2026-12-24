import Link from 'next/link'
import type { Metadata } from 'next'
import { getStaticPageMetadata } from '@/lib/seo'
import { getFeeConfig, calculateBookingFeePerTicket, formatPence } from '@/lib/fees'

// HX-41: "How Hexlura fees work". Every number comes from the live admin settings
// (platform_settings via getFeeConfig), so this page changes when the admin changes the fees.
export const revalidate = 300

export async function generateMetadata(): Promise<Metadata> {
    return getStaticPageMetadata('/fees')
}

const EXAMPLE_PRICES = [500, 1000, 2000, 5000, 10000]

export default async function FeesPage() {
    const fee = await getFeeConfig()
    const hasBookingFee = fee.percent > 0 || fee.minPence > 0
    const hasOrderFee = fee.processingFeePence > 0
    const pct = Number.isInteger(fee.percent) ? String(fee.percent) : fee.percent.toFixed(2).replace(/0+$/, '')

    const card = 'bg-card rounded-2xl border border-border shadow-soft p-5'
    const h2 = 'font-heading text-2xl tracking-wide mb-3'

    return (
        <div className="max-w-3xl mx-auto px-6 lg:px-10 py-14">
            <h1 className="font-heading text-5xl tracking-wide mb-3">HOW HEXLURA FEES WORK</h1>
            <p className="text-muted mb-10">
                Organisers keep 100% of their ticket price. The buyer pays a small fee on top, and the full price
                is shown on the event page and at checkout before you pay.
            </p>

            <section className="mb-10">
                <h2 className={h2}>WHAT BUYERS PAY</h2>
                <div className={`${card} space-y-3 text-sm`}>
                    {hasBookingFee ? (
                        <p>
                            <span className="font-semibold">Booking fee per ticket:</span> {pct}% of the ticket price,
                            at least {formatPence(fee.minPence)} and at most {formatPence(fee.maxPence)} per ticket.
                        </p>
                    ) : (
                        <p><span className="font-semibold">Booking fee per ticket:</span> none at the moment.</p>
                    )}
                    {hasOrderFee ? (
                        <p>
                            <span className="font-semibold">Order processing fee:</span> {formatPence(fee.processingFeePence)} per order,
                            however many tickets are in it.
                        </p>
                    ) : (
                        <p><span className="font-semibold">Order processing fee:</span> none at the moment.</p>
                    )}
                    <p><span className="font-semibold">Free tickets:</span> no fee at all.</p>
                    <p className="text-muted">
                        Some organisers have their own agreed fees, and some events have no fee. The price on the event
                        page and the total at checkout are always the amount you pay.
                    </p>
                </div>
            </section>

            {hasBookingFee && (
                <section className="mb-10">
                    <h2 className={h2}>EXAMPLES (ONE TICKET)</h2>
                    <div className="bg-card rounded-2xl border border-border shadow-soft overflow-hidden">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left text-muted border-b border-border">
                                    <th className="px-3 sm:px-5 py-3 font-semibold">Ticket price</th>
                                    <th className="px-3 sm:px-5 py-3 font-semibold">Booking fee</th>
                                    {hasOrderFee && <th className="px-3 sm:px-5 py-3 font-semibold">Order fee</th>}
                                    <th className="px-3 sm:px-5 py-3 font-semibold">You pay</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {EXAMPLE_PRICES.map(p => {
                                    const bf = calculateBookingFeePerTicket(p, fee)
                                    return (
                                        <tr key={p}>
                                            <td className="px-3 sm:px-5 py-3 whitespace-nowrap">{formatPence(p)}</td>
                                            <td className="px-3 sm:px-5 py-3 whitespace-nowrap">{formatPence(bf)}</td>
                                            {hasOrderFee && <td className="px-3 sm:px-5 py-3 whitespace-nowrap">{formatPence(fee.processingFeePence)}</td>}
                                            <td className="px-3 sm:px-5 py-3 font-semibold">{formatPence(p + bf + fee.processingFeePence)}</td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            <section className="mb-10">
                <h2 className={h2}>WHAT ORGANISERS RECEIVE</h2>
                <div className={`${card} text-sm space-y-3`}>
                    <p>Their full ticket price. Hexlura&apos;s fee is paid by the buyer on top of it.</p>
                    <p className="text-muted">If an organiser works with promoters, the promoter&apos;s agreed commission comes out of the ticket money.</p>
                </div>
            </section>

            <section className="mb-10">
                <h2 className={h2}>REFUNDS</h2>
                <div className={`${card} text-sm space-y-3`}>
                    <p>Refunds cover the ticket price only. The booking fee and the order processing fee are non-refundable in all cases, including when an event is cancelled.</p>
                    <p className="text-muted">
                        Whether you can get a refund if you can no longer attend depends on the event&apos;s own refund policy. See the{' '}
                        <Link href="/refund-policy" className="text-accent underline">refund policy</Link> for details.
                    </p>
                </div>
            </section>

            <p className="text-sm text-muted">
                Questions? <Link href="/contact" className="text-accent underline">Contact us</Link>.
            </p>
        </div>
    )
}
