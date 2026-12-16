// Logo strips on the homepage and /business show how buyers pay, so they only show the
// payment methods checkout really offers: card through Stripe, Visa, Mastercard, Apple Pay
// and Google Pay. Other rows in the admin "trusted partners" list (e.g. Meta, Klarna,
// Onelink) are left out: they are not partners buyers pay through, and Klarna is not
// offered at checkout (DEV-15, NEW-2, NEW-7).
const OFFERED_PAYMENT_BRANDS = ['stripe', 'visa', 'mastercard', 'applepay', 'googlepay']

export function onlyOfferedPaymentLogos(
    rows: Array<{ name: string | null; image_url: string | null }> | null | undefined,
): Array<{ name: string; image_url: string }> {
    return (rows || []).filter(
        (p) =>
            !!p.image_url &&
            OFFERED_PAYMENT_BRANDS.some((b) => (p.name || '').toLowerCase().replace(/[^a-z]/g, '').includes(b)),
    ) as Array<{ name: string; image_url: string }>
}
