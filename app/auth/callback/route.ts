import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendUserWelcomeEmail, sendOrganiserWelcomeEmail } from '@/lib/email'
import { notifyAdmins } from '@/lib/notify-admins'
import { NextResponse } from 'next/server'
import { safeNextPath } from '@/lib/safe-next'

const ORGANISER_TYPES = ['individual', 'artist', 'club_venue', 'event_company', 'charity', 'education']

function toSlug(name: string) {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Finishes the organiser application started on the combined signup page —
// the fields were stashed in user_metadata.pending_organiser at signUp() time
// because there was no session yet to write organiser_profiles directly.
async function provisionPendingOrganiser(userId: string, email: string, metadata: Record<string, unknown>) {
    const pending = metadata?.pending_organiser as Record<string, unknown> | undefined
    if (!pending) return false

    const orgType = pending.org_type as string | undefined
    const orgName = (pending.org_name as string | undefined)?.trim()
    if (!orgType || !orgName || !ORGANISER_TYPES.includes(orgType)) return false

    const adminClient = createAdminClient()
    const baseSlug = toSlug(orgName)
    const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`
    const vatRegistered = pending.vat_registered === true

    const { error: insertError } = await adminClient.from('organiser_profiles').insert({
        user_id: userId,
        org_name: orgName,
        slug,
        description: (pending.description as string | null) || null,
        website: (pending.website as string | null) || null,
        vat_registered: vatRegistered,
        vat_number: vatRegistered ? (pending.vat_number as string | null) || null : null,
        organiser_type: orgType,
        is_approved: true,
        approved_at: new Date().toISOString(),
        terms_accepted_at: new Date().toISOString(),
        terms_version: (pending.terms_version as string | null) || null,
    })

    if (insertError) {
        console.error('provisionPendingOrganiser: organiser_profiles insert failed:', insertError.message)
        return false
    }

    await adminClient.from('profiles').update({ role: 'organiser' }).eq('id', userId)

    // Best-effort notifications
    void notifyAdmins({
        type: 'organiser_apply',
        title: 'New organiser application',
        body: `${orgName} (${email}) applied as an organiser.`,
        link: '/admin/organisers',
    }).catch(() => {})

    void sendOrganiserWelcomeEmail({ to: email, fullName: email.split('@')[0], orgName }).catch(() => {})

    return true
}

export async function GET(request: Request) {
    const { searchParams, origin } = new URL(request.url)
    const code = searchParams.get('code')
    const next = safeNextPath(searchParams.get('next')) || '/'

    if (code) {
        const supabase = createClient()
        const { error } = await supabase.auth.exchangeCodeForSession(code)

        if (!error) {
            // Fetch user profile to determine redirect
            const { data: { user } } = await supabase.auth.getUser()

            if (user) {
                // Profile row is auto-created by the handle_new_user() Postgres trigger.
                // Detect a brand-new signup via user.created_at being very recent —
                // checking !existingProfile would never fire because the trigger ran first.
                const createdAt = new Date(user.created_at).getTime()
                const isNewSignup = Date.now() - createdAt < 60_000

                const { data: existingProfile } = await supabase
                    .from('profiles')
                    .select('role')
                    .eq('id', user.id)
                    .single()

                if (isNewSignup) {
                    const fullName = user.user_metadata?.full_name || user.user_metadata?.name || null
                    const avatarUrl = user.user_metadata?.avatar_url || null

                    // Trigger already inserted the row; patch in OAuth-provided fields the trigger doesn't set
                    await supabase
                        .from('profiles')
                        .update({ full_name: fullName, avatar_url: avatarUrl })
                        .eq('id', user.id)

                    // Email/password sign-ups already got the admin alert and welcome email when they
                    // submitted the sign-up form (app/auth/actions.ts). Their confirmation link also lands
                    // here, often within the 60s window, so only Google (OAuth) sign-ups are handled here;
                    // otherwise admins would get the alert twice and the user two welcome emails.
                    const isEmailSignup = user.app_metadata?.provider === 'email'
                    if (!isEmailSignup) {
                        // Notify admins about new user signup
                        await notifyAdmins({
                            type: 'new_user_signup',
                            title: 'New user registered',
                            body: `${fullName || 'A new user'} (${user.email}) just signed up.`,
                            link: '/admin/users',
                        })

                        // Await so serverless runtime doesn't tear down the response before Resend completes
                        if (user.email) {
                            await sendUserWelcomeEmail({ to: user.email, fullName: fullName || 'there' })
                        }
                    }

                    // Combined organiser-signup page stashed organiser details in
                    // user_metadata — finish provisioning now that the user is verified.
                    const becameOrganiser = user.email
                        ? await provisionPendingOrganiser(user.id, user.email, user.user_metadata || {})
                        : false

                    const dest = becameOrganiser
                        ? '/organiser'
                        : (next && next !== '/' && next !== '/account') ? next : '/'
                    return NextResponse.redirect(`${origin}${dest}`)
                }

                // If a specific next destination was requested (booking flow), honour it
                if (next && next !== '/' && next !== '/account') {
                    return NextResponse.redirect(`${origin}${next}`)
                }

                // Role-based redirect (default to 'user' if profile lookup somehow returned null)
                const role = existingProfile?.role || 'user'
                if (role === 'admin') {
                    return NextResponse.redirect(`${origin}/admin`)
                } else if (role === 'organiser') {
                    return NextResponse.redirect(`${origin}/organiser`)
                } else if (role === 'door_staff') {
                    return NextResponse.redirect(`${origin}/checkin`)
                } else {
                    return NextResponse.redirect(`${origin}/`)
                }
            }

            return NextResponse.redirect(`${origin}${next}`)
        }
    }

    // Auth code error — redirect to login with error
    return NextResponse.redirect(`${origin}/auth/login`)
}
