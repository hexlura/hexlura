import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { OrganiserSignupForm } from './organiser-signup-form'
import { getLatestLegalDocument } from '@/lib/legal'
import { TERMS_VERSION } from '@/lib/terms'
import type { Metadata } from 'next'

// DEV-55: own tab title instead of the site-wide 'Hexlura | Discover Events'.
export const metadata: Metadata = { title: 'Organiser sign up | Hexlura' }

export default async function OrganiserSignupPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()

    // Already signed in? Send to the right next step instead of showing this form.
    if (user) {
        const { data: profile } = await supabase
            .from('profiles').select('role').eq('id', user.id).single()

        if (profile?.role === 'organiser') redirect('/organiser')
        if (profile?.role === 'admin') redirect('/admin')
        redirect('/organiser/apply')
    }

    const publishedTerms = await getLatestLegalDocument('terms')
    const termsVersion = publishedTerms?.version ?? TERMS_VERSION

    return (
        <div className="warm-theme min-h-screen lg:h-screen lg:grid lg:grid-cols-2 lg:overflow-hidden">
            {/* LEFT: marketing panel */}
            <aside className="relative hidden lg:flex lg:h-full flex-col justify-between bg-[#120a08] text-white p-12 xl:p-16 overflow-y-auto overflow-x-hidden">
                <div className="pointer-events-none absolute -top-24 -left-24 w-96 h-96 rounded-full bg-accent/25 blur-3xl" />
                <div className="pointer-events-none absolute bottom-0 right-0 w-[28rem] h-[28rem] rounded-full bg-[#7c5cff]/15 blur-3xl" />

                <div className="relative z-10">
                    <Link href="/" className="font-heading text-2xl tracking-wide text-accent mb-16 block">
                        HEXLURA<sup className="text-[0.5em] align-super">®</sup>
                    </Link>

                    <p className="text-xs font-bold tracking-widest text-accent mb-3">ORGANISER ACCOUNT</p>
                    <h1 className="font-heading text-5xl xl:text-6xl leading-[0.95] tracking-wide mb-6">
                        SELL OUT YOUR<br />NEXT EVENT.
                    </h1>
                    <p className="text-white/60 text-base xl:text-lg leading-relaxed max-w-md mb-10">
                        Create your organiser account and list your first event in minutes. No setup fees, no monthly
                        minimums — just powerful tools built for real promoters.
                    </p>

                    <ul className="space-y-5 max-w-sm">
                        {[
                            ['You keep 100% of your ticket price', 'Nothing is ever deducted from your proceeds.'],
                            ['Per-sale Stripe payouts', 'Every ticket sale transfers straight to your own Stripe account.'],
                            ['Built-in door scanning', 'QR check-in app for staff on the night, included free.'],
                            ['Full attendee data', 'Names, emails and marketing lists — yours to keep.'],
                        ].map(([title, body]) => (
                            <li key={title} className="flex items-start gap-3">
                                <span className="w-8 h-8 rounded-full bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0 mt-0.5">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ff4d67" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                                </span>
                                <div>
                                    <p className="font-bold text-sm">{title}</p>
                                    <p className="text-white/50 text-xs mt-0.5">{body}</p>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="relative z-10 rounded-2xl border border-white/10 bg-white/5 backdrop-blur-sm p-6 max-w-sm">
                    <div className="flex items-center gap-2 mb-4">
                        <span className="w-7 h-7 rounded-lg bg-[#635BFF]/20 border border-[#635BFF]/40 flex items-center justify-center shrink-0">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#9d98ff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M2 11h20" /><path d="M6 15h4" /></svg>
                        </span>
                        <p className="text-xs font-bold tracking-widest text-white/60 uppercase">Payouts via Stripe Connect</p>
                    </div>
                    <p className="text-sm text-white/80 leading-relaxed mb-4">
                        Connect your bank once — every ticket sale transfers straight to your own Stripe account as it
                        happens. No waiting for a payout, no manual requests, bank-grade secure and fully verified by Stripe.
                    </p>
                    <div className="flex items-center gap-3 text-xs text-white/50">
                        <span className="flex items-center gap-1.5">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1B9C63" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                            Per-sale transfers
                        </span>
                        <span className="flex items-center gap-1.5">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1B9C63" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                            Identity-verified
                        </span>
                    </div>
                </div>
            </aside>

            {/* RIGHT: combined sign up + organiser application form */}
            <main className="flex items-start justify-center px-6 py-10 lg:py-14 lg:h-full lg:overflow-y-auto">
                <div className="w-full max-w-xl">
                    <div className="lg:hidden text-center mb-8">
                        <Link href="/" className="font-heading text-2xl tracking-wide text-accent">
                            HEXLURA<sup className="text-[0.5em] align-super">®</sup>
                        </Link>
                    </div>

                    <div className="mb-8">
                        <p className="text-xs font-bold tracking-widest text-accent mb-2">ORGANISER ACCOUNT</p>
                        <h2 className="font-heading text-4xl tracking-wide mb-1">CREATE YOUR ACCOUNT</h2>
                        <p className="text-sm text-muted">One form — sign up and tell us about your events. Takes about 2 minutes.</p>
                    </div>

                    <OrganiserSignupForm termsVersion={termsVersion} />

                    <p className="text-center text-sm text-muted mt-6">
                        Already have an account?{' '}
                        <Link href="/auth/login?next=/organiser/apply" className="text-accent font-semibold hover:underline">Log in</Link>
                    </p>
                </div>
            </main>
        </div>
    )
}
