import { createServiceClient } from '@/lib/supabase/service'
import { sendEventPublishedEmail } from '@/lib/email'

// Same one-time "your event is live" in-app notification + email as
// app/api/organiser/events/[id]/notify-published (which needs a browser session). Idempotent via
// events.published_email_sent_at, so a later publish from the website never sends it twice.
export async function notifyEventPublished(eventId: string): Promise<void> {
    try {
        const service = createServiceClient()
        const now = new Date().toISOString()
        const { data: claimed, error: claimErr } = await service.from('events')
            .update({ published_email_sent_at: now })
            .eq('id', eventId).eq('status', 'published').is('published_email_sent_at', null)
            .select('id, title, slug, start_at, venue_name, organiser_id').maybeSingle()
        if (claimErr) { console.error('[mcp] publish notify claim failed:', claimErr.message); return }
        if (!claimed) return

        const { data: org, error: orgErr } = await service.from('organiser_profiles')
            .select('user_id, org_name').eq('id', claimed.organiser_id).maybeSingle()
        if (orgErr || !org?.user_id) { if (orgErr) console.error('[mcp] publish notify org lookup failed:', orgErr.message); return }

        const { error: nErr } = await service.from('notifications').insert({
            user_id: org.user_id, type: 'event_published', title: 'Your event is live',
            body: `${claimed.title} is now visible to buyers.`, link: `/organiser/events/${claimed.id}`,
        })
        if (nErr) console.error('[mcp] publish notification insert failed:', nErr.message)

        const { data: { user } } = await service.auth.admin.getUserById(org.user_id)
        const { data: profile } = await service.from('profiles').select('full_name').eq('id', org.user_id).maybeSingle()
        if (user?.email) {
            await sendEventPublishedEmail({
                to: user.email, fullName: profile?.full_name || org.org_name || 'there',
                eventTitle: claimed.title, eventStart: new Date(claimed.start_at), venueName: claimed.venue_name,
                eventSlug: claimed.slug, eventId: claimed.id,
            })
        }
    } catch (e) {
        console.error('[mcp] publish notify failed:', e)
    }
}
