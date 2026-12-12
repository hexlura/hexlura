import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { OrganiserSidebar } from '@/components/layout/OrganiserSidebar'
import { OrganiserTopBar } from '@/components/layout/OrganiserTopBar'
import MobileBottomNav from '@/components/layout/MobileBottomNav'
import { getLatestLegalDocument } from '@/lib/legal'
import type { Metadata } from 'next'

// DEV-55: organiser pages had the public 'Hexlura | Discover Events' tab title.
// Sections set a short title and this template adds the suffix.
export const metadata: Metadata = {
    title: { default: 'Dashboard | Hexlura Organiser', template: '%s | Hexlura Organiser' },
}

async function getUserTeamAccess(userId: string) {
    const serviceClient = createServiceClient()
    const { data } = await serviceClient
        .from('organiser_team')
        .select('privilege, organiser:organiser_profiles!organiser_id(org_name)')
        .eq('user_id', userId)
        .eq('status', 'active')
        .limit(1)
    const row = Array.isArray(data) ? data[0] : null
    return row as { privilege: string; organiser: { org_name: string } | null } | null
}

export default async function OrganiserLayout({
    children,
}: {
    children: React.ReactNode
}) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) redirect('/auth/login')

    const serviceClient = createServiceClient()
    const [profileRes, organiserRes] = await Promise.all([
        serviceClient.from('profiles').select('full_name, role').eq('id', user.id).single(),
        serviceClient.from('organiser_profiles').select('org_name, is_approved, is_suspended, identity_status, terms_version').eq('user_id', user.id).maybeSingle(),
    ])

    const role = profileRes.data?.role || 'user'

    const userName = profileRes.data?.full_name || 'Organiser'
    const orgName = organiserRes.data?.org_name || ''
    const identityStatus = (organiserRes.data?.identity_status ?? null) as 'processing' | 'verified' | 'requires_input' | 'canceled' | null

    if (role === 'organiser' || role === 'admin') {
        // Redirect unapproved organisers to pending (admins bypass this)
        if (role === 'organiser' && !organiserRes.data?.is_approved) {
            redirect('/organiser/pending')
        }

        // A suspended organiser must not reach the dashboard (admins bypass this)
        if (role === 'organiser' && organiserRes.data?.is_suspended) {
            redirect('/organiser/suspended')
        }

        // Force re-acceptance when the published Terms have moved on since
        // this organiser last accepted (including organisers who signed up
        // before terms_version was ever recorded — null counts as stale).
        // Scoped to the account owner only — team members never accepted
        // Terms individually, so they aren't gated here.
        if (role === 'organiser' && organiserRes.data) {
            const latestTerms = await getLatestLegalDocument('terms')
            if (latestTerms && organiserRes.data.terms_version !== latestTerms.version) {
                redirect('/organiser/terms-update')
            }
        }
    } else {
        // Check organiser_team membership for non-organiser users
        const teamAccess = await getUserTeamAccess(user.id)
        if (!teamAccess || teamAccess.privilege !== 'door_staff') redirect('/')
        redirect('/checkin')
    }

    return (
        <div className="organiser-theme flex min-h-screen">
            <OrganiserSidebar userName={userName} orgName={orgName} userId={user.id} identityStatus={identityStatus} />
            <main className="flex-1 min-w-0 min-h-screen lg:ml-64">
                <OrganiserTopBar userId={user.id} userName={userName} orgName={orgName} />
                <div className="px-4 sm:px-8 lg:px-10 pb-8 pt-14 lg:pt-10">
                    {children}
                </div>
            </main>
            <MobileBottomNav role="organiser" />
        </div>
    )
}
