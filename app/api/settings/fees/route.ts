import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getListingFees, getOrganiserFeeRules, resolveFeeConfig, type FeeConfig } from '@/lib/fees'

export const dynamic = 'force-dynamic'
// force-dynamic alone does NOT stop Next.js's Data Cache from serving stale
// Supabase GET responses inside this route — fee-exemption toggles appeared
// stuck because reads were frozen at first-fetch. Belt and braces with the
// no-store fetch in lib/supabase/admin.ts.
export const fetchCache = 'force-no-store'

/**
 * Buyer-facing fee settings.
 * - With ?event_id: the top-level fields are that event's organiser's effective fees
 *   (default, waived or custom — lib/fees.ts resolveFeeConfig, the same rule checkout charges by).
 * - Always: exempt organiser lists and organiser_fee_configs, so listing pages can show each
 *   organiser's all-in ticket price without a request per event.
 */
export async function GET(request: NextRequest) {
    const listing = await getListingFees()
    let config: FeeConfig = listing.config

    const eventId = request.nextUrl.searchParams.get('event_id')
    if (eventId) {
        const adminClient = createAdminClient()
        const { data: event } = await adminClient
            .from('events')
            .select('organiser_id')
            .eq('id', eventId)
            .maybeSingle()

        if (event?.organiser_id) {
            try {
                const rules = await getOrganiserFeeRules(event.organiser_id, adminClient)
                config = resolveFeeConfig(listing.config, rules)
            } catch (err) {
                // Checkout re-reads these server-side when it charges, so a failed read here can
                // only affect the figure shown — say so loudly rather than guess.
                console.error('fees endpoint: organiser fee rules read failed:', err)
                return NextResponse.json({ error: 'Could not load fees' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
            }
        }
    }

    return NextResponse.json({
        ...config,
        exempt_organiser_ids: listing.exemptOrganiserIds,
        processing_exempt_organiser_ids: listing.processingExemptOrganiserIds,
        organiser_fee_configs: listing.organiserConfigs ?? {},
    }, {
        headers: { 'Cache-Control': 'no-store' },
    })
}
