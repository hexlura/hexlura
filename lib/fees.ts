/**
 * Hexlura booking fee calculation.
 *
 * Fee is a percentage of the ticket price, clamped between the
 * configured min and max. Paid by the buyer on top of the ticket price.
 * Organiser receives 100% of their ticket price.
 *
 * Fee parameters are stored in the `platform_settings` table
 * and configurable via the admin dashboard. An admin can also give one
 * organiser its own fees (`organiser_fee_overrides`) or waive them
 * (`organiser_profiles.*_fee_exempt`) — see resolveFeeConfig().
 */

import { createServiceClient } from '@/lib/supabase/service'

export interface FeeConfig {
    /** Fee percentage (e.g. 5 means 5%) */
    percent: number
    /** Minimum fee per ticket in pence */
    minPence: number
    /** Maximum fee per ticket in pence */
    maxPence: number
    /** Flat order processing fee per order in pence */
    processingFeePence: number
}

export const DEFAULT_FEE_CONFIG: FeeConfig = {
    percent: 0,
    minPence: 0,
    maxPence: 0,
    processingFeePence: 0,
}

/**
 * Load fee config from the platform_settings table.
 * Falls back to DEFAULT_FEE_CONFIG if any value is missing.
 * Server-side only (uses service client).
 */
export async function getFeeConfig(): Promise<FeeConfig> {
    const supabase = createServiceClient()
    const { data } = await supabase
        .from('platform_settings')
        .select('key, value')
        .in('key', [
            'booking_fee_percent',
            'booking_fee_min_pence',
            'booking_fee_max_pence',
            'order_processing_fee_pence',
        ])

    const settings: Record<string, string> = {}
    if (data) {
        for (const row of data) {
            settings[row.key] = row.value
        }
    }

    return {
        percent: parseFloat(settings['booking_fee_percent']) || DEFAULT_FEE_CONFIG.percent,
        minPence: parseInt(settings['booking_fee_min_pence']) || DEFAULT_FEE_CONFIG.minPence,
        maxPence: parseInt(settings['booking_fee_max_pence']) || DEFAULT_FEE_CONFIG.maxPence,
        processingFeePence: settings['order_processing_fee_pence'] !== undefined
            ? parseInt(settings['order_processing_fee_pence'])
            : DEFAULT_FEE_CONFIG.processingFeePence,
    }
}

/**
 * An admin-set custom fee for one organiser (`organiser_fee_overrides`). Each part is optional:
 * the three booking-fee numbers are set together or not at all, and a null part means
 * "use the platform default". Waivers (organiser_profiles.*_fee_exempt) always win over this.
 */
export interface OrganiserFeeOverride {
    bookingFeePercent: number | null
    bookingFeeMinPence: number | null
    bookingFeeMaxPence: number | null
    processingFeePence: number | null
}

/** Everything that decides one organiser's fees on top of the platform defaults. */
export interface OrganiserFeeRules {
    bookingFeeExempt: boolean
    processingFeeExempt: boolean
    override: OrganiserFeeOverride | null
}

export const NO_ORGANISER_FEE_RULES: OrganiserFeeRules = {
    bookingFeeExempt: false,
    processingFeeExempt: false,
    override: null,
}

/** True when the override carries a complete custom booking fee. */
export function hasCustomBookingFee(o: OrganiserFeeOverride | null | undefined): o is OrganiserFeeOverride & {
    bookingFeePercent: number; bookingFeeMinPence: number; bookingFeeMaxPence: number
} {
    return !!o && o.bookingFeePercent !== null && o.bookingFeeMinPence !== null && o.bookingFeeMaxPence !== null
}

export function hasCustomProcessingFee(o: OrganiserFeeOverride | null | undefined): o is OrganiserFeeOverride & { processingFeePence: number } {
    return !!o && o.processingFeePence !== null
}

/**
 * The one place an organiser's effective fee config is worked out. Used by checkout (server,
 * source of truth), the fees endpoint, the event page and listing prices, so every figure a
 * buyer sees matches what they are charged. Order of precedence, per fee:
 *   waived  →  0
 *   custom  →  the admin-set value for this organiser
 *   neither →  the platform default from platform_settings
 */
export function resolveFeeConfig(platform: FeeConfig, rules: OrganiserFeeRules | null | undefined): FeeConfig {
    const r = rules ?? NO_ORGANISER_FEE_RULES
    const booking = r.bookingFeeExempt
        ? { percent: 0, minPence: 0, maxPence: 0 }
        : hasCustomBookingFee(r.override)
            ? { percent: r.override.bookingFeePercent, minPence: r.override.bookingFeeMinPence, maxPence: r.override.bookingFeeMaxPence }
            : { percent: platform.percent, minPence: platform.minPence, maxPence: platform.maxPence }
    const processingFeePence = r.processingFeeExempt
        ? 0
        : hasCustomProcessingFee(r.override)
            ? r.override.processingFeePence
            : platform.processingFeePence
    return { ...booking, processingFeePence }
}

/** Database row (organiser_fee_overrides) → OrganiserFeeOverride. numeric comes back as a string. */
export function overrideFromRow(row: {
    booking_fee_percent: number | string | null
    booking_fee_min_pence: number | null
    booking_fee_max_pence: number | null
    order_processing_fee_pence: number | null
} | null | undefined): OrganiserFeeOverride | null {
    if (!row) return null
    const pct = row.booking_fee_percent === null ? null : Number(row.booking_fee_percent)
    return {
        bookingFeePercent: pct !== null && Number.isFinite(pct) ? pct : null,
        bookingFeeMinPence: row.booking_fee_min_pence,
        bookingFeeMaxPence: row.booking_fee_max_pence,
        processingFeePence: row.order_processing_fee_pence,
    }
}

/** Limits for an admin-set custom fee. Mirrored by the CHECK constraints in migration 096. */
export const CUSTOM_FEE_LIMITS = {
    maxPercent: 50,
    maxPerTicketPence: 10000,
    maxProcessingPence: 1000,
} as const

export type FeeMode = 'default' | 'waived' | 'custom'

export interface OrganiserFeeSettingsInput {
    booking: { mode: FeeMode; percent?: number; minPence?: number; maxPence?: number }
    processing: { mode: FeeMode; pence?: number }
}

const isWholePence = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)

/**
 * Validates an admin's fee settings for one organiser. Returns an error sentence, or null when
 * valid. A custom fee must charge something: "no fee" is its own mode (the existing waiver),
 * because checkout's Stripe charge shape depends on the waiver flags.
 */
export function validateOrganiserFeeSettings(input: OrganiserFeeSettingsInput): string | null {
    const modes: FeeMode[] = ['default', 'waived', 'custom']
    if (!input || !input.booking || !input.processing) return 'Missing fee settings'
    if (!modes.includes(input.booking.mode) || !modes.includes(input.processing.mode)) return 'Unknown fee option'

    if (input.booking.mode === 'custom') {
        const { percent, minPence, maxPence } = input.booking
        if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'Enter a booking fee percentage'
        if (percent < 0 || percent > CUSTOM_FEE_LIMITS.maxPercent) return `Booking fee % must be between 0 and ${CUSTOM_FEE_LIMITS.maxPercent}`
        if (Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6) return 'Booking fee % can have at most 2 decimal places'
        if (!isWholePence(minPence) || minPence < 0 || minPence > CUSTOM_FEE_LIMITS.maxPerTicketPence) return 'Enter a valid minimum fee per ticket'
        if (!isWholePence(maxPence) || maxPence < 1 || maxPence > CUSTOM_FEE_LIMITS.maxPerTicketPence) return 'Enter a valid maximum fee per ticket'
        if (minPence > maxPence) return 'Minimum fee per ticket can’t be more than the maximum'
        if (percent === 0 && minPence === 0) return 'This custom booking fee would always be £0 — choose “No booking fee” instead'
    }

    if (input.processing.mode === 'custom') {
        const { pence } = input.processing
        if (!isWholePence(pence) || pence < 1 || pence > CUSTOM_FEE_LIMITS.maxProcessingPence) {
            return `Order processing fee must be between 1p and £${(CUSTOM_FEE_LIMITS.maxProcessingPence / 100).toFixed(2)} — for £0 choose “No processing fee”`
        }
    }
    return null
}

/** One-line admin summary of an organiser's fees, e.g. "Booking: custom 8.5% (50p–£4.00) · Processing: standard". */
export function describeOrganiserFees(rules: OrganiserFeeRules | null): string {
    if (!rules) return 'Unknown'
    const o = rules.override
    const pct = (p: number) => `${Number.isInteger(p) ? p : p.toFixed(2).replace(/0$/, '')}%`
    const pence = (p: number) => (p < 100 ? `${p}p` : formatPence(p))
    const booking = rules.bookingFeeExempt
        ? 'none'
        : hasCustomBookingFee(o)
            ? `custom ${pct(o.bookingFeePercent)} (${pence(o.bookingFeeMinPence)}–${pence(o.bookingFeeMaxPence)})`
            : 'standard'
    const processing = rules.processingFeeExempt
        ? 'none'
        : hasCustomProcessingFee(o)
            ? `custom ${pence(o.processingFeePence)}`
            : 'standard'
    return `Booking: ${booking} · Processing: ${processing}`
}

export function calculateBookingFeePerTicket(ticketPricePence: number, config: FeeConfig = DEFAULT_FEE_CONFIG): number {
    if (ticketPricePence === 0) return 0
    const raw = Math.round(ticketPricePence * config.percent / 100)
    return Math.max(config.minPence, Math.min(config.maxPence, raw))
}

export function calculateBookingFee(ticketPricePence: number, quantity: number, config: FeeConfig = DEFAULT_FEE_CONFIG): number {
    return calculateBookingFeePerTicket(ticketPricePence, config) * quantity
}

/**
 * Booking-fee inputs needed to show buyers an all-in ticket price in listings:
 * the live fee config plus every organiser whose fees differ from it.
 */
export interface ListingFees {
    config: FeeConfig
    /** Organisers whose booking fee is waived */
    exemptOrganiserIds: string[]
    /** Organisers whose order processing fee is waived */
    processingExemptOrganiserIds: string[]
    /**
     * Effective fee config for every organiser whose fees differ from the platform default
     * (waived or custom), keyed by organiser id. Organisers not listed pay the default.
     */
    organiserConfigs?: Record<string, FeeConfig>
}

type FeeClient = ReturnType<typeof createServiceClient>

/** PostgREST / Postgres "relation does not exist" — the overrides table isn't migrated yet. */
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
    if (!err) return false
    return err.code === '42P01' || err.code === 'PGRST205' ||
        (/organiser_fee_overrides/.test(err.message ?? '') && /does not exist|could not find/i.test(err.message ?? ''))
}

/**
 * Server-side. Loads one organiser's fee rules (waivers + custom fee).
 * Throws when a read fails, so checkout never charges a fee it can't stand behind; a missing
 * overrides table (before migration 096 runs) counts as "no custom fee".
 */
export async function getOrganiserFeeRules(organiserId: string, client?: FeeClient): Promise<OrganiserFeeRules> {
    const supabase = client ?? createServiceClient()
    const [{ data: org, error: orgErr }, { data: ov, error: ovErr }] = await Promise.all([
        supabase.from('organiser_profiles').select('booking_fee_exempt, processing_fee_exempt').eq('id', organiserId).maybeSingle(),
        supabase.from('organiser_fee_overrides')
            .select('booking_fee_percent, booking_fee_min_pence, booking_fee_max_pence, order_processing_fee_pence')
            .eq('organiser_id', organiserId)
            .maybeSingle(),
    ])
    if (orgErr) throw new Error(`organiser fee flags read failed: ${orgErr.message}`)
    if (ovErr && !isMissingTable(ovErr)) throw new Error(`organiser fee override read failed: ${ovErr.message}`)
    return {
        bookingFeeExempt: !!org?.booking_fee_exempt,
        processingFeeExempt: !!org?.processing_fee_exempt,
        override: ovErr ? null : overrideFromRow(ov),
    }
}

/** Server-side. The fee config a buyer of this organiser's events is charged. Throws on read failure. */
export async function getOrganiserFeeConfig(organiserId: string | null | undefined): Promise<{ config: FeeConfig; rules: OrganiserFeeRules }> {
    const platform = await getFeeConfig()
    if (!organiserId) return { config: platform, rules: NO_ORGANISER_FEE_RULES }
    const rules = await getOrganiserFeeRules(organiserId)
    return { config: resolveFeeConfig(platform, rules), rules }
}

/** Server-side. Reads live fee config and every organiser with waived or custom fees. */
export async function getListingFees(): Promise<ListingFees> {
    const config = await getFeeConfig()
    const supabase = createServiceClient()
    const [{ data, error }, { data: ovRows, error: ovErr }] = await Promise.all([
        supabase
            .from('organiser_profiles')
            .select('id, booking_fee_exempt, processing_fee_exempt')
            .or('booking_fee_exempt.eq.true,processing_fee_exempt.eq.true'),
        supabase
            .from('organiser_fee_overrides')
            .select('organiser_id, booking_fee_percent, booking_fee_min_pence, booking_fee_max_pence, order_processing_fee_pence'),
    ])
    if (error) console.error('getListingFees: exempt organisers read failed:', error)
    if (ovErr && !isMissingTable(ovErr)) console.error('getListingFees: fee overrides read failed:', ovErr)
    const rows = data ?? []
    return {
        config,
        exemptOrganiserIds: rows.filter(o => o.booking_fee_exempt).map(o => o.id),
        processingExemptOrganiserIds: rows.filter(o => o.processing_fee_exempt).map(o => o.id),
        organiserConfigs: buildOrganiserConfigs(config, rows, ovErr ? [] : (ovRows ?? [])),
    }
}

/** Effective config per organiser that differs from the default (waived and/or custom). */
export function buildOrganiserConfigs(
    platform: FeeConfig,
    exemptRows: { id: string; booking_fee_exempt: boolean; processing_fee_exempt: boolean }[],
    overrideRows: {
        organiser_id: string
        booking_fee_percent: number | string | null
        booking_fee_min_pence: number | null
        booking_fee_max_pence: number | null
        order_processing_fee_pence: number | null
    }[],
): Record<string, FeeConfig> {
    const rules = new Map<string, OrganiserFeeRules>()
    for (const r of exemptRows) {
        rules.set(r.id, { bookingFeeExempt: !!r.booking_fee_exempt, processingFeeExempt: !!r.processing_fee_exempt, override: null })
    }
    for (const r of overrideRows) {
        const existing = rules.get(r.organiser_id) ?? { ...NO_ORGANISER_FEE_RULES }
        rules.set(r.organiser_id, { ...existing, override: overrideFromRow(r) })
    }
    const out: Record<string, FeeConfig> = {}
    rules.forEach((r, id) => { out[id] = resolveFeeConfig(platform, r) })
    return out
}

/**
 * What a buyer pays for one ticket bought on its own: ticket price plus booking
 * fee plus the per-order processing fee, as a single all-in figure. Mirrors
 * checkout, including organiser exemptions. `fees` null (not loaded yet) falls
 * back to the bare price.
 */
export function buyerTicketPrice(
    pricePence: number,
    organiserId: string | null | undefined,
    fees: ListingFees | null,
): { totalPence: number; feePence: number } {
    if (!fees || pricePence <= 0) return { totalPence: pricePence, feePence: 0 }
    const organiserConfig = organiserId ? fees.organiserConfigs?.[organiserId] : undefined
    if (organiserConfig) {
        const feePence = calculateBookingFeePerTicket(pricePence, organiserConfig) + organiserConfig.processingFeePence
        return { totalPence: pricePence + feePence, feePence }
    }
    const bookingExempt = !!organiserId && fees.exemptOrganiserIds.includes(organiserId)
    const processingExempt = !!organiserId && fees.processingExemptOrganiserIds.includes(organiserId)
    const feePence =
        (bookingExempt ? 0 : calculateBookingFeePerTicket(pricePence, fees.config)) +
        (processingExempt ? 0 : fees.config.processingFeePence)
    return { totalPence: pricePence + feePence, feePence }
}

/**
 * Spread a fee across ticket lines in proportion to each line's base amount, so
 * receipts can show every line all-in. Lines sum exactly to the fee; rounding
 * remainder lands on the last non-zero line.
 */
export function allocateFee(basesPence: number[], feePence: number): number[] {
    const total = basesPence.reduce((a, b) => a + b, 0)
    if (total <= 0 || feePence <= 0) return basesPence.map(() => 0)
    const shares = basesPence.map(b => Math.floor((feePence * b) / total))
    let remainder = feePence - shares.reduce((a, b) => a + b, 0)
    for (let i = basesPence.length - 1; i >= 0 && remainder > 0; i--) {
        if (basesPence[i] > 0) { shares[i] += remainder; remainder = 0 }
    }
    return shares
}

export function formatPence(pence: number): string {
    return `£${(pence / 100).toFixed(2)}`
}
