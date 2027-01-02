import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import { SettingsClient } from './settings-client'
import { isMcpEnabled } from '@/lib/mcp/context'
import { resolveOrganiserId } from '@/lib/organiser-access'

export default async function SettingsPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const organiserId = await resolveOrganiserId(user.id)
    if (!organiserId) redirect('/organiser/pending')

    const serviceClient = createServiceClient()
    const { data: organiser } = await serviceClient
        .from('organiser_profiles')
        .select('*')
        .eq('id', organiserId)
        .single()
    if (!organiser) redirect('/organiser/pending')

    const { data: stripeConnectSetting } = await serviceClient
        .from('platform_settings')
        .select('value')
        .eq('key', 'stripe_connect_enabled')
        .single()
    // Platform-wide kill-switch AND per-organiser admin allowlist must both be on
    const stripeConnectEnabled = stripeConnectSetting?.value === 'true' && organiser.stripe_connect_allowed === true

    return (
        <div className="max-w-7xl">
            <div className="mb-8">
                <h1 className="font-heading text-4xl tracking-wide">SETTINGS</h1>
                <p className="text-muted text-sm mt-1">Manage your organisation profile and preferences</p>
            </div>
            <SettingsClient organiser={organiser} stripeConnectEnabled={stripeConnectEnabled} aiAppsEnabled={await isMcpEnabled(user.email)} />
        </div>
    )
}
