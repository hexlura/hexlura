import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getOrganiserProfile } from '@/lib/get-organiser'
import { signUnsubscribeToken } from '@/lib/email-unsubscribe'
import { sendEventPromoCampaignEmails } from '@/lib/email'
import { isOrganiserCampaignEmailOn, EMAILS_PAUSED_MESSAGE } from '@/lib/email-switches'

// Sends the draft to the organiser's own account email only — doesn't touch
// status/recipient_count/sent_at, and doesn't count against the per-event
// weekly send cap, so it can be used freely while reviewing a draft.
export async function POST(req: Request, { params }: { params: { id: string } }) {
    // Campaign emails are paused to save email quota (lib/email-switches.ts).
    if (!isOrganiserCampaignEmailOn()) {
        return NextResponse.json({ error: EMAILS_PAUSED_MESSAGE, paused: true }, { status: 503 })
    }

    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const organiser = await getOrganiserProfile(user.id)
    if (!organiser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (!user.email) return NextResponse.json({ error: 'No account email to send a test to.' }, { status: 400 })

    const adminClient = createAdminClient()
    const { data: campaign } = await adminClient
        .from('organiser_email_campaigns')
        .select('id, subject, body, status, event:events(title, slug)')
        .eq('id', params.id)
        .eq('organiser_id', organiser.id)
        .single()

    if (!campaign) return NextResponse.json({ error: 'Campaign not found.' }, { status: 404 })
    if (campaign.status !== 'draft') {
        return NextResponse.json({ error: 'This campaign has already been sent.' }, { status: 409 })
    }

    const event = campaign.event as unknown as { title: string; slug: string } | null
    if (!event) return NextResponse.json({ error: 'Event not found.' }, { status: 404 })

    const results = await sendEventPromoCampaignEmails({
        orgName: organiser.org_name,
        eventTitle: event.title,
        eventSlug: event.slug,
        subject: `[TEST] ${campaign.subject}`,
        message: campaign.body,
        replyTo: user.email,
        recipients: [{ email: user.email, unsubscribeToken: signUnsubscribeToken(campaign.id) }],
    })

    if (!results[0]?.success) {
        return NextResponse.json({ error: 'Failed to send the test email.' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
}
