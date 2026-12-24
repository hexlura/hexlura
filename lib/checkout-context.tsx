'use client'

import { createContext, useContext, useState, ReactNode } from 'react'
import { calculateBookingFeePerTicket, allocateFee } from '@/lib/fees'
import { useFeeConfig } from '@/lib/use-fee-config'

interface CheckoutItem {
    ticket_type_id: string
    ticket_name: string
    quantity: number
    price_pence: number
}

interface AttendeeDetails {
    full_name: string
    email: string
    phone: string
}

interface PromoDiscount {
    code: string
    code_id: string
    discount_pence: number
    discount_type: 'percent' | 'fixed'
    discount_value: number
}

interface CheckoutState {
    eventId: string
    eventTitle: string
    eventDate: string
    eventTime: string
    venueName: string
    items: CheckoutItem[]
    attendeeDetails: AttendeeDetails
    /** Opt-in only — never follow the organiser on the buyer's behalf without this */
    followOrganiser: boolean
    /** HX-51: optional "How did you hear about us?" answer ('' = not answered) */
    heardFrom: string
    promo: PromoDiscount | null
    clientSecret: string | null
    paymentIntentId: string | null
    connectedAccountId: string | null
    // Fingerprint of (eventId, items, promo code) the current clientSecret was created
    // for, so StepPayment can reuse the PaymentIntent across remounts instead of
    // requesting a new one (and burning rate-limit budget) each time.
    paymentIntentCartKey: string | null
    /**
     * What the server actually asked Stripe to charge for the current PaymentIntent (null until
     * one exists, or for a PaymentIntent reused from before this field existed). The payment
     * step shows this, so the buyer always sees the amount they will be charged even if the
     * organiser's fees changed while they were checking out.
     */
    chargedTotalPence: number | null
    chargedFeePence: number | null
    step: number
}

interface CheckoutContextType {
    state: CheckoutState
    setItems: (items: CheckoutItem[]) => void
    setEventInfo: (info: { eventId: string; eventTitle: string; eventDate: string; eventTime: string; venueName: string }) => void
    setAttendeeDetails: (details: AttendeeDetails) => void
    setFollowOrganiser: (follow: boolean) => void
    setHeardFrom: (value: string) => void
    setPromo: (promo: PromoDiscount | null) => void
    setPaymentInfo: (
        clientSecret: string,
        paymentIntentId: string,
        connectedAccountId: string | null,
        cartKey: string,
        charged?: { totalPence: number; feePence: number } | null,
    ) => void
    setStep: (step: number) => void
    ticketSubtotalPence: number
    discountPence: number
    bookingFeePence: number
    /** All-in total per line item, aligned with state.items: price × qty + booking fee + share of the order fee */
    lineTotalsPence: number[]
    processingFeePence: number
    totalPence: number
    /** True when a promo code covers the whole ticket subtotal: the order is free and no fees are charged */
    feesWaived: boolean
    /** False until this event's fee settings have loaded; totals must not be shown before then (DEV-25) */
    feesReady: boolean
}

const CheckoutContext = createContext<CheckoutContextType | null>(null)

export function CheckoutProvider({ children }: { children: ReactNode }) {
    const [state, setState] = useState<CheckoutState>({
        eventId: '',
        eventTitle: '',
        eventDate: '',
        eventTime: '',
        venueName: '',
        items: [],
        attendeeDetails: { full_name: '', email: '', phone: '' },
        followOrganiser: false,
        heardFrom: '',
        promo: null,
        clientSecret: null,
        paymentIntentId: null,
        connectedAccountId: null,
        paymentIntentCartKey: null,
        chargedTotalPence: null,
        chargedFeePence: null,
        step: 1,
    })

    const { config: feeConfig, ready: feesReady } = useFeeConfig(state.eventId || undefined)

    const ticketSubtotalPence = state.items.reduce(
        (sum, item) => sum + item.price_pence * item.quantity,
        0
    )

    const discountPence = state.promo?.discount_pence || 0

    // DEV-38: mirror the server (create-intent). When the discount covers the whole ticket
    // subtotal the order is booked free and neither fee is charged, so the summary must not
    // show fees that the buyer will not pay.
    const feesWaived = ticketSubtotalPence > 0 && ticketSubtotalPence - discountPence <= 0

    const lineBookingFees = state.items.map((item) =>
        feesWaived ? 0 : calculateBookingFeePerTicket(item.price_pence, feeConfig) * item.quantity
    )
    const bookingFeePence = lineBookingFees.reduce((sum, fee) => sum + fee, 0)

    const processingFeePence = ticketSubtotalPence > 0 && !feesWaived ? feeConfig.processingFeePence : 0

    const lineBases = state.items.map((item) => item.price_pence * item.quantity)
    const lineProcessingShares = allocateFee(lineBases, processingFeePence)
    const lineTotalsPence = state.items.map(
        (item, i) =>
            lineBases[i] +
            lineBookingFees[i] +
            lineProcessingShares[i]
    )

    // Never below zero: the server caps the discount at the ticket subtotal too
    const totalPence = Math.max(0, ticketSubtotalPence - discountPence + bookingFeePence + processingFeePence)

    return (
        <CheckoutContext.Provider
            value={{
                state,
                setItems: (items) => setState((s) => ({ ...s, items })),
                setEventInfo: (info) => setState((s) => ({ ...s, ...info })),
                setAttendeeDetails: (attendeeDetails) => setState((s) => ({ ...s, attendeeDetails })),
                setFollowOrganiser: (followOrganiser) => setState((s) => ({ ...s, followOrganiser })),
                setHeardFrom: (heardFrom) => setState((s) => ({ ...s, heardFrom })),
                setPromo: (promo) => setState((s) => ({ ...s, promo })),
                setPaymentInfo: (clientSecret, paymentIntentId, connectedAccountId, cartKey, charged) =>
                    setState((s) => ({
                        ...s,
                        clientSecret,
                        paymentIntentId,
                        connectedAccountId,
                        paymentIntentCartKey: cartKey,
                        chargedTotalPence: charged?.totalPence ?? null,
                        chargedFeePence: charged?.feePence ?? null,
                    })),
                setStep: (step) => setState((s) => ({ ...s, step })),
                ticketSubtotalPence,
                discountPence,
                bookingFeePence,
                lineTotalsPence,
                processingFeePence,
                totalPence,
                feesWaived,
                feesReady,
            }}
        >
            {children}
        </CheckoutContext.Provider>
    )
}

export function useCheckout() {
    const ctx = useContext(CheckoutContext)
    if (!ctx) throw new Error('useCheckout must be used within CheckoutProvider')
    return ctx
}
