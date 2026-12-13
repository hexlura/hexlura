import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logAuditAction } from '@/lib/audit'

export async function POST(_request: NextRequest, { params }: { params: { id: string } }) {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminClient = createAdminClient()

    const { data: adminProfile } = await adminClient.from('profiles').select('role').eq('id', user.id).single()
    if (!adminProfile || adminProfile.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    // Fetch user_id before updating (needed for role update)
    const { data: orgProfile } = await adminClient.from('organiser_profiles').select('user_id').eq('id', params.id).single()

    await adminClient.from('organiser_profiles').update({
        is_approved: true,
        approved_at: new Date().toISOString(),
        approved_by: user.id,
    }).eq('id', params.id)

    // Set the user's role to organiser now that they are approved
    if (orgProfile?.user_id) {
        await adminClient.from('profiles').update({ role: 'organiser' }).eq('id', orgProfile.user_id)
    }

    await logAuditAction({
        actorId: user.id,
        action: 'approve_organiser',
        entityType: 'organiser',
        entityId: params.id,
    })

    // Notify the applicant
    if (orgProfile?.user_id) {
        // Awaited: a Supabase query only runs when awaited, so the old `void` insert never saved.
        // A failed alert is logged and does not undo the action itself.
        const { error: applicationApprovedNotifyErr } = await adminClient.from('notifications').insert({
            user_id: orgProfile.user_id,
            type: 'application_approved',
            title: 'Your organiser application was approved!',
            body: 'Congratulations! You can now create and publish events on Hexlura.',
            link: '/organiser',
        })
        if (applicationApprovedNotifyErr) console.error('Failed to insert application_approved notification:', applicationApprovedNotifyErr.message)
    }

    return NextResponse.json({ success: true })
}
