'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
    calculateBookingFeePerTicket,
    formatPence,
    hasCustomBookingFee,
    hasCustomProcessingFee,
    resolveFeeConfig,
    validateOrganiserFeeSettings,
    type FeeConfig,
    type FeeMode,
    type OrganiserFeeRules,
    type OrganiserFeeSettingsInput,
} from '@/lib/fees'

interface Props {
    organiserId: string
    platformFees: FeeConfig
    /** null when the current settings couldn't be loaded — editing is disabled then */
    feeRules: OrganiserFeeRules | null
    /** Organiser takes card payments through their own connected Stripe account */
    connectReady: boolean
    onSaved: (msg: string) => void
}

const SAMPLE_PRICES = [500, 1000, 2500, 5000]

/** "0.70" / "5" / "£1.20" → pence; null when not a valid amount with at most 2 decimals */
function poundsToPence(v: string): number | null {
    const t = v.trim().replace(/^£/, '')
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
    return Math.round(parseFloat(t) * 100)
}
const penceToPounds = (p: number) => (p / 100).toFixed(2)

function percentLabel(p: number) {
    return `${Number.isInteger(p) ? p : p.toFixed(2).replace(/0$/, '')}%`
}

export function FeeSettingsCard({ organiserId, platformFees, feeRules, connectReady, onSaved }: Props) {
    const router = useRouter()
    const o = feeRules?.override ?? null

    const initial = useMemo(() => ({
        bookingMode: (feeRules?.bookingFeeExempt ? 'waived' : hasCustomBookingFee(o) ? 'custom' : 'default') as FeeMode,
        percent: hasCustomBookingFee(o) ? String(o.bookingFeePercent) : String(platformFees.percent),
        min: penceToPounds(hasCustomBookingFee(o) ? o.bookingFeeMinPence : platformFees.minPence),
        max: penceToPounds(hasCustomBookingFee(o) ? o.bookingFeeMaxPence : platformFees.maxPence),
        processingMode: (feeRules?.processingFeeExempt ? 'waived' : hasCustomProcessingFee(o) ? 'custom' : 'default') as FeeMode,
        processing: penceToPounds(hasCustomProcessingFee(o) ? o.processingFeePence : platformFees.processingFeePence),
    }), [feeRules, o, platformFees])

    const [bookingMode, setBookingMode] = useState<FeeMode>(initial.bookingMode)
    const [percent, setPercent] = useState(initial.percent)
    const [min, setMin] = useState(initial.min)
    const [max, setMax] = useState(initial.max)
    const [processingMode, setProcessingMode] = useState<FeeMode>(initial.processingMode)
    const [processing, setProcessing] = useState(initial.processing)
    const [saving, setSaving] = useState(false)
    const [serverError, setServerError] = useState<string | null>(null)

    // What would be sent, plus any problem with it
    const { input, error } = useMemo(() => {
        const minPence = poundsToPence(min)
        const maxPence = poundsToPence(max)
        const pct = percent.trim() === '' ? NaN : Number(percent)
        const procPence = poundsToPence(processing)
        const input: OrganiserFeeSettingsInput = {
            booking: bookingMode === 'custom'
                ? { mode: 'custom', percent: pct, minPence: minPence ?? NaN, maxPence: maxPence ?? NaN }
                : { mode: bookingMode },
            processing: processingMode === 'custom'
                ? { mode: 'custom', pence: procPence ?? NaN }
                : { mode: processingMode },
        }
        if (bookingMode === 'custom' && (minPence === null || maxPence === null)) {
            return { input, error: 'Enter the minimum and maximum per ticket in pounds, e.g. 0.70' }
        }
        if (processingMode === 'custom' && procPence === null) {
            return { input, error: 'Enter the order processing fee in pounds, e.g. 0.49' }
        }
        return { input, error: validateOrganiserFeeSettings(input) }
    }, [bookingMode, percent, min, max, processingMode, processing])

    // The config buyers would be charged with these settings (same rule as checkout)
    const preview: FeeConfig | null = error ? null : resolveFeeConfig(platformFees, {
        bookingFeeExempt: bookingMode === 'waived',
        processingFeeExempt: processingMode === 'waived',
        override: {
            bookingFeePercent: input.booking.mode === 'custom' ? input.booking.percent ?? null : null,
            bookingFeeMinPence: input.booking.mode === 'custom' ? input.booking.minPence ?? null : null,
            bookingFeeMaxPence: input.booking.mode === 'custom' ? input.booking.maxPence ?? null : null,
            processingFeePence: input.processing.mode === 'custom' ? input.processing.pence ?? null : null,
        },
    })

    const dirty =
        bookingMode !== initial.bookingMode ||
        processingMode !== initial.processingMode ||
        (bookingMode === 'custom' && (percent !== initial.percent || min !== initial.min || max !== initial.max)) ||
        (processingMode === 'custom' && processing !== initial.processing)

    function reset() {
        setBookingMode(initial.bookingMode)
        setPercent(initial.percent)
        setMin(initial.min)
        setMax(initial.max)
        setProcessingMode(initial.processingMode)
        setProcessing(initial.processing)
        setServerError(null)
    }

    async function save() {
        if (error || !dirty) return
        setSaving(true)
        setServerError(null)
        try {
            const res = await fetch(`/api/admin/organisers/${organiserId}/fees`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            })
            const data = await res.json().catch(() => null) as { error?: string } | null
            if (!res.ok) {
                setServerError(data?.error || 'Could not save — try again')
            } else {
                onSaved('Fees updated — new orders use them from now on')
                router.refresh()
            }
        } catch {
            setServerError('Could not save — try again')
        }
        setSaving(false)
    }

    const defaultBooking = `${percentLabel(platformFees.percent)} per ticket (min ${formatPence(platformFees.minPence)}, max ${formatPence(platformFees.maxPence)})`
    const defaultProcessing = `${formatPence(platformFees.processingFeePence)} per order`

    const bothWaived = bookingMode === 'waived' && processingMode === 'waived'

    if (!feeRules) {
        return (
            <div className="bg-card shadow-card rounded-2xl p-6 mt-6">
                <h2 className="font-heading text-xl text-text mb-2">Fees for this organiser</h2>
                <p className="text-sm text-accent">Couldn&apos;t load this organiser&apos;s fees. Refresh the page to try again.</p>
            </div>
        )
    }

    return (
        <div className="bg-card shadow-card rounded-2xl p-6 mt-6">
            <h2 className="font-heading text-xl text-text mb-2">Fees for this organiser</h2>
            <p className="text-xs text-muted mb-4">
                Buyers of this organiser&apos;s events pay these fees on top of the ticket price. Standard means the
                platform fees from Settings ({defaultBooking} + {defaultProcessing}), and follows any change made there.
                Changes apply to new orders only; existing bookings keep the fees they were charged.
            </p>

            {/* Booking fee */}
            <fieldset className="border-t border-border pt-4">
                <legend className="text-sm text-text font-medium">Booking fee (per ticket)</legend>
                <ModePicker
                    name="booking-mode"
                    value={bookingMode}
                    onChange={setBookingMode}
                    labels={{ default: 'Standard', waived: 'No booking fee', custom: 'Custom' }}
                />
                {bookingMode === 'default' && <p className="text-xs text-muted mt-2">{defaultBooking}</p>}
                {bookingMode === 'waived' && <p className="text-xs text-muted mt-2">Buyers aren&apos;t charged a booking fee.</p>}
                {bookingMode === 'custom' && (
                    <div className="grid grid-cols-3 gap-3 mt-3">
                        <NumberField label="Percent of ticket price" suffix="%" value={percent} onChange={setPercent} inputMode="decimal" />
                        <NumberField label="Minimum per ticket" prefix="£" value={min} onChange={setMin} inputMode="decimal" />
                        <NumberField label="Maximum per ticket" prefix="£" value={max} onChange={setMax} inputMode="decimal" />
                    </div>
                )}
            </fieldset>

            {/* Order processing fee */}
            <fieldset className="border-t border-border pt-4 mt-4">
                <legend className="text-sm text-text font-medium">Order processing fee (per order)</legend>
                <ModePicker
                    name="processing-mode"
                    value={processingMode}
                    onChange={setProcessingMode}
                    labels={{ default: 'Standard', waived: 'No processing fee', custom: 'Custom' }}
                />
                {processingMode === 'default' && <p className="text-xs text-muted mt-2">{defaultProcessing}</p>}
                {processingMode === 'waived' && <p className="text-xs text-muted mt-2">Buyers aren&apos;t charged an order processing fee.</p>}
                {processingMode === 'custom' && (
                    <div className="grid grid-cols-3 gap-3 mt-3">
                        <NumberField label="Per order" prefix="£" value={processing} onChange={setProcessing} inputMode="decimal" />
                    </div>
                )}
            </fieldset>

            {/* What a buyer would pay */}
            <div className="border-t border-border pt-4 mt-4">
                <p className="text-sm text-text font-medium mb-2">What a buyer pays for one ticket</p>
                {preview ? (
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-xs text-muted text-left">
                                <th className="font-normal pb-1">Ticket price</th>
                                <th className="font-normal pb-1">Fees</th>
                                <th className="font-normal pb-1">Buyer pays</th>
                            </tr>
                        </thead>
                        <tbody>
                            {SAMPLE_PRICES.map(p => {
                                const fee = calculateBookingFeePerTicket(p, preview) + preview.processingFeePence
                                return (
                                    <tr key={p} className="border-t border-border">
                                        <td className="py-1">{formatPence(p)}</td>
                                        <td className="py-1">{formatPence(fee)}</td>
                                        <td className="py-1 font-medium">{formatPence(p + fee)}</td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                ) : (
                    <p className="text-xs text-accent">{error}</p>
                )}
            </div>

            {connectReady && (
                <p className="text-xs text-muted mt-4">
                    {bothWaived
                        ? 'With both fees off, card payments go straight to this organiser’s Stripe account, and Stripe’s own card fee comes out of their account.'
                        : 'While any fee is charged, the platform pays Stripe’s own card fee on this organiser’s sales — keep the fees high enough to cover it.'}
                </p>
            )}

            {serverError && <p className="text-xs text-accent mt-3">{serverError}</p>}

            <div className="flex gap-2 mt-4">
                <button
                    onClick={save}
                    disabled={!dirty || !!error || saving}
                    className="text-sm font-semibold bg-accent text-white rounded-xl px-4 py-2 disabled:opacity-40"
                >
                    {saving ? 'Saving…' : 'Save fees'}
                </button>
                {dirty && (
                    <button onClick={reset} disabled={saving} className="text-sm font-semibold border border-border rounded-xl px-4 py-2">
                        Cancel
                    </button>
                )}
            </div>
        </div>
    )
}

function ModePicker({ name, value, onChange, labels }: {
    name: string
    value: FeeMode
    onChange: (m: FeeMode) => void
    labels: Record<FeeMode, string>
}) {
    const modes: FeeMode[] = ['default', 'waived', 'custom']
    return (
        <div role="radiogroup" aria-label={name} className="inline-flex mt-2 rounded-xl border border-border overflow-hidden">
            {modes.map(m => (
                <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={value === m}
                    onClick={() => onChange(m)}
                    className={`text-xs font-semibold px-3 py-1.5 ${value === m ? 'bg-accent text-white' : 'bg-card text-text hover:bg-background'}`}
                >
                    {labels[m]}
                </button>
            ))}
        </div>
    )
}

function NumberField({ label, value, onChange, prefix, suffix, inputMode }: {
    label: string
    value: string
    onChange: (v: string) => void
    prefix?: string
    suffix?: string
    inputMode: 'decimal'
}) {
    return (
        <label className="block">
            <span className="text-xs text-muted">{label}</span>
            <span className="mt-1 flex items-center rounded-lg border border-border bg-background px-2">
                {prefix && <span className="text-sm text-muted mr-1">{prefix}</span>}
                <input
                    type="text"
                    inputMode={inputMode}
                    value={value}
                    onChange={e => onChange(e.target.value)}
                    className="w-full bg-transparent py-1.5 text-sm outline-none"
                />
                {suffix && <span className="text-sm text-muted ml-1">{suffix}</span>}
            </span>
        </label>
    )
}
