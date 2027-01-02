'use client'

import { useState, useEffect } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/client'
import { validateImageFile, prepareImage, storagePathFromUrl, friendlyUploadError } from '@/lib/compress-image'
import { isPlausibleUrl, normaliseSocialLink } from '@/lib/validate-url'
import { DEFAULT_ORGANISER_NOTIFICATION_PREFS, parseOrganiserNotificationPrefs, type OrganiserNotificationPrefs } from '@/lib/organiser-notification-prefs'
import type { OrganiserProfile } from '@/types'

// The eight platforms shown in the design. Anything else already stored in social_links (e.g. "website") is preserved.
const PLATFORMS = [
    { key: 'instagram', label: 'Instagram', icon: '📷', placeholder: 'https://instagram.com/yourpage' },
    { key: 'facebook', label: 'Facebook', icon: '👥', placeholder: 'https://facebook.com/yourpage' },
    { key: 'tiktok', label: 'TikTok', icon: '🎵', placeholder: 'https://tiktok.com/@yourpage' },
    { key: 'youtube', label: 'YouTube', icon: '▶️', placeholder: 'https://youtube.com/@yourchannel' },
    { key: 'twitter', label: 'X (Twitter)', icon: '𝕏', placeholder: 'https://x.com/yourhandle' },
    { key: 'linkedin', label: 'LinkedIn', icon: '💼', placeholder: 'https://linkedin.com/in/yourprofile' },
    { key: 'spotify', label: 'Spotify', icon: '🎧', placeholder: 'https://open.spotify.com/artist/...' },
    { key: 'soundcloud', label: 'SoundCloud', icon: '☁️', placeholder: 'https://soundcloud.com/yourpage' },
]

type OrganiserWithExtras = OrganiserProfile & {
    cover_url?: string | null
    social_instagram?: string | null
    social_facebook?: string | null
    social_website?: string | null
    location?: string | null
    social_links?: Record<string, string> | null
}

const ACCOUNT_TYPES: Record<string, string> = {
    individual: 'Individual',
    artist: 'Artist / Performer',
    club_venue: 'Club / Venue',
    event_company: 'Event Company',
    charity: 'Charity / Community',
    education: 'Education',
}

const card = 'bg-card rounded-2xl shadow-card p-6 mb-6'
const cardTitle = 'text-sm font-semibold mb-4'
const labelClass = 'text-xs text-muted uppercase tracking-wider mb-1.5 block'
const inputClass = 'w-full bg-background border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25'
const saveBtn = 'bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold mt-4 disabled:opacity-60'
const modalInput = 'w-full bg-background border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25'

function Toggle({ checked, onChange, label, padded, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; padded?: boolean; disabled?: boolean }) {
    return (
        <div className={`flex items-center justify-between ${padded ? 'py-3' : 'py-2'}`}>
            <p className="text-sm">{label}</p>
            <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={label}
                disabled={disabled}
                onClick={() => onChange(!checked)}
                className={`w-10 h-6 rounded-full relative transition-colors disabled:opacity-50 ${checked ? 'bg-accent' : 'bg-border'}`}
            >
                <span className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-all ${checked ? 'right-1' : 'left-1'}`} />
            </button>
        </div>
    )
}

interface SettingsClientProps {
    organiser: OrganiserProfile
    stripeConnectEnabled?: boolean
    aiAppsEnabled?: boolean
}

export function SettingsClient({ organiser: organiserProp, stripeConnectEnabled = false, aiAppsEnabled = false }: SettingsClientProps) {
    const organiser = organiserProp as OrganiserWithExtras
    const router = useRouter()
    const searchParams = useSearchParams()

    // ── Identity verification ──────────────────────────────────────────────
    const [identityStatus, setIdentityStatus] = useState(organiser.identity_status ?? null)
    const [identityVerifiedAt] = useState(organiser.identity_verified_at)
    const [identityFailureReason] = useState(organiser.identity_failure_reason)
    const [identityStarting, setIdentityStarting] = useState(false)
    const [identityToast, setIdentityToast] = useState<string | null>(null)

    useEffect(() => {
        if (searchParams.get('identity') === 'done') {
            setIdentityToast('We’re processing your verification — this usually completes in a few seconds.')
            // Clear the query param without triggering a server roundtrip
            const newParams = new URLSearchParams(searchParams.toString())
            newParams.delete('identity')
            router.replace(`/organiser/settings${newParams.toString() ? `?${newParams.toString()}` : ''}#identity`)
            const t = setTimeout(() => setIdentityToast(null), 6000)
            return () => clearTimeout(t)
        }
    }, [searchParams, router])

    async function handleStartIdentity() {
        setIdentityStarting(true)
        try {
            const res = await fetch('/api/organiser/identity/start', { method: 'POST' })
            const json = await res.json()
            if (!res.ok || !json.url) {
                setIdentityToast(json.error || 'Could not start verification. Try again.')
                setIdentityStarting(false)
                return
            }
            setIdentityStatus('processing')
            window.location.href = json.url
        } catch {
            setIdentityToast('Network error — try again.')
            setIdentityStarting(false)
        }
    }

    const [identityRefreshing, setIdentityRefreshing] = useState(false)
    async function handleRefreshIdentity() {
        setIdentityRefreshing(true)
        try {
            const res = await fetch('/api/organiser/identity/refresh', { method: 'POST' })
            const json = await res.json()
            if (!res.ok) {
                setIdentityToast(json.error || 'Could not refresh status.')
                setIdentityRefreshing(false)
                return
            }
            // Status changed — reload the page so the section re-renders with fresh data
            if (json.status && json.status !== identityStatus) {
                router.refresh()
            } else {
                setIdentityToast('Still processing — give it another moment.')
            }
            setIdentityRefreshing(false)
        } catch {
            setIdentityToast('Network error — try again.')
            setIdentityRefreshing(false)
        }
    }

    // ── Profile ────────────────────────────────────────────────────────────
    const [orgName, setOrgName] = useState(organiser.org_name)
    const [slug, setSlug] = useState(organiser.slug)
    const [description, setDescription] = useState(organiser.description || '')
    const [website, setWebsite] = useState(organiser.website || '')
    const [location, setLocation] = useState(organiser.location || '')
    const [logoUrl, setLogoUrl] = useState(organiser.logo_url || '')
    const [logoUploading, setLogoUploading] = useState(false)
    const [coverUrl, setCoverUrl] = useState(organiser.cover_url || '')
    const [coverUploading, setCoverUploading] = useState(false)
    const [profileSaving, setProfileSaving] = useState(false)
    const [profileSaved, setProfileSaved] = useState(false)

    // ── Social links (the eight design platforms; legacy Instagram/Facebook columns kept in sync) ──
    const [socialInputs, setSocialInputs] = useState<Record<string, string>>(() => {
        const existing = organiser.social_links || {}
        const init: Record<string, string> = {}
        for (const p of PLATFORMS) init[p.key] = existing[p.key] || ''
        if (!init.instagram) init.instagram = organiser.social_instagram || ''
        if (!init.facebook) init.facebook = organiser.social_facebook || ''
        return init
    })
    const [socialSaving, setSocialSaving] = useState(false)
    const [socialSaved, setSocialSaved] = useState(false)

    // ── VAT ────────────────────────────────────────────────────────────────
    const [vatRegistered, setVatRegistered] = useState(organiser.vat_registered)
    const [vatNumber, setVatNumber] = useState(organiser.vat_number || '')
    const [vatSaving, setVatSaving] = useState(false)
    const [vatSaved, setVatSaved] = useState(false)

    // ── Notifications (UI only — these toggles are not persisted, as before) ──
    const [notifyDailySummary, setNotifyDailySummary] = useState(false)
    const [notifyPayout, setNotifyPayout] = useState(true)

    // DEV-45: in-app alert switches, saved as soon as they're flipped. Read separately so the
    // page still works if migration 095 (notification_prefs column) hasn't been applied yet.
    const [alertPrefs, setAlertPrefs] = useState<OrganiserNotificationPrefs>(DEFAULT_ORGANISER_NOTIFICATION_PREFS)
    const [alertPrefsSaved, setAlertPrefsSaved] = useState(false)
    // Switches stay disabled until the saved prefs are read, so a click can't save the
    // defaults over the organiser's real choice for the other switch.
    const [alertPrefsLoaded, setAlertPrefsLoaded] = useState(false)
    useEffect(() => {
        const supabase = createClient()
        supabase.from('organiser_profiles').select('notification_prefs').eq('id', organiser.id).maybeSingle()
            .then(({ data, error }) => {
                if (error) { console.error('[Settings] notification prefs read failed:', error.message); return }
                setAlertPrefs(parseOrganiserNotificationPrefs((data as { notification_prefs?: unknown } | null)?.notification_prefs))
                setAlertPrefsLoaded(true)
            })
    }, [organiser.id])

    async function setAlertPref(key: keyof OrganiserNotificationPrefs, value: boolean) {
        if (!alertPrefsLoaded) return
        const previous = alertPrefs
        const next = { ...alertPrefs, [key]: value }
        setAlertPrefs(next)
        const ok = await updateProfile('alerts', { notification_prefs: next })
        if (ok) flash(setAlertPrefsSaved)
        else setAlertPrefs(previous)
    }

    // ── Payout method (bank transfer is the legacy route; Connect is the standard one) ──
    const [bankAccountName, setBankAccountName] = useState(organiser.bank_account_name || '')
    const [bankSortCode, setBankSortCode] = useState(organiser.bank_sort_code || '')
    const [bankAccountNumber, setBankAccountNumber] = useState(organiser.bank_account_number || '')
    const [payoutSaving, setPayoutSaving] = useState(false)
    const [payoutSaved, setPayoutSaved] = useState(false)
    const [disconnecting, setDisconnecting] = useState(false)

    // ── Analytics ──────────────────────────────────────────────────────────
    const [metaPixelId, setMetaPixelId] = useState(organiser.meta_pixel_id || '')
    const [analyticsSaving, setAnalyticsSaving] = useState(false)
    const [analyticsSaved, setAnalyticsSaved] = useState(false)

    // ── Danger zone ────────────────────────────────────────────────────────
    const [showCloseModal, setShowCloseModal] = useState(false)
    const [closingAccount, setClosingAccount] = useState(false)
    const [closeError, setCloseError] = useState<string | null>(null)
    const [showDeleteModal, setShowDeleteModal] = useState(false)
    const [deletingAccount, setDeletingAccount] = useState(false)
    const [deleteError, setDeleteError] = useState<string | null>(null)
    const [deleteReason, setDeleteReason] = useState('')
    const [deleteRequestSubmitted, setDeleteRequestSubmitted] = useState(false)

    // One error line per section, so a failed save is never reported as "Saved ✓"
    const [errors, setErrors] = useState<Record<string, string>>({})
    const setErr = (key: string, msg: string) => setErrors(prev => ({ ...prev, [key]: msg }))

    // Runs a profile update and reports success/failure
    async function updateProfile(section: string, values: Record<string, unknown>, errorOverrides?: Record<string, string>): Promise<boolean> {
        setErr(section, '')
        const supabase = createClient()
        const { error } = await supabase.from('organiser_profiles').update(values).eq('id', organiser.id)
        if (error) {
            console.error(`[Settings] ${section} save failed:`, error)
            setErr(section, (error.code && errorOverrides?.[error.code]) || 'Could not save. Please try again.')
            return false
        }
        return true
    }

    // Lowercase, hyphenated handle — matches what the public organiser URL accepts
    function slugify(value: string): string {
        return value
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '')
    }

    function flash(setter: (v: boolean) => void) {
        setter(true)
        setTimeout(() => setter(false), 2000)
    }

    async function saveProfile(e: React.FormEvent) {
        e.preventDefault()
        if (website.trim() && !isPlausibleUrl(website)) {
            setErr('profile', 'That website link doesn’t look valid.')
            return
        }
        const cleanSlug = slugify(slug)
        if (cleanSlug.length < 3) {
            setErr('profile', 'Your public page handle needs at least 3 characters.')
            return
        }
        setProfileSaving(true)
        const ok = await updateProfile(
            'profile',
            { org_name: orgName, slug: cleanSlug, description, website, location: location || null },
            { '23505': 'That handle is already taken — try another.' }
        )
        if (ok) { setSlug(cleanSlug); flash(setProfileSaved) }
        setProfileSaving(false)
    }

    async function saveSocialLinks() {
        // DEV-21: each link must be on that platform's own site with a profile path; a bare
        // @handle is turned into the full link.
        const cleaned: Record<string, string> = {}
        for (const p of PLATFORMS) {
            const v = normaliseSocialLink(p.key, socialInputs[p.key] || '')
            if (v === null) {
                setErr('social', `Your ${p.label} link doesn’t look valid. Paste the full link to your ${p.label} page, e.g. ${p.placeholder}`)
                return
            }
            cleaned[p.key] = v
        }
        setSocialInputs(prev => ({ ...prev, ...cleaned }))
        setSocialSaving(true)
        // Keep anything stored under other keys (e.g. "website"); replace the eight platforms from the form
        const preserved = { ...(organiser.social_links || {}) }
        for (const p of PLATFORMS) delete preserved[p.key]
        const linksToSave: Record<string, string> = { ...preserved }
        for (const p of PLATFORMS) {
            if (cleaned[p.key]) linksToSave[p.key] = cleaned[p.key]
        }
        const ok = await updateProfile('social', {
            social_links: linksToSave,
            social_instagram: cleaned.instagram || null,
            social_facebook: cleaned.facebook || null,
        })
        if (ok) flash(setSocialSaved)
        setSocialSaving(false)
    }

    async function saveVat() {
        setVatSaving(true)
        const ok = await updateProfile('vat', { vat_registered: vatRegistered, vat_number: vatRegistered ? vatNumber : null })
        if (ok) flash(setVatSaved)
        setVatSaving(false)
    }

    async function savePayoutMethod(e: React.FormEvent) {
        e.preventDefault()
        setPayoutSaving(true)
        setErr('payout', '')
        // Bank details are validated, audit-logged and emailed by the server — never written from the browser.
        try {
            const res = await fetch('/api/organiser/bank-details', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: bankAccountName,
                    sortCode: bankSortCode,
                    accountNumber: bankAccountNumber,
                    // Organisers connected to Stripe keep being paid via Stripe; the details are just kept on file.
                    useForPayouts: !organiser.stripe_account_id,
                }),
            })
            const data = await res.json().catch(() => null) as { error?: string } | null
            if (!res.ok) {
                setErr('payout', data?.error || 'Could not save your bank details. Please try again.')
            } else {
                flash(setPayoutSaved)
                router.refresh()
            }
        } catch (err) {
            console.error('[Settings] bank details save failed:', err)
            setErr('payout', 'Could not save your bank details. Please try again.')
        }
        setPayoutSaving(false)
    }

    async function switchToBank() {
        if (!window.confirm('Switch to bank transfer? New ticket sales will no longer be paid to your Stripe account. Earnings from sales already paid via Stripe are not affected.')) return
        setDisconnecting(true)
        setErr('payout', '')
        try {
            const res = await fetch('/api/organiser/disconnect-stripe', { method: 'POST' })
            const data = await res.json().catch(() => null) as { error?: string } | null
            if (!res.ok) {
                setErr('payout', data?.error || 'Could not switch your payout method. Please try again.')
            } else {
                router.refresh()
            }
        } catch (err) {
            console.error('[Settings] Stripe disconnect failed:', err)
            setErr('payout', 'Could not switch your payout method. Please try again.')
        }
        setDisconnecting(false)
    }

    async function saveAnalytics() {
        setAnalyticsSaving(true)
        const ok = await updateProfile('analytics', { meta_pixel_id: metaPixelId.trim() || null })
        if (ok) flash(setAnalyticsSaved)
        setAnalyticsSaving(false)
    }

    async function uploadLogo(e: React.ChangeEvent<HTMLInputElement>) {
        const input = e.target
        const file = input.files?.[0]
        if (!file) return
        setErr('logo', '')
        const invalid = validateImageFile(file)
        if (invalid) { setErr('logo', invalid); input.value = ''; return }
        setLogoUploading(true)
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) { setLogoUploading(false); input.value = ''; return }
        const { blob, mime, ext } = await prepareImage(file, 400)
        // New file name every time: a reused name is served from the CDN cache for up to an hour.
        const path = `${user.id}/logo-${Date.now()}.${ext}`
        const { error } = await supabase.storage.from('organiser-logos').upload(path, blob, { contentType: mime })
        if (error) { setErr('logo', friendlyUploadError(error)); setLogoUploading(false); input.value = ''; return }
        const { data: urlData } = supabase.storage.from('organiser-logos').getPublicUrl(path)
        const url = urlData.publicUrl
        const { data: saved, error: orgErr } = await supabase.from('organiser_profiles').update({ logo_url: url }).eq('id', organiser.id).select('id')
        if (orgErr || !saved?.length) {
            console.error('Logo save failed:', orgErr)
            setErr('logo', 'The image uploaded but your profile could not be updated. Please try again.')
            setLogoUploading(false); input.value = ''; return
        }
        const { error: avErr } = await supabase.from('profiles').update({ avatar_url: url }).eq('id', user.id)
        if (avErr) console.error('Avatar sync failed:', avErr)
        const oldPath = storagePathFromUrl(logoUrl, 'organiser-logos')
        if (oldPath && oldPath !== path) void supabase.storage.from('organiser-logos').remove([oldPath])
        setLogoUrl(url)
        setLogoUploading(false)
        input.value = ''
    }

    async function uploadCover(e: React.ChangeEvent<HTMLInputElement>) {
        const input = e.target
        const file = input.files?.[0]
        if (!file) return
        setErr('cover', '')
        const invalid = validateImageFile(file)
        if (invalid) { setErr('cover', invalid); input.value = ''; return }
        setCoverUploading(true)
        const supabase = createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) { setCoverUploading(false); input.value = ''; return }
        const { blob, mime, ext } = await prepareImage(file, 1600)
        const path = `${user.id}/cover-${Date.now()}.${ext}`
        const { error } = await supabase.storage.from('organiser-covers').upload(path, blob, { contentType: mime })
        if (error) { setErr('cover', friendlyUploadError(error)); setCoverUploading(false); input.value = ''; return }
        const { data: urlData } = supabase.storage.from('organiser-covers').getPublicUrl(path)
        const url = urlData.publicUrl
        const { data: saved, error: saveErr } = await supabase.from('organiser_profiles').update({ cover_url: url }).eq('id', organiser.id).select('id')
        if (saveErr || !saved?.length) {
            console.error('Cover save failed:', saveErr)
            setErr('cover', 'The image uploaded but your profile could not be updated. Please try again.')
            setCoverUploading(false); input.value = ''; return
        }
        const oldPath = storagePathFromUrl(coverUrl, 'organiser-covers')
        if (oldPath && oldPath !== path) void supabase.storage.from('organiser-covers').remove([oldPath])
        setCoverUrl(url)
        setCoverUploading(false)
        input.value = ''
    }

    async function handleCloseAccount() {
        setClosingAccount(true)
        setCloseError(null)
        const res = await fetch('/api/organiser/close-account', { method: 'POST' })
        if (res.ok) {
            window.location.href = '/'
        } else {
            setClosingAccount(false)
            setCloseError('Something went wrong. Please try again.')
        }
    }

    async function handleDeleteAccount() {
        if (!deleteReason.trim()) {
            setDeleteError('Please tell us why you want to delete your account.')
            return
        }
        setDeletingAccount(true)
        setDeleteError(null)
        const res = await fetch('/api/organiser/delete-account', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: deleteReason }),
        })
        setDeletingAccount(false)
        if (res.ok) {
            setDeleteRequestSubmitted(true)
        } else {
            const json = await res.json().catch(() => ({}))
            setDeleteError(json.error || 'Something went wrong. Please try again.')
        }
    }

    const initials = (orgName || 'O').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()
    const showConnectBlock = stripeConnectEnabled || organiser.payout_method === 'stripe_connect'
    const connectVerified = !!organiser.stripe_account_id && organiser.stripe_charges_enabled && organiser.stripe_payouts_enabled

    return (
        <>
            {/* Organisation Profile */}
            <form onSubmit={saveProfile} className={card}>
                <h2 className={cardTitle}>Organisation Profile</h2>

                <div className="flex items-center gap-4 mb-5">
                    {logoUrl ? (
                        <Image src={logoUrl} alt="Logo" width={64} height={64} className="w-16 h-16 rounded-xl object-cover border border-border shrink-0" />
                    ) : (
                        <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-warm-orange to-accent flex items-center justify-center text-white font-heading text-xl shrink-0">{initials}</div>
                    )}
                    <label className="cursor-pointer bg-background border border-border rounded-xl px-4 py-2 text-sm font-medium hover:bg-border transition-colors">
                        {logoUploading ? 'Uploading...' : 'Upload Logo'}
                        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadLogo} className="hidden" />
                    </label>
                </div>
                {errors.logo && <p className="text-warm-red text-xs mb-3">{errors.logo}</p>}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className={labelClass}>Account Type</label>
                        <input
                            value={ACCOUNT_TYPES[organiser.organiser_type] || 'Individual'}
                            disabled
                            readOnly
                            className="w-full bg-border border border-border rounded-xl px-4 py-2.5 text-sm text-muted"
                        />
                    </div>
                    <div>
                        <label className={labelClass}>Organisation Name</label>
                        <input type="text" value={orgName} onChange={e => setOrgName(e.target.value)} required className={inputClass} />
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Public Page Handle</label>
                        <div className="flex items-center gap-1.5">
                            <span className="text-muted text-sm whitespace-nowrap">/organisers/</span>
                            <input
                                type="text"
                                value={slug}
                                onChange={e => setSlug(slugify(e.target.value))}
                                minLength={3}
                                maxLength={60}
                                required
                                className={inputClass}
                            />
                        </div>
                        <p className="text-xs text-muted mt-1">Lowercase letters, numbers and hyphens only. This is your public events page URL — changing it breaks any links already shared.</p>
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Website URL</label>
                        <input type="url" value={website} onChange={e => setWebsite(e.target.value)} placeholder="https://" className={inputClass} />
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Location / City</label>
                        <input type="text" value={location} onChange={e => setLocation(e.target.value)} placeholder="London, UK" className={inputClass} />
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Bio</label>
                        <textarea
                            value={description}
                            onChange={e => setDescription(e.target.value)}
                            rows={3}
                            maxLength={300}
                            placeholder="Tell people about yourself or your organisation..."
                            className={inputClass}
                        />
                        <p className="text-xs text-muted mt-1 text-right">{description.length}/300</p>
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Cover Photo</label>
                        <div className="relative aspect-[3/1] max-h-32 rounded-xl overflow-hidden border border-border mb-3 bg-gradient-to-br from-warm-orange to-accent">
                            {coverUrl && <Image src={coverUrl} alt="Cover" fill sizes="(min-width: 1024px) 70vw, 100vw" className="object-cover" />}
                            {!coverUrl && <span className="absolute inset-0 flex items-center justify-center text-xs text-white/80">No cover photo</span>}
                        </div>
                        <div className="flex items-center gap-3 flex-wrap">
                            <label className="cursor-pointer bg-background border border-border rounded-xl px-4 py-2 text-sm font-medium hover:bg-border transition-colors">
                                {coverUploading ? 'Uploading...' : 'Change Cover Photo'}
                                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadCover} className="hidden" />
                            </label>
                            <span className="text-xs text-muted">Recommended: 1200 x 400px (3:1 ratio). Max 5MB. JPG, PNG or WebP.</span>
                        </div>
                        {errors.cover && <p className="text-warm-red text-xs mt-2">{errors.cover}</p>}
                    </div>
                </div>
                {errors.profile && <p className="text-warm-red text-xs mt-3">{errors.profile}</p>}
                <button type="submit" disabled={profileSaving} className={saveBtn}>
                    {profileSaved ? 'Saved ✓' : profileSaving ? 'Saving...' : 'Save Profile'}
                </button>
            </form>

            {/* Social Links */}
            <div className={card}>
                <h2 className={cardTitle}>Social Links</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {PLATFORMS.map(p => (
                        <div key={p.key}>
                            <label className={labelClass}>{p.icon} {p.label}</label>
                            <input
                                type="url"
                                value={socialInputs[p.key] || ''}
                                onChange={e => setSocialInputs(prev => ({ ...prev, [p.key]: e.target.value }))}
                                placeholder={p.placeholder}
                                className={inputClass}
                            />
                        </div>
                    ))}
                </div>
                <p className="text-muted text-xs mt-3">We check each link points to the right site, but can’t tell if the page exists. Open your public page after saving to make sure every link works.</p>
                {errors.social && <p className="text-warm-red text-xs mt-3">{errors.social}</p>}
                <button type="button" onClick={saveSocialLinks} disabled={socialSaving} className={saveBtn}>
                    {socialSaved ? 'Saved ✓' : socialSaving ? 'Saving...' : 'Save Social Links'}
                </button>
            </div>

            {/* VAT Settings */}
            <div className={card}>
                <h2 className={cardTitle}>VAT Settings</h2>
                <Toggle checked={vatRegistered} onChange={setVatRegistered} label="VAT Registered" />
                {vatRegistered && (
                    <div className="mt-3">
                        <label className={labelClass}>VAT Number</label>
                        <input
                            type="text"
                            value={vatNumber}
                            onChange={e => setVatNumber(e.target.value)}
                            placeholder="GB123456789"
                            className="w-full sm:w-64 bg-background border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25"
                        />
                    </div>
                )}
                <p className="text-xs text-muted mt-3">VAT invoices will be generated for your payouts</p>
                {errors.vat && <p className="text-warm-red text-xs mt-3">{errors.vat}</p>}
                <button type="button" onClick={saveVat} disabled={vatSaving} className={saveBtn}>
                    {vatSaved ? 'Saved ✓' : vatSaving ? 'Saving...' : 'Save VAT Settings'}
                </button>
            </div>

            {/* Notification Preferences */}
            <div className={card}>
                <h2 className={cardTitle}>Notification Preferences</h2>
                <div className="flex flex-col divide-y divide-border">
                    <Toggle checked={alertPrefs.new_booking} onChange={v => setAlertPref('new_booking', v)} label="Alert me for each new booking" padded disabled={!alertPrefsLoaded} />
                    <Toggle checked={alertPrefs.stock_alerts} onChange={v => setAlertPref('stock_alerts', v)} label="Alert me when tickets are running low or sold out" padded disabled={!alertPrefsLoaded} />
                    <Toggle checked={notifyDailySummary} onChange={setNotifyDailySummary} label="Daily booking summary" padded />
                    <Toggle checked={notifyPayout} onChange={setNotifyPayout} label="Payout notifications" padded />
                </div>
                {alertPrefsSaved && <p className="text-warm-green text-xs mt-3">Saved ✓</p>}
                {errors.alerts && <p className="text-warm-red text-xs mt-3">{errors.alerts}</p>}
            </div>

            {/* Identity Verification */}
            <div id="identity" className={`${card} scroll-mt-28`}>
                <h2 className={cardTitle}>Identity Verification</h2>
                {identityToast && (
                    <div className="mb-4 bg-blue-500/10 text-blue-600 px-4 py-2.5 rounded-xl text-sm">{identityToast}</div>
                )}

                {identityStatus === 'verified' && identityVerifiedAt && (
                    <div className="space-y-2">
                        <span className="inline-flex items-center gap-2 text-xs font-semibold text-warm-green bg-warm-green/10 px-3 py-1.5 rounded-full">
                            ✓ Verified on {new Date(identityVerifiedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                        </span>
                        <p className="text-xs text-muted">Your identity is on file. You can request payouts whenever your balance is available.</p>
                    </div>
                )}

                {identityStatus === 'processing' && (
                    <div className="space-y-3">
                        <p className="text-sm">Verification in progress — Stripe is reviewing your submission.</p>
                        <p className="text-xs text-muted">This usually takes a few seconds. Click below to pull the latest status from Stripe.</p>
                        <button
                            type="button"
                            onClick={handleRefreshIdentity}
                            disabled={identityRefreshing}
                            className="bg-card border border-border px-4 py-2.5 rounded-xl text-xs font-semibold disabled:opacity-60"
                        >
                            {identityRefreshing ? 'Checking…' : 'Refresh status'}
                        </button>
                    </div>
                )}

                {identityStatus === 'requires_input' && (
                    <div className="space-y-3">
                        <p className="text-sm">Verification couldn&apos;t be completed.</p>
                        {identityFailureReason && (
                            <p className="text-xs text-muted">Reason: <span className="font-mono">{identityFailureReason}</span></p>
                        )}
                        <button type="button" onClick={handleStartIdentity} disabled={identityStarting} className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold disabled:opacity-60">
                            {identityStarting ? 'Starting…' : 'Try again'}
                        </button>
                    </div>
                )}

                {identityStatus === 'canceled' && (
                    <div className="space-y-3">
                        <p className="text-sm">Verification was canceled.</p>
                        <button type="button" onClick={handleStartIdentity} disabled={identityStarting} className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold disabled:opacity-60">
                            {identityStarting ? 'Starting…' : 'Verify Identity'}
                        </button>
                    </div>
                )}

                {(identityStatus === null || identityStatus === undefined) && (
                    <div className="space-y-3">
                        <p className="text-sm">Before you can request a payout, we need to verify your identity. This is a one-time check powered by Stripe Identity — selfie + a photo of a government ID.</p>
                        <p className="text-xs text-muted">Your data goes directly to Stripe. We only receive a verified / not-verified result.</p>
                        <button type="button" onClick={handleStartIdentity} disabled={identityStarting} className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold disabled:opacity-60">
                            {identityStarting ? 'Starting…' : 'Verify Identity'}
                        </button>
                    </div>
                )}
            </div>

            {/* Payout Method */}
            <div className={card}>
                <h2 className={cardTitle}>Payout Method</h2>

                {showConnectBlock && (
                    <>
                        <p className="text-xs text-muted mb-4">
                            Hexlura pays organisers via Stripe Connect. As part of connecting, Stripe verifies your identity and handles
                            transferring your earnings to your UK bank account automatically — no bank or ID details are stored with us.
                        </p>
                        {!organiser.stripe_account_id ? (
                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 bg-warm-yellow/10 rounded-xl">
                                <div>
                                    <p className="text-sm font-medium">Not connected yet</p>
                                    <p className="text-xs text-muted mt-0.5">You&apos;ll be redirected to Stripe to verify your identity and set up payouts</p>
                                </div>
                                {stripeConnectEnabled && (
                                    <a href="/api/stripe/connect" className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap text-center">Connect with Stripe</a>
                                )}
                            </div>
                        ) : connectVerified ? (
                            <div className="flex items-center justify-between gap-3 p-4 bg-background rounded-xl">
                                <div className="flex items-center gap-3">
                                    <span className="w-9 h-9 rounded-lg bg-warm-green/10 flex items-center justify-center text-warm-green shrink-0">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 6 9 17l-5-5" /></svg>
                                    </span>
                                    <div>
                                        <p className="text-sm font-medium">Stripe Connect</p>
                                        <p className="text-xs text-muted">Connected &amp; verified · Payouts active</p>
                                    </div>
                                </div>
                                <a href="https://dashboard.stripe.com" target="_blank" rel="noopener noreferrer" className="text-xs text-accent font-semibold hover:underline whitespace-nowrap">Manage in Stripe →</a>
                            </div>
                        ) : (
                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 bg-warm-red/10 rounded-xl">
                                <div>
                                    <p className="text-sm font-medium">Action needed</p>
                                    <p className="text-xs text-muted mt-0.5">Stripe needs more information before payouts can be activated</p>
                                </div>
                                <a href="https://dashboard.stripe.com" target="_blank" rel="noopener noreferrer" className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap text-center">Finish on Stripe</a>
                            </div>
                        )}

                        {organiser.stripe_account_id && (
                            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mt-3">
                                <p className="text-xs text-muted">Prefer bank transfer? Save your bank details below first, then switch.</p>
                                <button
                                    type="button"
                                    onClick={switchToBank}
                                    disabled={disconnecting}
                                    className="text-warm-red text-xs font-semibold whitespace-nowrap disabled:opacity-60"
                                >
                                    {disconnecting ? 'Switching...' : 'Switch to bank transfer'}
                                </button>
                            </div>
                        )}
                    </>
                )}

                {/* Bank details are always editable: they are the payout method for organisers without Stripe, and
                    kept on file for connected organisers in case a payout ever has to be sent by bank transfer. */}
                {(
                    <form onSubmit={savePayoutMethod} className={showConnectBlock ? 'space-y-4 mt-6 pt-6 border-t border-border' : 'space-y-4'}>
                        {showConnectBlock && <p className="text-sm font-medium">{organiser.stripe_account_id ? 'Bank details' : 'Bank transfer (current method)'}</p>}
                        <p className="text-xs text-muted">
                            {organiser.stripe_account_id
                                ? 'Kept on file in case a payout is ever sent by bank transfer instead of Stripe. Any change is emailed to you and flagged to our team.'
                                : 'Admin manually transfers your earnings to your UK bank account. Any change is emailed to you and flagged to our team.'}
                        </p>
                        <div className="space-y-3">
                            <div>
                                <label className={labelClass}>Account Holder Name</label>
                                <input
                                    type="text"
                                    value={bankAccountName}
                                    onChange={e => setBankAccountName(e.target.value)}
                                    placeholder="Full name or company name"
                                    className={inputClass}
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={labelClass}>Sort Code</label>
                                    <input
                                        type="text"
                                        value={bankSortCode}
                                        onChange={e => setBankSortCode(e.target.value)}
                                        placeholder="00-00-00"
                                        maxLength={8}
                                        className={inputClass}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Account Number</label>
                                    <input
                                        type="text"
                                        value={bankAccountNumber}
                                        onChange={e => setBankAccountNumber(e.target.value)}
                                        placeholder="12345678"
                                        maxLength={8}
                                        className={inputClass}
                                    />
                                </div>
                            </div>
                            {organiser.bank_account_number && (
                                <p className="text-xs text-warm-green">✓ Bank details on file — ending {organiser.bank_account_number.slice(-4)}</p>
                            )}
                        </div>
                        {errors.payout && <p className="text-warm-red text-xs">{errors.payout}</p>}
                        <button type="submit" disabled={payoutSaving} className={saveBtn}>
                            {payoutSaved ? 'Saved ✓' : payoutSaving ? 'Saving...' : 'Save bank details'}
                        </button>
                    </form>
                )}
            </div>

            {/* Analytics & Tracking */}
            <div className={`${card} mt-6`}>
                <h2 className={cardTitle}>Analytics &amp; Tracking</h2>
                <label className={labelClass}>Meta (Facebook) Pixel ID</label>
                <input
                    type="text"
                    value={metaPixelId}
                    onChange={e => setMetaPixelId(e.target.value.replace(/\D/g, ''))}
                    placeholder="e.g. 1234567890"
                    maxLength={20}
                    className="w-full sm:w-80 bg-background border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25"
                />
                <p className="text-xs text-muted mt-2">Your Meta Pixel ID tracks conversions from your Facebook and Instagram ads. It fires on your event pages and at checkout.</p>
                {errors.analytics && <p className="text-warm-red text-xs mt-3">{errors.analytics}</p>}
                <button type="button" onClick={saveAnalytics} disabled={analyticsSaving} className={saveBtn}>
                    {analyticsSaved ? 'Saved ✓' : analyticsSaving ? 'Saving...' : 'Save'}
                </button>
            </div>

            {/* AI apps (MCP connector) */}
            {aiAppsEnabled && (
                <div className={`${card} mt-6`}>
                    <h2 className={cardTitle}>AI Apps</h2>
                    <p className="text-xs text-muted mb-4">Connect Claude or ChatGPT to check sales and manage events by chat. See which apps are connected and disconnect them.</p>
                    <a href="/organiser/settings/ai-apps" className="inline-block bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold">Manage AI apps</a>
                </div>
            )}

            {/* Danger Zone */}
            <div className="bg-card border-2 border-warm-red/20 rounded-2xl shadow-card p-6 mt-6">
                <h2 className="text-sm font-semibold text-accent mb-4">Danger Zone</h2>
                <div className="flex flex-col gap-6">
                    <div>
                        <p className="text-sm font-medium mb-1">Close Organiser Account</p>
                        <p className="text-sm text-muted mb-3">
                            Removes your organiser status. Your account remains active. You can reapply to create events in future.
                        </p>
                        <button type="button" onClick={() => { setShowCloseModal(true); setCloseError(null) }} className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold">
                            Close Organiser Account
                        </button>
                    </div>
                    <div className="border-t border-border pt-6">
                        <p className="text-sm font-medium mb-1">Delete Account Permanently</p>
                        <p className="text-sm text-muted mb-3">
                            Requests permanent deletion of your account and all associated data. Goes through
                            admin review — if you have events with confirmed bookings, those are refunded
                            automatically as part of approval.
                        </p>
                        <button
                            type="button"
                            onClick={() => { setShowDeleteModal(true); setDeleteError(null); setDeleteReason(''); setDeleteRequestSubmitted(false) }}
                            className="bg-accent text-white px-4 py-2.5 rounded-xl text-xs font-semibold"
                        >
                            Delete Account Permanently
                        </button>
                    </div>
                </div>
            </div>

            {/* Close Account modal */}
            {showCloseModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => { if (!closingAccount) setShowCloseModal(false) }} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <div className="relative bg-card rounded-2xl shadow-hover w-full max-w-sm p-6">
                        <h2 className="font-heading text-xl tracking-wide mb-3 uppercase">Close Organiser Account?</h2>
                        <p className="text-sm text-muted mb-5">This will remove your organiser status. This action cannot be undone.</p>
                        {closeError && <p className="text-warm-red text-xs mb-3">{closeError}</p>}
                        <div className="flex gap-3">
                            <button type="button" onClick={handleCloseAccount} disabled={closingAccount} className="bg-accent text-white px-4 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
                                {closingAccount ? 'Closing...' : 'Close Account'}
                            </button>
                            <button type="button" onClick={() => setShowCloseModal(false)} disabled={closingAccount} className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors disabled:opacity-60">
                                Cancel
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete Account modal */}
            {showDeleteModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => { if (!deletingAccount) setShowDeleteModal(false) }} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <div className="relative bg-card rounded-2xl shadow-hover w-full max-w-sm p-6">
                        {deleteRequestSubmitted ? (
                            <>
                                <h2 className="font-heading text-xl tracking-wide mb-3 uppercase">Request Submitted</h2>
                                <p className="text-sm text-muted mb-4">
                                    Your account remains active for now. Our team will review your request —
                                    if approved, any confirmed bookings on your events are refunded automatically
                                    before your account is deleted.
                                </p>
                                <button type="button" onClick={() => setShowDeleteModal(false)} className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors">Close</button>
                            </>
                        ) : (
                            <>
                                <h2 className="font-heading text-xl tracking-wide mb-3 uppercase">Request Account Deletion?</h2>
                                <p className="text-sm text-muted mb-4">
                                    This submits a request for admin review — your account is not deleted yet.
                                    If approved, your account, organiser profile, and events are permanently deleted;
                                    any confirmed bookings are refunded first.
                                </p>
                                <label className="text-xs font-semibold block mb-1.5">Why do you want to delete your account?</label>
                                <textarea
                                    value={deleteReason}
                                    onChange={e => setDeleteReason(e.target.value)}
                                    rows={3}
                                    placeholder="Required — this is shown to our review team"
                                    className={`${modalInput} mb-4`}
                                />
                                {deleteError && <p className="text-sm text-warm-red mb-4">{deleteError}</p>}
                                <div className="flex gap-3">
                                    <button type="button" onClick={handleDeleteAccount} disabled={deletingAccount} className="bg-accent text-white px-4 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60">
                                        {deletingAccount ? 'Submitting...' : 'Submit Request'}
                                    </button>
                                    <button type="button" onClick={() => setShowDeleteModal(false)} disabled={deletingAccount} className="bg-background border border-border px-4 py-2.5 rounded-xl text-sm font-medium hover:bg-border transition-colors disabled:opacity-60">
                                        Cancel
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
        </>
    )
}
