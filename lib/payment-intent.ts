// Free (£0) checkouts are stored with a placeholder payment id `free-<uuid>`
// (app/api/checkout/create-intent), not a real Stripe PaymentIntent. Code that
// asks Stripe about a booking, or decides whether a booking was paid, must only
// treat real `pi_...` ids as payments.
export function isStripePaymentIntent(id: string | null | undefined): id is string {
    return typeof id === 'string' && id.startsWith('pi_')
}

// A booking where nothing was paid: no money, and no real Stripe payment behind it.
export function isFreeBooking(b: { total_pence: number | null; stripe_payment_intent_id: string | null }): boolean {
    return (b.total_pence ?? 0) <= 0 && !isStripePaymentIntent(b.stripe_payment_intent_id)
}
