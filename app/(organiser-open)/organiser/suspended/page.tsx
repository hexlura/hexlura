import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { FocusShell } from '@/components/layout/FocusShell'
import type { Metadata } from 'next'

// DEV-55: own tab title instead of the site-wide 'Hexlura | Discover Events'.
export const metadata: Metadata = { title: 'Account suspended | Hexlura Organiser' }

export default async function OrganiserSuspendedPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const { data: organiser } = await supabase
        .from('organiser_profiles')
        .select('is_suspended')
        .eq('user_id', user.id)
        .single()

    if (!organiser?.is_suspended) redirect('/organiser')

    async function signOutAction() {
        'use server'
        const { createClient: createServerClient } = await import('@/lib/supabase/server')
        const { redirect: redirectTo } = await import('next/navigation')
        const supabaseClient = createServerClient()
        await supabaseClient.auth.signOut()
        redirectTo('/')
    }

    return (
        <FocusShell
            right={
                <form action={signOutAction}>
                    <button type="submit" className="text-sm font-semibold text-muted hover:text-text transition">Sign out</button>
                </form>
            }
        >
            <div className="w-full max-w-md bg-card rounded-3xl border border-border shadow-card p-10 text-center">
                <div className="w-16 h-16 rounded-full bg-warm-red/15 flex items-center justify-center mx-auto mb-6">
                    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#C4392A" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="4.9" y1="4.9" x2="19.1" y2="19.1" /></svg>
                </div>
                <h1 className="font-heading text-4xl tracking-wide mb-3">ACCOUNT SUSPENDED</h1>
                <p className="text-sm text-muted leading-relaxed mb-7">
                    Your organiser account has been suspended. Contact our team if you believe this is a mistake.
                </p>

                <div className="rounded-2xl border border-border bg-background p-4 text-left mb-7">
                    <p className="text-xs text-muted mb-0.5">Need help?</p>
                    <a href="mailto:support@hexlura.com" className="text-sm font-semibold text-accent hover:underline">
                        support@hexlura.com
                    </a>
                </div>

                <form action={signOutAction}>
                    <button
                        type="submit"
                        className="px-7 py-2.5 rounded-full border border-border bg-card text-sm font-semibold text-muted hover:text-text transition"
                    >
                        Sign out
                    </button>
                </form>
            </div>
        </FocusShell>
    )
}
