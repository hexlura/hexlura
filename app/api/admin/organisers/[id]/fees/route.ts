import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'
import {
    getOrganiserFeeRules,
    hasCustomBookingFee,
    hasCustomProcessingFee,
    validateOrganiserFeeSettings,
    type OrganiserFeeRules,
    type OrganiserFeeSettingsInput,
} from '@/lib/fees'

/** How an organiser's fees are set now, in the same shape the admin form sends. */
function describe(rules: OrganiserFeeRules) {
    const o = rules.override
    return {
        booking: rules.bookingFeeExempt
            ? { mode: 'waived' as const }
            : hasCustomBookingFee(o)
                ? { mode: 'custom' as const, percent: o.bookingFeePercent, minPence: o.bookingFeeMinPence, maxPence: o.bookingFeeMaxPence }
                : { mode: 'default' as const },
        processing: rules.processingFeeExempt
            ? { mode: 'waived' as const }
            : hasCustomProcessingFee(o)
                ? { mode: 'custom' as const, pence: o.processingFeePence }
                : { mode: 'default' as const },
    }
}

/**
 * Admin only. Sets one organiser's booking fee and order processing fee, each to the platform
 * default, waived, or a custom value. Applies to new orders only — every booking keeps the fees
 * it was charged. Waiver flags and the custom fee are written in one transaction
 * (set_organiser_fees, migration 096).
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()
    const { data: adminProfile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!adminProfile || adminProfile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    let body: OrganiserFeeSettingsInput
    try {
        body = await request.json() as OrganiserFeeSettingsInput
    } catch {
        return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }
    const invalid = validateOrganiserFeeSettings(body)
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })

    const { data: organiser } = await adminClient
        .from('organiser_profiles')
        .select('id, slug')
        .eq('id', params.id)
        .maybeSingle()
    if (!organiser) return NextResponse.json({ error: 'Organiser not found' }, { status: 404 })

    let before: ReturnType<typeof describe> | null = null
    try {
        before = describe(await getOrganiserFeeRules(params.id, adminClient))
    } catch (err) {
        console.error('Organiser fees: could not read current settings:', err)
        return NextResponse.json({ error: 'Could not read the current fees — try again' }, { status: 503 })
    }

    const booking = body.booking
    const processing = body.processing
    const { error } = await adminClient.rpc('set_organiser_fees', {
        p_organiser_id: params.id,
        p_booking_mode: booking.mode,
        p_booking_percent: booking.mode === 'custom' ? booking.percent : null,
        p_booking_min_pence: booking.mode === 'custom' ? booking.minPence : null,
        p_booking_max_pence: booking.mode === 'custom' ? booking.maxPence : null,
        p_processing_mode: processing.mode,
        p_processing_pence: processing.mode === 'custom' ? processing.pence : null,
        p_actor: user.id,
    })
    if (error) {
        console.error('Organiser fees: save failed:', error)
        if (error.code === 'P0002') return NextResponse.json({ error: 'Organiser not found' }, { status: 404 })
        if (error.code === '23514' || error.code === '22023') return NextResponse.json({ error: 'Those fee values aren’t allowed' }, { status: 400 })
        if (error.code === 'PGRST202' || error.code === '42883') {
            return NextResponse.json({ error: 'Custom fees need a database update (migration 096) first' }, { status: 503 })
        }
        return NextResponse.json({ error: 'Could not save the fees — try again' }, { status: 500 })
    }

    let after: ReturnType<typeof describe> | null = null
    try {
        after = describe(await getOrganiserFeeRules(params.id, adminClient))
    } catch (err) {
        console.error('Organiser fees: saved, but re-read failed:', err)
    }

    await logAuditAction({
        actorId: user.id,
        action: 'update_organiser_fees',
        entityType: 'organiser',
        entityId: params.id,
        metadata: { before, after: after ?? body },
    })

    // Buyer-facing prices are cached for a few minutes on these pages; refresh them now so
    // listings and event pages show the new all-in price straight away. Checkout itself always
    // reads the fees live.
    revalidatePath('/')
    revalidatePath('/events/[slug]', 'page')
    revalidatePath('/organisers/[slug]', 'page')

    return NextResponse.json({ success: true, fees: after })
}
