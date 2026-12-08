'use client'

import { useState } from 'react'
import { signUp, signInWithGoogle } from '@/app/auth/actions'
import { ThemedSelect } from '@/components/ui/ThemedSelect'
import { trackMetaEvent } from '@/components/analytics/MetaPixelEvents'

type OrgType = 'individual' | 'artist' | 'club_venue' | 'event_company' | 'charity' | 'education'

const ORG_TYPES: { value: OrgType; emoji: string; name: string }[] = [
    { value: 'individual', emoji: '👤', name: 'Individual' },
    { value: 'artist', emoji: '🎭', name: 'Artist / Performer' },
    { value: 'club_venue', emoji: '🏢', name: 'Club / Venue' },
    { value: 'event_company', emoji: '🏗️', name: 'Event Company' },
    { value: 'charity', emoji: '❤️', name: 'Charity / Community' },
    { value: 'education', emoji: '🎓', name: 'Education' },
]

export function OrganiserSignupForm({ termsVersion }: { termsVersion?: string }) {
    const [orgType, setOrgType] = useState<OrgType | null>(null)
    const [monthlyEvents, setMonthlyEvents] = useState('')
    const [vatRegistered, setVatRegistered] = useState(false)
    const [agreedTerms, setAgreedTerms] = useState(false)
    const [showPassword, setShowPassword] = useState(false)
    const [googleLoading, setGoogleLoading] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState('')
    const [typeError, setTypeError] = useState('')

    async function handleGoogleSignIn() {
        setError('')
        setGoogleLoading(true)
        try {
            const result = await signInWithGoogle('/organiser/apply')
            if (result?.error) setError(result.error)
        } finally {
            setGoogleLoading(false)
        }
    }

    async function handleSubmit(formData: FormData) {
        if (!orgType) {
            setTypeError('Please select your organiser type')
            return
        }
        setTypeError('')

        const password = formData.get('password') as string
        const confirmPassword = formData.get('confirm_password') as string
        if (password !== confirmPassword) {
            setError('Passwords do not match.')
            return
        }
        if (!agreedTerms) {
            setError('You must agree to the organiser terms')
            return
        }

        setError('')
        setSubmitting(true)

        formData.set('next', '/organiser/apply')
        formData.set('org_type', orgType)
        formData.set('org_vat_registered', String(vatRegistered))
        formData.set('org_terms_version', termsVersion || '')

        trackMetaEvent('Lead', { content_category: 'organiser_application' })

        // signUp() redirects to /auth/verify on success (throws internally), so
        // this only returns when there's an error to show.
        const result = await signUp(formData)
        if (result?.error) {
            setError(result.error)
            setSubmitting(false)
        }
    }

    const inputClass = "w-full px-3.5 py-2.5 rounded-lg bg-card border border-border text-sm text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-warm-red/25"
    const labelClass = "text-xs font-semibold text-muted mb-1.5 block"

    return (
        <>
            <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={googleLoading}
                className="w-full py-3 rounded-full border border-border bg-card text-sm font-semibold hover:bg-background transition flex items-center justify-center gap-2 disabled:cursor-not-allowed mb-5"
            >
                {googleLoading ? (
                    <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                ) : (
                    <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                        <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 01-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" fill="#4285F4" />
                        <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z" fill="#34A853" />
                        <path d="M3.964 10.71A5.41 5.41 0 013.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.997 8.997 0 000 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" fill="#FBBC05" />
                        <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 00.957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" fill="#EA4335" />
                    </svg>
                )}
                {googleLoading ? 'Connecting to Google...' : 'Continue with Google — then finish your organiser details'}
            </button>

            <div className="relative mb-6">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-border" /></div>
                <div className="relative flex justify-center text-xs uppercase"><span className="bg-background px-2 text-muted">or fill in everything below</span></div>
            </div>

            <form onSubmit={async (e) => { e.preventDefault(); await handleSubmit(new FormData(e.currentTarget)) }} className="space-y-7">
                <section>
                    <p className="text-xs font-bold tracking-widest text-muted mb-3">1 &nbsp;·&nbsp; YOUR ACCOUNT</p>
                    <div className="grid md:grid-cols-2 gap-4">
                        <div className="md:col-span-2">
                            <label htmlFor="full_name" className={labelClass}>Full name *</label>
                            <input id="full_name" name="full_name" type="text" autoComplete="name" required placeholder="John Doe" className={inputClass} />
                        </div>
                        <div className="md:col-span-2">
                            <label htmlFor="email" className={labelClass}>Email *</label>
                            <input id="email" name="email" type="email" autoComplete="email" required placeholder="you@example.com" className={inputClass} />
                        </div>
                        <div>
                            <label htmlFor="password" className={labelClass}>Password *</label>
                            <input id="password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={8} placeholder="Min 8 characters" className={inputClass} />
                        </div>
                        <div>
                            <label htmlFor="confirm_password" className={labelClass}>Confirm password *</label>
                            <input id="confirm_password" name="confirm_password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={8} placeholder="Repeat your password" className={inputClass} />
                        </div>
                    </div>
                    <label className="flex items-center gap-2 mt-2 cursor-pointer">
                        <input type="checkbox" checked={showPassword} onChange={e => setShowPassword(e.target.checked)} className="w-3.5 h-3.5 accent-[#E63950]" />
                        <span className="text-xs text-muted">Show passwords</span>
                    </label>
                </section>

                <div className="border-t border-border" />

                <section>
                    <p className="text-xs font-bold tracking-widest text-muted mb-3">2 &nbsp;·&nbsp; YOUR ORGANISATION</p>
                    <p className="text-sm font-bold mb-0.5">What type of organiser are you? *</p>
                    <p className="text-xs text-muted mb-3">This helps us personalise your experience.</p>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-5">
                        {ORG_TYPES.map(t => (
                            <label key={t.value} className="cursor-pointer">
                                <input
                                    type="radio"
                                    name="organiser_type_radio"
                                    value={t.value}
                                    checked={orgType === t.value}
                                    onChange={() => { setOrgType(t.value); setTypeError('') }}
                                    className="peer sr-only"
                                />
                                <div className="h-full rounded-2xl border border-border bg-card p-3.5 text-center transition hover:border-accent peer-checked:border-accent peer-checked:border-2 peer-checked:bg-warm-red/5 peer-checked:shadow-card">
                                    <div className="w-9 h-9 mx-auto rounded-full bg-background border border-border flex items-center justify-center text-lg">{t.emoji}</div>
                                    <p className="font-bold text-xs mt-2">{t.name}</p>
                                </div>
                            </label>
                        ))}
                    </div>
                    {typeError && <p className="text-accent text-xs font-semibold mb-4">{typeError}</p>}

                    <div className="grid md:grid-cols-2 gap-4">
                        <div className="md:col-span-2">
                            <label htmlFor="org_name" className={labelClass}>Organisation name *</label>
                            <input id="org_name" name="org_name" type="text" required placeholder="Your company or event brand name" className={inputClass} />
                        </div>
                        <div>
                            <label htmlFor="org_role" className={labelClass}>Your role / title</label>
                            <input id="org_role" name="org_role" type="text" placeholder="e.g. Event Manager, Promoter" className={inputClass} />
                        </div>
                        <div>
                            <label htmlFor="org_website" className={labelClass}>Website</label>
                            <input id="org_website" name="org_website" type="url" placeholder="https://" className={inputClass} />
                        </div>
                        <div className="md:col-span-2">
                            <label htmlFor="org_description" className={labelClass}>What kind of events do you run? *</label>
                            <textarea id="org_description" name="org_description" required rows={3} placeholder="Tell us about your events…" className={`${inputClass} resize-none`} />
                        </div>
                        <div className="md:col-span-2">
                            <label htmlFor="org_monthly_events" className={labelClass}>Expected monthly events *</label>
                            <ThemedSelect id="org_monthly_events" name="org_monthly_events" required value={monthlyEvents} onChange={e => setMonthlyEvents(e.target.value)} className="w-full">
                                <option value="">Select…</option>
                                <option value="1-2">1–2 events</option>
                                <option value="3-5">3–5 events</option>
                                <option value="6-10">6–10 events</option>
                                <option value="10+">10+ events</option>
                            </ThemedSelect>
                        </div>
                    </div>

                    <div className="rounded-2xl border border-border bg-card p-4 mt-4">
                        <div className="flex items-center justify-between gap-4">
                            <div>
                                <p className="text-sm font-bold">VAT registered</p>
                                <p className="text-xs text-muted">Switch on if your organisation is registered for VAT.</p>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={vatRegistered}
                                onClick={() => setVatRegistered(!vatRegistered)}
                                className={`w-11 h-6 rounded-full relative shrink-0 transition-colors ${vatRegistered ? 'bg-accent' : 'bg-border'}`}
                            >
                                <span className={`absolute top-[3px] w-[18px] h-[18px] rounded-full bg-white shadow transition-all ${vatRegistered ? 'left-[23px]' : 'left-[3px]'}`} />
                            </button>
                        </div>
                        {vatRegistered && (
                            <div className="mt-4">
                                <label htmlFor="org_vat_number" className={labelClass}>VAT number</label>
                                <input id="org_vat_number" name="org_vat_number" type="text" className={`${inputClass} font-mono bg-background`} placeholder="GB123456789" />
                            </div>
                        )}
                    </div>
                </section>

                <div className="border-t border-border" />

                <label className="flex items-start gap-3 cursor-pointer">
                    <input type="checkbox" checked={agreedTerms} onChange={e => setAgreedTerms(e.target.checked)} className="mt-1 w-4 h-4 accent-[#E63950]" />
                    <span className="text-sm text-muted leading-relaxed">
                        I agree to the <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-accent font-semibold hover:underline">Terms &amp; Conditions</a> (including the Event Organiser and Attendee Data Protection sections) and confirm I am authorised to create events on behalf of this organisation.
                    </span>
                </label>

                {error && <p className="text-xs font-semibold text-accent">{error}</p>}

                <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 rounded-full bg-accent text-white font-semibold shadow-glow hover:brightness-110 transition disabled:opacity-60 disabled:shadow-none"
                >
                    {submitting ? 'Creating Account...' : 'Create Organiser Account'}
                </button>
            </form>
        </>
    )
}
