'use server'

import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { notifyAdmins } from '@/lib/notify-admins'
import { sendUserWelcomeEmail } from '@/lib/email'
import { redirect } from 'next/navigation'
import { safeNextPath } from '@/lib/safe-next'
import { headers } from 'next/headers'
import {
    getIP, loginIpLimiter, loginEmailLimiter, signupIpLimiter,
    resetIpLimiter, resetEmailLimiter, verifyEmailLimiter,
} from '@/lib/rate-limit'

const TOO_MANY = 'Too many attempts. Please wait a few minutes and try again.'
const requestIP = () => getIP({ headers: headers() })

// Allowlist — must match ORG_TYPES in apply-form.tsx / organiser-signup-form.tsx
const ORGANISER_TYPES = ['individual', 'artist', 'club_venue', 'event_company', 'charity', 'education']

export async function signUp(formData: FormData) {
    const supabase = createClient()

    const fullName = formData.get('full_name') as string
    const email = formData.get('email') as string
    const password = formData.get('password') as string
    const confirmPassword = formData.get('confirm_password') as string
    const next = (formData.get('next') as string | null) || ''

    if (!fullName || !email || !password) {
        return { error: 'All fields are required.' }
    }

    if (password.length < 8) {
        return { error: 'Password must be at least 8 characters.' }
    }

    if (password !== confirmPassword) {
        return { error: 'Passwords do not match.' }
    }

    if (!(await signupIpLimiter(requestIP())).success) {
        return { error: TOO_MANY }
    }

    // Safe relative-path check to prevent open redirect
    const safeNext = safeNextPath(next)

    const callbackUrl = safeNext
        ? `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?next=${encodeURIComponent(safeNext)}`
        : `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`

    // Optional organiser-application fields — present only on the combined
    // organiser signup page. Stashed in user_metadata so /auth/callback can
    // create the organiser profile once the email is verified (the user has
    // no session yet at this point, so we can't write organiser_profiles now).
    const orgType = formData.get('org_type') as string | null
    const orgName = (formData.get('org_name') as string | null)?.trim()
    const pendingOrganiser = orgType && orgName && ORGANISER_TYPES.includes(orgType)
        ? {
            org_type: orgType,
            org_name: orgName,
            role_title: (formData.get('org_role') as string | null)?.trim() || null,
            website: (formData.get('org_website') as string | null)?.trim() || null,
            description: (formData.get('org_description') as string | null)?.trim() || null,
            monthly_events: (formData.get('org_monthly_events') as string | null) || null,
            vat_registered: formData.get('org_vat_registered') === 'true',
            vat_number: (formData.get('org_vat_number') as string | null)?.trim() || null,
            terms_version: (formData.get('org_terms_version') as string | null) || null,
        }
        : null

    const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
            data: pendingOrganiser
                ? { full_name: fullName, pending_organiser: pendingOrganiser }
                : { full_name: fullName },
            emailRedirectTo: callbackUrl,
        },
    })

    if (error) {
        return { error: error.message }
    }

    if (data.user) {
        const { error: profileError } = await supabase.from('profiles').upsert({
            id: data.user.id,
            full_name: fullName,
            role: 'user',
        })
        if (profileError) {
            console.error('Profile creation error:', profileError.message)
        }

        // Supabase returns a user with no identities when this email already has an account
        // (it hides that the address is taken). That is not a new sign-up: no alert, no welcome email.
        const isNewAccount = (data.user.identities?.length ?? 0) > 0
        if (isNewAccount) {
            // Notify admins about new user signup. Awaited: the old `void adminClient...insert()` was
            // never sent, so email sign-ups never reached the admin alerts (only Google ones did).
            // notifyAdmins logs failures and never throws, so sign-up carries on either way.
            await notifyAdmins({
                type: 'new_user_signup',
                title: 'New user registered',
                body: `${fullName} (${email}) just signed up.`,
                link: '/admin/users',
            })

            // Welcome email (best-effort, runs alongside Supabase verification email). Awaited so the
            // server doesn't stop before Resend finishes; it logs its own errors and never throws.
            await sendUserWelcomeEmail({ to: email, fullName })
        }
    }

    const verifyUrl = safeNext
        ? `/auth/verify?next=${encodeURIComponent(safeNext)}&email=${encodeURIComponent(email)}`
        : `/auth/verify?email=${encodeURIComponent(email)}`

    redirect(verifyUrl)
}

export async function signIn(formData: FormData) {
    const supabase = createClient()

    const email = formData.get('email') as string
    const password = formData.get('password') as string
    const next = (formData.get('next') as string | null) || ''

    if (!email || !password) {
        return { error: 'Email and password are required.' }
    }

    // Per IP and per account, so one machine can't spray many accounts and many machines
    // can't hammer one account.
    const [byIp, byEmail] = await Promise.all([loginIpLimiter(requestIP()), loginEmailLimiter(email.trim())])
    if (!byIp.success || !byEmail.success) {
        return { error: TOO_MANY }
    }

    const { error } = await supabase.auth.signInWithPassword({ email, password })

    if (error) {
        return { error: error.message }
    }

    // Get the authenticated user
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
        return { error: 'Authentication failed.' }
    }

    // If a safe next param was supplied, honour it
    const safeNext = safeNextPath(next)
    if (safeNext) {
        return { redirectTo: safeNext }
    }

    // Service client bypasses RLS for reliable role lookup
    const serviceClient = createServiceClient()
    const { data: profile } = await serviceClient
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single()

    const role = profile?.role || 'user'

    // Return redirectTo — client uses router.push(), never call redirect() here
    if (role === 'admin') return { redirectTo: '/admin' }
    if (role === 'organiser') return { redirectTo: '/organiser' }

    // Door staff (legacy profile role, or an active door_staff seat on an organiser team)
    // go straight to the scanner — same rule the middleware applies to signed-in visitors.
    if (role === 'door_staff') return { redirectTo: '/checkin' }
    const { data: teamRows, error: teamError } = await serviceClient
        .from('organiser_team')
        .select('id')
        .eq('user_id', user.id)
        .eq('privilege', 'door_staff')
        .eq('status', 'active')
        .limit(1)
    if (teamError) {
        console.error('signIn: organiser_team lookup failed — sending to /account:', teamError.message)
    } else if (teamRows && teamRows.length > 0) {
        return { redirectTo: '/checkin' }
    }

    return { redirectTo: '/account' }
}

export async function signInWithGoogle(next?: string) {
    const supabase = createClient()

    const safeNext = safeNextPath(next)
    const redirectTo = safeNext
        ? `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?next=${encodeURIComponent(safeNext)}`
        : `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`

    const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
            redirectTo,
        },
    })

    if (error) {
        return { error: error.message }
    }

    if (data.url) {
        redirect(data.url)
    }
}

export async function signOut() {
    const supabase = createClient()
    await supabase.auth.signOut()
}

export async function resetPassword(formData: FormData) {
    const supabase = createClient()

    const email = formData.get('email') as string
    if (!email) {
        return { error: 'Email is required.' }
    }

    const [byIp, byEmail] = await Promise.all([resetIpLimiter(requestIP()), resetEmailLimiter(email.trim())])
    if (!byIp.success || !byEmail.success) {
        return { error: TOO_MANY }
    }

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?next=/auth/update-password`,
    })

    if (error) {
        return { error: error.message }
    }

    return { success: 'Check your email for a password reset link.' }
}

export async function updatePassword(formData: FormData) {
    const supabase = createClient()

    const password = formData.get('password') as string
    const confirmPassword = formData.get('confirm_password') as string

    if (!password || password.length < 8) {
        return { error: 'Password must be at least 8 characters.' }
    }

    if (password !== confirmPassword) {
        return { error: 'Passwords do not match.' }
    }

    const { error } = await supabase.auth.updateUser({ password })

    if (error) {
        return { error: error.message }
    }

    return { success: 'Password updated successfully.' }
}

export async function resendVerificationEmail(email: string, next?: string) {
    const supabase = createClient()

    if (!email || !(await verifyEmailLimiter(email.trim())).success) {
        return { error: TOO_MANY }
    }

    // Safe relative-path check to prevent open redirect
    const safeNext = safeNextPath(next)
    const callbackUrl = safeNext
        ? `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?next=${encodeURIComponent(safeNext)}`
        : `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback`

    const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: {
            emailRedirectTo: callbackUrl,
        },
    })

    if (error) {
        return { error: error.message }
    }

    return { success: 'Verification email sent.' }
}
