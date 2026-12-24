'use client'

import { useState, useEffect } from 'react'
import { loadStripe } from '@stripe/stripe-js'
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js'
import { useCheckout } from '@/lib/checkout-context'
import { formatPence } from '@/lib/fees'
import OrderSummary from './order-summary'

// Direct-charge PaymentIntents (fully fee-exempt Connect organisers) live on the
// connected account, not the platform — Stripe.js must be scoped to that account
// to find/confirm their client_secret. Cached per account id so we don't reload
// Stripe.js on every render; undefined (no connected account) reuses the same
// cache key as the default platform-scoped instance.
const stripePromiseCache = new Map<string, ReturnType<typeof loadStripe>>()
function getStripePromise(connectedAccountId: string | null) {
    const key = connectedAccountId || '__platform__'
    if (!stripePromiseCache.has(key)) {
        stripePromiseCache.set(
            key,
            loadStripe(
                process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!,
                connectedAccountId ? { stripeAccount: connectedAccountId } : undefined
            )
        )
    }
    return stripePromiseCache.get(key)!
}

function PaymentForm() {
    const stripe = useStripe()
    const elements = useElements()
    const { totalPence: estimatedTotalPence, state } = useCheckout()
    // The amount Stripe will actually charge (see CheckoutState.chargedTotalPence)
    const totalPence = state.chargedTotalPence ?? estimatedTotalPence
    const [error, setError] = useState('')
    const [loading, setLoading] = useState(false)
    const [agreed, setAgreed] = useState(false)

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault()
        if (!stripe || !elements || !agreed) return

        setError('')
        setLoading(true)

        const { error: submitError } = await stripe.confirmPayment({
            elements,
            confirmParams: {
                return_url: `${window.location.origin}/checkout/success`,
            },
        })

        if (submitError) {
            setError(submitError.message || 'Payment failed. Please try again.')
            setLoading(false)
        }
    }

    return (
        <form onSubmit={handleSubmit} className="space-y-6">
            <PaymentElement options={{
                layout: {
                    type: 'accordion',
                    defaultCollapsed: false,
                    radios: false,
                    spacedAccordionItems: false
                },
                wallets: {
                    applePay: 'auto',
                    googlePay: 'auto'
                },
                defaultValues: {
                    billingDetails: {
                        name: state.attendeeDetails.full_name || undefined,
                        email: state.attendeeDetails.email || undefined,
                        phone: state.attendeeDetails.phone || undefined,
                    },
                },
            }} />

            <label className="flex items-start gap-3 cursor-pointer">
                <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-border accent-[#E63950]"
                />
                <span className="text-sm text-muted">
                    I agree to the{' '}
                    <a href="/terms" className="text-accent font-semibold hover:underline">Terms of Service</a> and{' '}
                    <a href="/refund-policy" className="text-accent font-semibold hover:underline">Refund Policy</a>
                </span>
            </label>

            {error && (
                <p className="text-sm font-semibold text-accent bg-warm-red/10 rounded-lg px-3.5 py-2.5">{error}</p>
            )}

            <button
                type="submit"
                disabled={!stripe || !elements || loading || !agreed}
                className="w-full py-3.5 rounded-full bg-accent text-white font-semibold shadow-glow hover:brightness-110 transition disabled:opacity-50 disabled:shadow-none disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
                {loading && (
                    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                )}
                {loading ? 'Processing...' : `Pay ${formatPence(totalPence)}`}
            </button>
        </form>
    )
}

// Identifies the priced cart a PaymentIntent was created for — event, ticket
// selections and promo code all affect the amount Stripe was asked to charge.
function cartKeyFor(state: { eventId: string; items: { ticket_type_id: string; quantity: number }[]; promo: { code: string } | null; followOrganiser: boolean; heardFrom?: string }) {
    return JSON.stringify({
        eventId: state.eventId,
        items: state.items.map((i) => ({ id: i.ticket_type_id, qty: i.quantity })),
        promo: state.promo?.code || null,
        follow: state.followOrganiser,
        heard: state.heardFrom || '',
    })
}

export default function StepPayment() {
    const { state, setPaymentInfo, totalPence: estimatedTotalPence, bookingFeePence, processingFeePence } = useCheckout()
    // Show what the server will actually charge once the PaymentIntent exists
    const totalPence = state.chargedTotalPence ?? estimatedTotalPence
    const feePence = state.chargedFeePence ?? bookingFeePence + processingFeePence
    const totalChanged = state.chargedTotalPence !== null && state.chargedTotalPence !== estimatedTotalPence
    const [loading, setLoading] = useState(!(state.clientSecret && state.paymentIntentCartKey === cartKeyFor(state)))
    const [error, setError] = useState('')

    useEffect(() => {
        async function createIntent() {
            // Reuse an already-created PaymentIntent for the same cart instead of asking
            // Stripe — and the checkout rate limiter — for a new one on every remount.
            if (state.clientSecret && state.paymentIntentCartKey === cartKeyFor(state)) {
                setLoading(false)
                return
            }
            try {
                // Pull the promoter referral code stamped by /events/[slug] when ?ref= is on the URL
                const refCookie = typeof document !== 'undefined'
                    ? document.cookie.split('; ').find(r => r.startsWith('hex_ref='))
                    : undefined
                const promoterCode = refCookie
                    ? decodeURIComponent(refCookie.slice('hex_ref='.length))
                    : undefined

                const res = await fetch('/api/checkout/create-intent', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        event_id: state.eventId,
                        items: state.items.map((i) => ({
                            ticket_type_id: i.ticket_type_id,
                            quantity: i.quantity,
                        })),
                        promo_code: state.promo?.code || undefined,
                        attendee_details: state.attendeeDetails,
                        promoter_code: promoterCode,
                        follow_organiser: state.followOrganiser,
                        heard_from: state.heardFrom || undefined,
                    }),
                })

                const data = await res.json()

                if (!res.ok) {
                    setError(data.error || 'Failed to create payment')
                    setLoading(false)
                    return
                }

                // Free booking — skip Stripe, go straight to success
                if (data.free && data.booking_ref) {
                    window.location.href = `/checkout/success?booking_ref=${data.booking_ref}`
                    return
                }

                const charged = typeof data.amount_pence === 'number' && typeof data.fee_pence === 'number'
                    ? { totalPence: data.amount_pence as number, feePence: data.fee_pence as number }
                    : null
                setPaymentInfo(data.client_secret, data.payment_intent_id, data.connected_account_id || null, cartKeyFor(state), charged)
            } catch {
                setError('Network error. Please try again.')
            }
            setLoading(false)
        }

        createIntent()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    if (loading) {
        return (
            <div className="text-center py-12">
                <div className="animate-spin h-8 w-8 border-2 border-accent border-t-transparent rounded-full mx-auto" />
                <p className="text-muted mt-4">Preparing payment...</p>
            </div>
        )
    }

    if (error) {
        return (
            <div className="text-center py-12 space-y-4">
                <p className="text-accent font-semibold">{error}</p>
                <a href="/events" className="text-sm text-accent font-semibold hover:underline">Browse events</a>
            </div>
        )
    }

    return (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 pb-16">
            <div className="bg-card rounded-2xl border border-border shadow-soft p-6 space-y-6 self-start">
                <h2 className="font-heading text-2xl tracking-wide">PAYMENT</h2>

                {/* Locked summary */}
                <div className="bg-background border border-border rounded-xl p-4 text-sm space-y-1">
                    <div className="flex justify-between font-semibold text-base">
                        <span>Total</span>
                        <span className="font-heading text-xl">{formatPence(totalPence)}</span>
                    </div>
                    {feePence > 0 && (
                        <p className="text-xs text-muted text-right">incl. {formatPence(feePence)} fee</p>
                    )}
                    {totalChanged && (
                        <p className="text-xs text-warm-amberText text-right">
                            Your total was updated to the current price. This is the amount you&apos;ll pay.
                        </p>
                    )}
                </div>

                {state.clientSecret && (
                    <Elements
                        stripe={getStripePromise(state.connectedAccountId)}
                        options={{
                            clientSecret: state.clientSecret,
                            appearance: {
                                theme: 'stripe',
                                variables: {
                                    colorPrimary: '#E63950',
                                    colorBackground: '#FFFFFF',
                                    colorText: '#1A0E0C',
                                    colorTextSecondary: '#6B5D56',
                                    colorDanger: '#E63950',
                                    borderRadius: '8px',
                                },
                            },
                        }}
                    >
                        <PaymentForm />
                    </Elements>
                )}
            </div>

            <div>
                <OrderSummary />
            </div>
        </div>
    )
}
