'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/client'
import { compressImage } from '@/lib/compress-image'
import type { Event, TicketType } from '@/types'
import dynamic from 'next/dynamic'
import { CATEGORIES } from '@/lib/config/categories'
import { DateTimePicker } from '@/components/organiser/DateTimePicker'
import { REFUND_POLICIES } from '@/lib/refund-policy'
import { DEFAULT_TRANSFER_CUTOFF_MINUTES, DEFAULT_TRANSFER_MAX, TRANSFER_CUTOFF_OPTIONS, TRANSFER_MAX_OPTIONS } from '@/lib/tickets/transfer'
import { ThemedSelect } from '@/components/ui/ThemedSelect'
import { isPlausibleUrl } from '@/lib/validate-url'
import { isLinkedTicket, requiredTicketIds, perLinkedTicket, PER_LINKED_MIN, PER_LINKED_MAX } from '@/lib/linked-tickets'
import { cleanFaqs, cleanLineup, type EventFaq, type LineupEntry } from '@/lib/event-extras'
import { EventExtrasEditor } from '@/components/organiser/EventExtrasEditor'

const RichTextEditor = dynamic(
    () => import('@/components/editor/RichTextEditor').then(m => m.RichTextEditor),
    { ssr: false, loading: () => <div className="h-48 bg-background border border-border rounded-xl animate-pulse" /> }
)
const GROUP_SIZE_MIN = 2
const GROUP_SIZE_MAX = 100
const GROUP_SIZE_MSG = `Group size must be a whole number from ${GROUP_SIZE_MIN} to ${GROUP_SIZE_MAX}`

// Linked tickets ("Child Entry"): rows refer to each other by a local key, because a ticket that
// isn't saved yet has no id. Saved rows use their id as the key; new rows get a temporary one.
let newTicketSeq = 0
const newTicketKey = () => `new-${++newTicketSeq}`
const PER_LINKED_MSG = `Free per ticket must be a whole number from ${PER_LINKED_MIN} to ${PER_LINKED_MAX}`

// The link fields of a row loaded from the DB (all off for an ordinary ticket, or before migration 097)
function linkFieldsFromDb(tt: { id: string; requires_ticket_type_ids?: string[] | null; per_linked_ticket?: number | null }) {
    const linked = isLinkedTicket(tt)
    const per = perLinkedTicket(tt)
    return {
        key: tt.id,
        linkedOn: linked,
        linkedKeys: requiredTicketIds(tt),
        perLinked: per,
        perLinkedStr: String(per),
        linkStored: linked || tt.per_linked_ticket != null,
    }
}

function groupSizeInvalid(tt: { is_group: boolean; group_size: number }) {
    return tt.is_group && !(Number.isInteger(tt.group_size) && tt.group_size >= GROUP_SIZE_MIN && tt.group_size <= GROUP_SIZE_MAX)
}

const UK_CITIES =['London', 'Manchester', 'Birmingham', 'Glasgow', 'Edinburgh', 'Leeds', 'Bristol', 'Liverpool', 'Newcastle', 'Cardiff', 'Sheffield', 'Nottingham']

function SectionTitle({ num, title, badge, inline = false }: { num: string; title: string; badge: string; inline?: boolean }) {
    return (
        <div className={`flex items-center gap-3 ${inline ? '' : 'mb-5'}`}>
            <span className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${badge}`}>{num}</span>
            <h2 className="font-heading text-xl tracking-wide">{title}</h2>
        </div>
    )
}

interface TicketTypeRow {
    id?: string
    name: string
    description: string
    price_pence: number
    quantity_total: number
    min_per_order: number
    max_per_order: number
    is_visible: boolean
    is_group: boolean
    group_size: number
    groupSizeStr: string
    // Set once the organiser edits the field, so legacy tickets saved with an
    // out-of-range size aren't flagged just by opening the page.
    groupSizeTouched?: boolean
    sort_order: number
    sale_starts_at: string
    sale_ends_at: string
    priceStr: string
    qtyStr: string
    // Linked ticket ("Only for buyers of other tickets")
    key: string
    linkedOn: boolean
    linkedKeys: string[]
    perLinked: number
    perLinkedStr: string
    // True when the DB row already has link values, so turning the switch off clears them.
    // Ordinary tickets never send the link fields, so they save exactly as before.
    linkStored: boolean
}

interface EventFormProps {
    organiserId: string
    event?: Event
    ticketTypes?: TicketType[]
    /** When false, shows the "Connect Stripe first" banner and disables Publish (drafts still save). Defaults to true. */
    stripeReady?: boolean
}

// Convert UTC ISO string → "YYYY-MM-DDTHH:mm" in Europe/London time for datetime-local inputs
function toDatetimeLocal(utcStr: string | null | undefined): string {
    if (!utcStr) return ''
    const d = new Date(utcStr)
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d)
    const p: Record<string, string> = {}
    parts.forEach(({ type, value }) => { p[type] = value })
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

// Convert datetime-local value (treated as Europe/London time) → UTC ISO string
function ukTimeToUTC(localStr: string): string | null {
    if (!localStr) return null
    const [datePart, timePart] = localStr.split('T')
    const [year, month, day] = datePart.split('-').map(Number)
    const [hour, minute] = timePart.split(':').map(Number)
    // Check London's UTC offset at noon on this date (noon is safely away from DST transitions)
    const noonUtc = new Date(Date.UTC(year, month - 1, day, 12, 0))
    const noonLondon = parseInt(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London', hour: 'numeric', hourCycle: 'h23',
    }).format(noonUtc))
    const londonOffset = noonLondon - 12 // 0 for GMT (winter), 1 for BST (summer)
    return new Date(Date.UTC(year, month - 1, day, hour - londonOffset, minute)).toISOString()
}

// Add `hours` to a datetime-local string, for defaulting the end date relative to the start.
// Treats the string as wall-clock time (not a real UTC conversion) - fine for a default suggestion.
function addHoursToLocal(localStr: string, hours: number): string {
    const [datePart, timePart] = localStr.split('T')
    const [year, month, day] = datePart.split('-').map(Number)
    const [hour, minute] = timePart.split(':').map(Number)
    const d = new Date(Date.UTC(year, month - 1, day, hour, minute))
    d.setUTCHours(d.getUTCHours() + hours)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

function toSlug(title: string) {
    return title.toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
}

function isGeneratedSlug(slug: string, title: string) {
    const base = toSlug(title)
    return slug === base || (!!base && slug.startsWith(base + '-')) || /-copy(-|$)/.test(slug)
}

function priceToPence(str: string) {
    const n = parseFloat(str)
    return isNaN(n) ? 0 : Math.round(n * 100)
}

function randomSlugSuffix() {
    return Math.random().toString(36).slice(2, 6)
}

// RLS blocks reads of other organisers' drafts, so slug availability can't be
// checked up front — collisions are handled by retrying the write with a
// suffixed slug when Postgres reports a unique violation (code 23505).
const PERMISSION_MSG = "Save failed: this account doesn't have permission to change this event. Only the organiser account that owns the event can edit it."

function friendlyDbError(error: { code?: string; message?: string } | null | undefined, action: string): string {
    if (!error) return `${action} failed — please try again`
    if (error.code === '23505') return `${action} failed: this event slug is already taken by another event. Change the Event Slug in section 02 and try again.`
    if (error.code === '42501' || (error.message || '').includes('row-level security')) return PERMISSION_MSG
    if (error.code === '23502') return `${action} failed: a required field (such as the start date) is still empty. Fill it in and try again.`
    return `${action} failed — please try again. Your changes have NOT been saved.`
}

const BANNER_MAX_ORIGINAL_BYTES = 15 * 1024 * 1024

// Turn a raw Supabase Storage error into something an organiser can act on.
function friendlyUploadError(error: { message?: string; statusCode?: string | number } | null | undefined): string {
    const msg = (error?.message || '').toLowerCase()
    const status = String(error?.statusCode ?? '')
    if (msg.includes('row-level security') || msg.includes('unauthorized') || status === '401' || status === '403')
        return "Upload not allowed — your session may have expired. Refresh the page, sign in again and retry."
    if (msg.includes('exceeded the maximum') || msg.includes('too large') || status === '413')
        return 'That image is too large. Please choose a smaller one (under 15MB).'
    if (msg.includes('failed to fetch') || msg.includes('network'))
        return 'Upload failed — check your internet connection and try again.'
    if (msg.includes('bucket not found') || status === '404')
        return 'Image storage is not available right now. Please contact support@hexlura.com.'
    return `Upload failed: ${error?.message || 'unexpected error'}. Please try again.`
}

// venue_address is stored as "street, city". When reopening the form we split the city back off — but only
// when it really is the stored city. (It used to chop whatever followed the last comma, so an address like
// "Unit 5, 12 High St" with no city lost "12 High St" on reopen and the next save made that permanent.)
function addressWithoutCity(address?: string | null, city?: string | null): string {
    const a = (address || '').trim()
    const c = (city || '').trim()
    if (!c) return a
    if (a.toLowerCase() === c.toLowerCase()) return ''
    if (a.toLowerCase().endsWith(`, ${c.toLowerCase()}`)) return a.slice(0, a.length - c.length - 2).trim()
    return a
}

// Inverse of the above. Doesn't append the city twice if the address already ends with it
// (older events stored "street, city" before the separate city field existed).
function joinAddress(address: string, city: string): string {
    const a = address.trim()
    const c = city.trim()
    if (!c) return a
    if (!a) return c
    if (a.toLowerCase().endsWith(c.toLowerCase())) return a
    return `${a}, ${c}`
}

// postcodes.io result -> the city we store. Greater London postcodes have no single matching
// admin_district (32 boroughs + City of London) — postcodes.io's broader "region" is "London" for
// all of them. Everywhere else, admin_district is the city/town; normalise the few that don't
// match their common name exactly.
const DISTRICT_ALIASES: Record<string, string> = {
    'City of Edinburgh': 'Edinburgh',
    'Bristol, City of': 'Bristol',
}
function townFromPostcodeResult(result: { region?: string | null; admin_district?: string | null; parish?: string | null }): string {
    const district = result.admin_district || result.parish || ''
    return result.region === 'London' ? 'London' : (DISTRICT_ALIASES[district] || district)
}

export function EventForm({ organiserId, event, ticketTypes: initTickets, stripeReady = true }: EventFormProps) {
    const router = useRouter()
    const isEdit = !!event
    // Once an event has left draft, its slug may already be shared publicly
    // (social posts, flyers). Lock it so a save can't silently break those
    // links — old links are also caught by a slug-history redirect as a
    // second line of defence, but preventing the change at the source is better.
    const slugLocked = isEdit && event?.status !== 'draft'
    // A brand-new event, or one still in draft. Anything else (published, ended, …) is "live":
    // it is already visible to buyers, so it gets "Save changes" instead of Publish and no auto-save.
    const isDraft = !isEdit || event?.status === 'draft'

    // Section 01
    const [title, setTitle] = useState(event?.title || '')
    const [category, setCategory] = useState(event?.category || '')
    const [tags, setTags] = useState((event?.tags || []).join(', '))
    const [description, setDescription] = useState(event?.description || '')
    const [bannerImages, setBannerImages] = useState<string[]>(
        event?.banner_images?.length ? event.banner_images : event?.banner_url ? [event.banner_url] : []
    )
    const [bannerUploading, setBannerUploading] = useState(false)
    const [bannerError, setBannerError] = useState('')
    const [youtubeUrl, setYoutubeUrl] = useState(event?.youtube_url || '')

    // Section 02
    const [slug, setSlug] = useState(event?.slug || '')
    const [startAt, setStartAt] = useState(toDatetimeLocal(event?.start_at))
    const [endAt, setEndAt] = useState(toDatetimeLocal(event?.end_at))
    const [checkinStartAt, setCheckinStartAt] = useState(toDatetimeLocal((event as (typeof event & { checkin_start_at?: string }))?.checkin_start_at))
    const [checkinEndAt, setCheckinEndAt] = useState(toDatetimeLocal((event as (typeof event & { checkin_end_at?: string }))?.checkin_end_at))
    const [venueName, setVenueName] = useState(event?.venue_name || '')
    const [venueAddress, setVenueAddress] = useState(addressWithoutCity(event?.venue_address, (event as (typeof event & { venue_city?: string | null }))?.venue_city))
    const [venueCity, setVenueCity] = useState((event as (typeof event & { venue_city?: string | null }))?.venue_city || '')
    const [venuePostcode, setVenuePostcode] = useState(event?.venue_postcode || '')
    const [venueLat, setVenueLat] = useState<number | null>((event as { venue_lat?: number | null })?.venue_lat ?? null)
    const [venueLng, setVenueLng] = useState<number | null>((event as { venue_lng?: number | null })?.venue_lng ?? null)
    // HX-19: keep the street address private until someone books (public sees the area only)
    const [hideAddress, setHideAddress] = useState(event?.hide_address ?? false)
    const [venueArea, setVenueArea] = useState(event?.venue_area || '')
    // HX-20: FAQs and line-up (migration 100)
    const [faqs, setFaqs] = useState<EventFaq[]>(cleanFaqs(event?.faqs))
    const [lineup, setLineup] = useState<LineupEntry[]>(cleanLineup(event?.lineup))
    // Only sent once the event row has these columns, or when the organiser used them, so saving
    // still works if the app ships before migration 100 is applied.
    const extrasFieldsKnown = !!event && 'faqs' in event
    const [postcodeStatus, setPostcodeStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
    const [postcodeMsg, setPostcodeMsg] = useState('')

    // Section 03 — Ticket Types
    const defaultTicket: TicketTypeRow = {
        name: 'General Admission', description: '', price_pence: 0, priceStr: '',
        quantity_total: 100, qtyStr: '100', min_per_order: 1, max_per_order: 10, is_visible: true, sort_order: 0,
        sale_starts_at: '', sale_ends_at: '', is_group: false, group_size: 1, groupSizeStr: '1',
        key: '', linkedOn: false, linkedKeys: [], perLinked: 1, perLinkedStr: '1', linkStored: false,
    }
    const [tickets, setTickets] = useState<TicketTypeRow[]>(
        initTickets?.map(tt => ({
            id: tt.id,
            name: tt.name,
            description: tt.description || '',
            price_pence: tt.price_pence,
            priceStr: (tt.price_pence / 100).toFixed(2),
            quantity_total: tt.quantity_total,
            qtyStr: String(tt.quantity_total || ''),
            min_per_order: tt.min_per_order || 1,
            max_per_order: tt.max_per_order,
            is_visible: tt.is_visible,
            sort_order: tt.sort_order,
            sale_starts_at: toDatetimeLocal(tt.sale_starts_at),
            sale_ends_at: toDatetimeLocal(tt.sale_ends_at),
            is_group: (tt as TicketType & { is_group?: boolean }).is_group ?? false,
            group_size: (tt as TicketType & { group_size?: number }).group_size ?? 1,
            groupSizeStr: String((tt as TicketType & { group_size?: number }).group_size ?? 1),
            ...linkFieldsFromDb(tt),
        })) || [{ ...defaultTicket, key: newTicketKey() }]
    )

    // Section 04
    const [maxTicketsPerOrder] = useState(event?.max_tickets_per_order || 10)
    const [minAge, setMinAge] = useState(event?.min_age || 0)
    const [refundPolicy, setRefundPolicy] = useState(event?.refund_policy || REFUND_POLICIES[2])
    // Ticket transfer (HX-03): buyers may send tickets to friends unless the organiser turns it off.
    const [transfersEnabled, setTransfersEnabled] = useState(event?.transfers_enabled ?? true)
    const [transferCutoff, setTransferCutoff] = useState(event?.transfer_cutoff_minutes ?? DEFAULT_TRANSFER_CUTOFF_MINUTES)
    const [transferMax, setTransferMax] = useState(event?.transfer_max ?? DEFAULT_TRANSFER_MAX)
    const transferFieldsKnown = !!event && 'transfers_enabled' in event
    const [ticketAvailability, setTicketAvailability] = useState<'on_sale' | 'coming_soon'>(event?.ticket_availability || 'on_sale')
    const [isUnlisted, setIsUnlisted] = useState(event?.is_unlisted ?? false)
    const [unlistedSaving, setUnlistedSaving] = useState(false)
    const [unlistedError, setUnlistedError] = useState('')

    async function toggleUnlisted() {
        if (!event?.id) return
        const next = !isUnlisted
        setUnlistedSaving(true)
        setUnlistedError('')
        const res = await fetch(`/api/organiser/events/${event.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_unlisted: next }),
        })
        if (res.ok) {
            setIsUnlisted(next)
        } else {
            const json = await res.json().catch(() => ({}))
            setUnlistedError(json.error || 'Failed to update.')
        }
        setUnlistedSaving(false)
    }

    const [showTicketPresetModal, setShowTicketPresetModal] = useState(false)
    const [anyDropdownOpen, setAnyDropdownOpen] = useState(false)
    useEffect(() => {
        function onThemedSelectOpenChange(e: CustomEvent<{ open: boolean }>) {
            setAnyDropdownOpen(e.detail.open)
        }
        window.addEventListener('themed-select:open-change', onThemedSelectOpenChange as EventListener)
        return () => window.removeEventListener('themed-select:open-change', onThemedSelectOpenChange as EventListener)
    }, [])

    const [saving, setSaving] = useState(false)
    const [saved, setSaved] = useState(false)
    const [dirty, setDirty] = useState(false)
    const dirtyMountedRef = useRef(false)
    const [saveError, setSaveError] = useState('')
    const [errors, setErrors] = useState<string[]>([])
    const [publishing, setPublishing] = useState(false)
    const autoSaveRef = useRef<ReturnType<typeof setInterval> | null>(null)
    const errorsRef = useRef<HTMLDivElement>(null)
    const replaceInputRef = useRef<HTMLInputElement>(null)
    const replaceIndexRef = useRef<number | null>(null)
    // What the database currently holds for the banner images, so we can tell the organiser when an
    // upload/replace/remove on screen hasn't been saved yet (uploading never saves the event by itself).
    const savedBannersRef = useRef<string>(JSON.stringify(
        event?.banner_images?.length ? event.banner_images : event?.banner_url ? [event.banner_url] : []
    ))
    // Remembers an event created mid-session so a failed save can be retried
    // without inserting a duplicate event (the `event` prop only updates after
    // navigation to the edit page).
    const createdEventIdRef = useRef<string | null>(null)

    // Auto-generate slug from title (only if not editing)
    useEffect(() => {
        if (!isEdit && title) setSlug(toSlug(title))
    }, [title, isEdit])

    // DEV-17: on a draft that's being edited (e.g. a duplicated "… (Copy)"), the link follows a
    // title change too, until the organiser types their own slug. Published events keep their
    // slug (slugLocked), so links already shared never change.
    // Starts "touched" when the saved slug looks hand-picked, so editing the title never
    // overwrites a link the organiser chose. Slugs we generate (the title's slug, that plus
    // a collision suffix, or an old "-copy-" duplicate slug) still follow the title.
    const slugTouchedRef = useRef(!!event?.slug && !isGeneratedSlug(event.slug, event.title || ''))
    const lastTitleRef = useRef(title)
    useEffect(() => {
        if (lastTitleRef.current === title) return
        lastTitleRef.current = title
        if (isEdit && !slugLocked && !slugTouchedRef.current && title) setSlug(toSlug(title))
    }, [title, isEdit, slugLocked])

    // If editing and no tickets were passed (e.g. not yet saved to DB), fetch them client-side
    useEffect(() => {
        if (!event?.id || tickets.length > 0) return
        const supabase = createClient()
        supabase.from('ticket_types').select('*').eq('event_id', event.id).order('sort_order').then(({ data }) => {
            if (data && data.length > 0) {
                setTickets(data.map(tt => ({
                    id: tt.id,
                    name: tt.name,
                    description: tt.description || '',
                    price_pence: tt.price_pence,
                    priceStr: (tt.price_pence / 100).toFixed(2),
                    quantity_total: tt.quantity_total,
                    qtyStr: String(tt.quantity_total || ''),
                    min_per_order: tt.min_per_order || 1,
                    max_per_order: tt.max_per_order,
                    is_visible: tt.is_visible,
                    sort_order: tt.sort_order,
                    sale_starts_at: toDatetimeLocal(tt.sale_starts_at),
                    sale_ends_at: toDatetimeLocal(tt.sale_ends_at),
                    is_group: (tt as Record<string, unknown>).is_group as boolean ?? false,
                    group_size: (tt as Record<string, unknown>).group_size as number ?? 1,
                    groupSizeStr: String((tt as Record<string, unknown>).group_size as number ?? 1),
                    ...linkFieldsFromDb(tt),
                })))
            }
        })
    }, [event?.id, tickets.length])

    // Auto-save every 30 seconds — drafts only. A live event must never change under buyers
    // because a half-finished edit happened to be auto-saved; those go out via "Save changes".
    // Needs a start date too — events.start_at is NOT NULL, and saving before it's set
    // produced a raw Postgres constraint-violation message on screen (DEV-27).
    useEffect(() => {
        if (!isDraft) return
        autoSaveRef.current = setInterval(() => {
            if (title && startAt) saveDraft()
        }, 30000)
        return () => { if (autoSaveRef.current) clearInterval(autoSaveRef.current) }
    }, [isDraft, title, startAt, description, tickets, saveDraft])

    const bannerUnsaved = JSON.stringify(bannerImages) !== savedBannersRef.current

    // Mark the form dirty on any edit after the initial load. Ticket-type edits are tracked
    // separately (via setDirty calls in addTicketFromPreset/updateTicket/removeTicket/reorder)
    // since `tickets` itself also changes on the async initial fetch, which isn't an edit.
    useEffect(() => {
        if (!dirtyMountedRef.current) { dirtyMountedRef.current = true; return }
        setDirty(true)
    }, [title, category, tags, description, youtubeUrl, startAt, endAt, checkinStartAt, checkinEndAt,
        venueName, venueAddress, venueCity, venuePostcode, minAge, refundPolicy, ticketAvailability,
        transfersEnabled, transferCutoff, transferMax, hideAddress, venueArea, faqs, lineup])

    // NEW-4: events saved without a city (copies made before the duplicate fix, and older events)
    // reopened with an empty required City. When that happens, fill it from the saved postcode
    // once, the same way the Look Up button does. Only the city is set; nothing is saved until
    // the organiser saves (or a draft autosaves).
    useEffect(() => {
        if (!event?.id || venueCity.trim()) return
        const pc = venuePostcode.trim()
        if (pc.length < 5) return
        let cancelled = false
        fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`)
            .then(res => res.json())
            .then(json => {
                if (cancelled || json?.status !== 200 || !json.result) return
                const town = townFromPostcodeResult(json.result)
                if (town) setVenueCity(prev => prev.trim() ? prev : town)
            })
            .catch(() => { /* leave the field for the organiser to fill */ })
        return () => { cancelled = true }
        // Run once on open; later edits use the Look Up button.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Don't let an organiser close the tab or refresh with changes that were never saved.
    useEffect(() => {
        if (!bannerUnsaved && !dirty) return
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
    }, [bannerUnsaved, dirty])

    // DEV-43 (recheck 9 Dec): beforeunload only covers closing/refreshing the tab. Leaving through
    // the app's own menu or links is client-side navigation, so ask before following any in-app
    // link while there are unsaved changes.
    useEffect(() => {
        if (!bannerUnsaved && !dirty) return
        const onClick = (e: MouseEvent) => {
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
            if (!a || a.target === '_blank' || a.hasAttribute('download')) return
            let url: URL
            try { url = new URL(a.href, window.location.href) } catch { return }
            if (url.origin !== window.location.origin) return
            if (url.pathname === window.location.pathname && url.search === window.location.search) return
            if (!window.confirm('You have unsaved changes on this event. Leave without saving?')) {
                e.preventDefault()
                e.stopPropagation()
            }
        }
        document.addEventListener('click', onClick, true)
        return () => document.removeEventListener('click', onClick, true)
    }, [bannerUnsaved, dirty])

    // Validation messages sit at the bottom of a long form; bring them into view when they appear.
    useEffect(() => {
        if (errors.length) errorsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, [errors])

    function buildEventPayload(slugValue: string) {
        return {
            title,
            slug: slugValue,
            description,
            category: category || 'Other',
            tags: tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [],
            venue_name: venueName,
            venue_address: joinAddress(venueAddress, venueCity),
            venue_city: venueCity || null,
            venue_postcode: venuePostcode,
            venue_lat: venueLat,
            venue_lng: venueLng,
            start_at: startAt ? ukTimeToUTC(startAt) : null,
            end_at: endAt ? ukTimeToUTC(endAt) : null,
            checkin_start_at: checkinStartAt ? ukTimeToUTC(checkinStartAt) : null,
            checkin_end_at: checkinEndAt ? ukTimeToUTC(checkinEndAt) : null,
            banner_url: bannerImages[0] || null,
            banner_images: bannerImages,
            youtube_url: youtubeUrl || null,
            min_age: minAge,
            max_tickets_per_order: maxTicketsPerOrder,
            refund_policy: refundPolicy,
            ticket_availability: ticketAvailability,
            // Ticket transfer settings (migration 098). Only sent once the event row has them, or when
            // changed from the defaults, so saving still works if the app ships before the migration.
            ...(transferFieldsKnown || transfersEnabled !== true || transferCutoff !== DEFAULT_TRANSFER_CUTOFF_MINUTES || transferMax !== DEFAULT_TRANSFER_MAX
                ? { transfers_enabled: transfersEnabled, transfer_cutoff_minutes: transferCutoff, transfer_max: transferMax }
                : {}),
            ...(extrasFieldsKnown || hideAddress || venueArea.trim() || faqs.length || lineup.length
                ? {
                    hide_address: hideAddress,
                    venue_area: venueArea.trim() || null,
                    faqs: cleanFaqs(faqs),
                    lineup: cleanLineup(lineup),
                }
                : {}),
        }
    }

    // The saved ids of the ordinary tickets that unlock this linked ticket (unsaved or linked rows dropped)
    function resolveLinkedIds(tt: TicketTypeRow, keyToId: Record<string, string>): string[] {
        return tt.linkedKeys
            .filter(k => tickets.some(o => o.key === k && o.key !== tt.key && !o.linkedOn))
            .map(k => keyToId[k])
            .filter((id): id is string => !!id)
    }

    function buildTicketPayload(tt: TicketTypeRow, sortOrder: number, keyToId: Record<string, string> = {}) {
        return {
            name: tt.name, description: tt.description, price_pence: tt.price_pence,
            quantity_total: tt.quantity_total, min_per_order: tt.min_per_order, max_per_order: tt.max_per_order,
            is_visible: tt.is_visible, sort_order: sortOrder,
            sale_starts_at: tt.sale_starts_at ? ukTimeToUTC(tt.sale_starts_at) : null,
            sale_ends_at: tt.sale_ends_at ? ukTimeToUTC(tt.sale_ends_at) : null,
            is_group: tt.is_group, group_size: tt.group_size,
            // Only linked tickets (or ones that were linked) send these, so every ordinary ticket
            // saves exactly the same fields as before
            ...((tt.linkedOn || tt.linkStored) ? {
                requires_ticket_type_ids: tt.linkedOn ? resolveLinkedIds(tt, keyToId) : null,
                per_linked_ticket: tt.linkedOn ? tt.perLinked : null,
            } : {}),
        }
    }

    // Problems with a row's linked-ticket settings (empty = fine)
    function linkProblems(tt: TicketTypeRow): string[] {
        if (!tt.linkedOn) return []
        const errs: string[] = []
        const valid = tt.linkedKeys.filter(k => tickets.some(o => o.key === k && o.key !== tt.key && !o.linkedOn))
        if (valid.length === 0) errs.push(`Ticket "${tt.name}": tick at least one ticket that unlocks it`)
        if (!Number.isInteger(tt.perLinked) || tt.perLinked < PER_LINKED_MIN || tt.perLinked > PER_LINKED_MAX) {
            errs.push(`Ticket "${tt.name}": ${PER_LINKED_MSG}`)
        }
        return errs
    }

    async function getOrCreateEventId(): Promise<{ id: string; slug: string } | null> {
        const supabase = createClient()
        const existingId = event?.id || createdEventIdRef.current
        // toSlug() here matters: the Event Slug field (section 02) is a free-typed
        // input that's only auto-sanitized while creating a brand-new event — once
        // editing, nothing else cleans it, so a manually retyped value with spaces/
        // caps/punctuation would otherwise reach the DB (and the public URL) as-is.
        // slugLocked events always use the original slug, ignoring form state, so
        // a locked (disabled) field can never reach the DB as a changed value.
        if (existingId) {
            if (slugLocked) return { id: existingId, slug: event?.slug || '' }
            return { id: existingId, slug: toSlug(slug || event?.slug || '') || event?.slug || '' }
        }

        const baseSlug = toSlug(slug) || toSlug(title) || `event-${Date.now()}`
        let candidate = baseSlug
        for (let attempt = 0; attempt < 3; attempt++) {
            const { data, error } = await supabase
                .from('events')
                .insert({ organiser_id: organiserId, ...buildEventPayload(candidate), status: 'draft' })
                .select('id')
                .single()

            if (data && !error) {
                createdEventIdRef.current = data.id
                if (candidate !== slug) setSlug(candidate)
                return { id: data.id, slug: candidate }
            }
            if (error?.code === '23505') {
                candidate = `${baseSlug}-${randomSlugSuffix()}`
                continue
            }
            console.error('Create event error:', error)
            setSaveError(friendlyDbError(error, 'Saving your draft'))
            return null
        }
        setSaveError('Saving failed: could not find an available slug. Set a custom Event Slug in section 02 and try again.')
        return null
    }

    // Returns a failure message per ticket that could not be saved (empty = all good)
    // strictLinks: a linked ticket whose unlocking tickets didn't save is NOT saved (it would otherwise
    // go on sale as a standalone ticket). Off only for draft autosaves, where nothing is on sale yet:
    // there an unfinished link is simply left out of the save until the organiser ticks a ticket.
    async function saveTicketTypes(eventId: string, strictLinks = true): Promise<string[]> {
        const supabase = createClient()
        const failures: string[] = []
        // Saved ids by row key. Linked tickets are saved after the ordinary ones, so a brand-new
        // Gold ticket already has its id by the time the Child Entry that it unlocks is saved.
        const keyToId: Record<string, string> = {}
        tickets.forEach(tt => { if (tt.id) keyToId[tt.key] = tt.id })
        const order = tickets.map((tt, i) => i).sort((a, b) => Number(tickets[a].linkedOn) - Number(tickets[b].linkedOn))
        for (const i of order) {
            const tt = tickets[i]
            let payload = buildTicketPayload(tt, i, keyToId)
            if (tt.linkedOn && resolveLinkedIds(tt, keyToId).length === 0) {
                if (strictLinks) {
                    failures.push(`"${tt.name}": not saved, because none of the tickets that unlock it could be saved`)
                    continue
                }
                // Draft: keep whatever link the DB row already has; save the rest of the ticket
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                const { requires_ticket_type_ids, per_linked_ticket, ...rest } = payload as typeof payload & { requires_ticket_type_ids?: unknown; per_linked_ticket?: unknown }
                payload = rest as typeof payload
                if (!tt.id) {
                    // A new ticket must never be stored as an ordinary free ticket by accident
                    continue
                }
            }
            if (tt.id) {
                // .select() so an RLS-filtered update (0 rows, no error) is detectable
                const { data, error } = await supabase.from('ticket_types')
                    .update(payload).eq('id', tt.id).select('id')
                if (error) failures.push(`"${tt.name}": ${error.message}`)
                else if (!data || data.length === 0) failures.push(`"${tt.name}": no permission to update`)
                else if ('requires_ticket_type_ids' in payload) {
                    setTickets(prev => prev.map(t => t.key === tt.key ? { ...t, linkStored: true } : t))
                }
            } else {
                const { data: newTt, error } = await supabase.from('ticket_types')
                    .insert({ event_id: eventId, ...payload })
                    .select('id').single()
                if (error) failures.push(`"${tt.name}": ${error.message}`)
                else if (newTt) {
                    keyToId[tt.key] = newTt.id
                    const sentLink = 'requires_ticket_type_ids' in payload
                    setTickets(prev => prev.map(t => t.key === tt.key ? { ...t, id: newTt.id, ...(sentLink ? { linkStored: true } : {}) } : t))
                }
            }
        }
        return failures
    }

    async function saveDraft() {
        const badGroup = tickets.find(tt => tt.groupSizeTouched && groupSizeInvalid(tt))
        if (badGroup) { setSaveError(`Ticket "${badGroup.name}": ${GROUP_SIZE_MSG}`); return }
        setSaving(true)
        setSaveError('')
        const supabase = createClient()
        const created = await getOrCreateEventId()
        if (!created) { setSaving(false); return }

        let effectiveSlug = toSlug(created.slug) || toSlug(title) || `event-${Date.now()}`
        // .select() so an RLS-filtered update (0 rows, no error) is detectable
        let { data: updated, error: updateError } = await supabase.from('events')
            .update(buildEventPayload(effectiveSlug)).eq('id', created.id).select('id')
        if (updateError?.code === '23505') {
            effectiveSlug = `${effectiveSlug}-${randomSlugSuffix()}`
            const retry = await supabase.from('events')
                .update(buildEventPayload(effectiveSlug)).eq('id', created.id).select('id')
            updated = retry.data
            updateError = retry.error
        }
        if (updateError || !updated || updated.length === 0) {
            console.error('Save draft error:', updateError)
            setSaveError(updateError ? friendlyDbError(updateError, 'Saving your draft') : PERMISSION_MSG)
            setSaving(false)
            return
        }
        if (effectiveSlug !== slug) setSlug(effectiveSlug)

        const ticketFailures = await saveTicketTypes(created.id, !isDraft)
        setSaving(false)
        if (ticketFailures.length) {
            setSaveError(`Event details saved, but some tickets failed — ${ticketFailures.join('; ')}`)
            return
        }

        savedBannersRef.current = JSON.stringify(bannerImages)
        setDirty(false)
        // The event page (cached 2 min) and homepage (5 min) would otherwise keep showing the old banner/details.
        if (!isDraft) refreshPublicPages(created.id)
        setSaved(true)
        setTimeout(() => setSaved(false), 2000)

        // Navigate to edit page if just created; otherwise re-fetch this page's server data so the
        // overview, the list and a later reopen show what was just saved, not the browser's cached copy.
        if (!event?.id) router.replace(`/organiser/events/${created.id}/edit`)
        else router.refresh()
    }

    // Check-in close must be after check-in open — a close time before open
    // means the door scanner rejects every ticket for the entire event
    // (compares fine as plain strings: both are "YYYY-MM-DDTHH:mm").
    const checkinTimesInvalid = !!checkinStartAt && !!checkinEndAt && checkinEndAt <= checkinStartAt

    function validate() {
        const errs: string[] = []
        if (!title.trim()) errs.push('Event title is required')
        if (!category) errs.push('Category is required')
        if (!startAt) errs.push('Start date & time is required')
        if (!endAt) errs.push('End date & time is required')
        if (!venueName.trim()) errs.push('Venue name is required')
        if (!venueCity.trim()) errs.push('City is required')
        if (!venuePostcode.trim()) errs.push('Postcode is required')
        if (tickets.length === 0 && ticketAvailability !== 'coming_soon') errs.push('At least one ticket type is required')
        if (checkinTimesInvalid) errs.push('Check-in closing time must be after the check-in opening time')
        if (youtubeUrl.trim() && !isPlausibleUrl(youtubeUrl)) errs.push('YouTube link doesn’t look like a valid URL')
        if (faqs.some(f => (f.q.trim() && !f.a.trim()) || (!f.q.trim() && f.a.trim()))) errs.push('Each FAQ needs both a question and an answer')
        tickets.forEach(tt => {
            if (tt.groupSizeTouched && groupSizeInvalid(tt)) errs.push(`Ticket "${tt.name}": ${GROUP_SIZE_MSG}`)
            errs.push(...linkProblems(tt))
            const groupOfMatch = tt.name.match(/group of (\d+)/i)
            const effectiveGroupSize = tt.is_group ? tt.group_size : 1
            if (groupOfMatch && parseInt(groupOfMatch[1], 10) !== effectiveGroupSize) {
                errs.push(`Ticket "${tt.name}": name says a group of ${groupOfMatch[1]}, but it's set up to issue ${effectiveGroupSize} QR code${effectiveGroupSize === 1 ? '' : 's'} per ticket`)
            }
        })
        return errs
    }

    // Ask the server to drop its cached copies of this event's public pages (best effort — a failure only
    // means the public page catches up on its normal 2–5 minute schedule).
    function refreshPublicPages(eventId: string) {
        void fetch(`/api/organiser/events/${eventId}/revalidate`, { method: 'POST' })
            .catch(err => console.error('public page refresh failed:', err))
    }

    // Live events: same required-field checks as publishing, then save in place (no status change).
    async function handleSaveChanges() {
        const errs = validate()
        if (errs.length) { setErrors(errs); return }
        setErrors([])
        await saveDraft()
    }

    async function handlePublish() {
        const errs = validate()
        if (errs.length) { setErrors(errs); return }
        setErrors([])
        setSaveError('')
        setPublishing(true)
        const supabase = createClient()
        const created = await getOrCreateEventId()
        if (!created) {
            setErrors(['Could not save the event — see the message in the top-right corner.'])
            setPublishing(false)
            return
        }

        // Save tickets BEFORE flipping the event live, so an event is never
        // published while its ticket types failed to save.
        const ticketFailures = await saveTicketTypes(created.id)
        if (ticketFailures.length) {
            setErrors(ticketFailures.map(f => `Ticket ${f}`))
            setPublishing(false)
            return
        }

        let effectiveSlug = toSlug(created.slug) || toSlug(title) || `event-${Date.now()}`
        // .select() so an RLS-filtered update (0 rows, no error) is detectable
        let { data: updated, error: updateError } = await supabase.from('events')
            .update({ ...buildEventPayload(effectiveSlug), status: 'published' })
            .eq('id', created.id).select('id')
        if (updateError?.code === '23505') {
            effectiveSlug = `${effectiveSlug}-${randomSlugSuffix()}`
            const retry = await supabase.from('events')
                .update({ ...buildEventPayload(effectiveSlug), status: 'published' })
                .eq('id', created.id).select('id')
            updated = retry.data
            updateError = retry.error
        }
        if (updateError || !updated || updated.length === 0) {
            console.error('Publish error:', updateError)
            setErrors([updateError ? friendlyDbError(updateError, 'Publishing') : PERMISSION_MSG])
            setPublishing(false)
            return
        }
        if (effectiveSlug !== slug) setSlug(effectiveSlug)

        setPublishing(false)

        savedBannersRef.current = JSON.stringify(bannerImages)
        refreshPublicPages(created.id)

        // Fire-and-forget the "your event is live" notification + email.
        // The API is idempotent (uses events.published_email_sent_at), so
        // republishes won't double-send.
        void fetch(`/api/organiser/events/${created.id}/notify-published`, { method: 'POST' })
            .catch(err => console.error('publish notify failed:', err))

        // HX-26: a first publish opens the event's page with the share box ready
        router.push(isDraft ? `/organiser/events/${created.id}?published=1` : '/organiser/events')
    }

    // `replaceAt`: swap that image in place (used by the "Replace" button) instead of adding another one.
    async function uploadBanner(e: React.ChangeEvent<HTMLInputElement>, replaceAt?: number) {
        const input = e.target
        const file = input.files?.[0]
        // Clear the input so choosing the SAME file again (e.g. after removing it) still fires onChange.
        const reset = () => { input.value = '' }
        if (!file) return
        setBannerError('')
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setBannerError('Only JPG, PNG or WEBP files are allowed'); reset(); return }
        if (file.size > BANNER_MAX_ORIGINAL_BYTES) { setBannerError(`That image is ${(file.size / 1048576).toFixed(1)}MB — please choose one under 15MB.`); reset(); return }

        setBannerUploading(true)
        const supabase = createClient()
        let blob: Blob
        try { blob = await compressImage(file, 1600) } catch { blob = file }
        // Label the file with what it really is (some browsers, e.g. Safari, can't encode webp and hand back a PNG).
        const mime = blob.type === 'image/png' ? 'image/png' : blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
        const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp'
        const path = `organisers/${organiserId}/${Date.now()}.${ext}`
        const { error } = await supabase.storage.from('event-banners').upload(path, blob, { contentType: mime })
        if (error) {
            console.error('Banner upload failed:', error)
            setBannerError(friendlyUploadError(error))
        } else {
            const { data } = supabase.storage.from('event-banners').getPublicUrl(path)
            const url = data.publicUrl
            setBannerImages(prev => {
                if (replaceAt !== undefined && replaceAt >= 0 && replaceAt < prev.length) return prev.map((u, idx) => idx === replaceAt ? url : u)
                return [...prev, url]
            })
        }
        reset()
        setBannerUploading(false)
    }

    // Move an image to the front: the first image is the main banner everywhere (home page, cards, link previews).
    function makeMainBanner(i: number) {
        setBannerImages(prev => (i <= 0 || i >= prev.length) ? prev : [prev[i], ...prev.filter((_, idx) => idx !== i)])
    }

    function addTicketFromPreset(name: string, description: string, is_group?: boolean) {
        setDirty(true)
        setTickets(prev => [...prev, {
            ...defaultTicket,
            name,
            description,
            priceStr: '',
            price_pence: 0,
            qtyStr: '',
            quantity_total: 0,
            sort_order: prev.length,
            key: newTicketKey(),
            ...(is_group ? { is_group: true, group_size: GROUP_SIZE_MIN, groupSizeStr: String(GROUP_SIZE_MIN) } : {}),
        }])
    }

    function updateTicket(i: number, updates: Partial<TicketTypeRow>) {
        setDirty(true)
        setTickets(prev => prev.map((t, idx) => idx === i ? { ...t, ...updates } : t))
    }

    async function removeTicket(i: number) {
        const tt = tickets[i]
        // A ticket that unlocks a linked ticket can't be removed while it's ticked there: the linked
        // ticket (e.g. a free Child Entry) would be left with nothing to unlock it on the live event.
        const dependant = tickets.find(o => o.key !== tt.key && o.linkedOn && o.linkedKeys.includes(tt.key))
        if (dependant) {
            setSaveError(`"${tt.name}" unlocks "${dependant.name}". Untick it there first, then remove it.`)
            return
        }
        if (tt.id) {
            const supabase = createClient()
            setSaveError('')

            // A ticket type with sales must never be deleted: the database detaches every sold ticket from
            // its type (ticket_type_id → NULL), so buyers' tickets would lose their name on PDFs, check-in
            // and the attendee list. Hide it from buyers instead.
            const { data: row, error: readError } = await supabase
                .from('ticket_types').select('quantity_sold').eq('id', tt.id).maybeSingle()
            if (readError) { setSaveError(friendlyDbError(readError, 'Removing the ticket')); return }
            if ((row?.quantity_sold ?? 0) > 0) {
                setSaveError(`"${tt.name}" already has ${row?.quantity_sold} ticket${row?.quantity_sold === 1 ? '' : 's'} sold, so it can't be deleted. Turn off "Visible" on it to hide it from buyers instead.`)
                return
            }

            // .select() so an RLS-filtered delete (0 rows, no error) is detectable. Only remove the ticket from
            // the screen once the database confirms — otherwise it silently reappears on the next reopen.
            const { data: deleted, error } = await supabase.from('ticket_types').delete().eq('id', tt.id).select('id')
            if (error) { setSaveError(friendlyDbError(error, 'Removing the ticket')); return }
            if (!deleted || deleted.length === 0) { setSaveError(PERMISSION_MSG); return }
        }
        setDirty(true)
        // Also untick the removed ticket wherever it unlocked a linked ticket
        setTickets(prev => prev
            .filter((_, idx) => idx !== i)
            .map(t => t.linkedKeys.includes(tt.key) ? { ...t, linkedKeys: t.linkedKeys.filter(k => k !== tt.key) } : t))
    }

    function moveTicket(i: number, dir: -1 | 1) {
        setDirty(true)
        setTickets(prev => {
            const arr = [...prev]
            const j = i + dir
            if (j < 0 || j >= arr.length) return arr
                ;[arr[i], arr[j]] = [arr[j], arr[i]]
            return arr
        })
    }


    async function lookupPostcode() {
        const pc = venuePostcode.trim()
        if (pc.length < 5) return
        setPostcodeStatus('loading')
        setPostcodeMsg('Looking up postcode...')
        try {
            const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`)
            const json = await res.json()
            if (json.status === 200 && json.result) {
                const town = townFromPostcodeResult(json.result)
                if (town) setVenueCity(town)
                if (!venueAddress.trim()) setVenueAddress('')
                if (json.result.latitude) setVenueLat(json.result.latitude)
                if (json.result.longitude) setVenueLng(json.result.longitude)
                setPostcodeStatus('success')
                setPostcodeMsg(`✓ Postcode found: ${town}`)
                setTimeout(() => { setPostcodeStatus('idle'); setPostcodeMsg('') }, 3000)
            } else {
                setPostcodeStatus('error')
                setPostcodeMsg('Postcode not found — please enter manually')
            }
        } catch {
            setPostcodeStatus('error')
            setPostcodeMsg('Postcode not found — please enter manually')
        }
    }

    const inputClass = 'w-full bg-background border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25'
    const ticketInput = 'w-full bg-card border border-border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25'
    const labelClass = 'text-xs text-muted block mb-1.5'
    const cardClass = 'bg-card rounded-2xl shadow-card p-6 mb-6'

    // The same two buttons appear on EVERY event form (new, draft, or already live), both at the top
    // of the form and in the sticky bar at the bottom, so they never have to be hunted for.
    //  - First button: "Save draft" for new/draft events, "Save changes" for live ones. Saving never
    //    changes the status (a live event stays live; it just keeps its edits).
    //  - Second button: Publish. Only offered while it makes sense — draft or already published.
    //    An ended/cancelled event must never be flipped back to published.
    const canPublish = isDraft || event?.status === 'published'
    const actionButtons = (
        <>
            <button
                type="button"
                onClick={isDraft ? saveDraft : handleSaveChanges}
                disabled={saving || publishing}
                className="bg-card border border-border px-5 py-3 rounded-xl text-sm font-semibold hover:bg-background transition-colors disabled:opacity-60"
            >
                {saving ? 'Saving...' : isDraft ? 'Save draft' : 'Save changes'}
            </button>
            {canPublish && (stripeReady ? (
                <button
                    type="button"
                    onClick={handlePublish}
                    disabled={publishing || saving}
                    className="bg-accent text-white px-5 py-3 rounded-xl text-sm font-semibold shadow-soft hover:shadow-hover hover:-translate-y-0.5 transition-all disabled:opacity-70"
                >
                    {publishing ? 'Publishing...' : isDraft ? 'Publish event' : 'Publish changes'}
                </button>
            ) : (
                <a
                    href="/organiser/settings"
                    title="Connect Stripe to publish"
                    className="bg-background text-muted border border-border px-5 py-3 rounded-xl text-sm font-semibold"
                >
                    Publish event (Connect Stripe first)
                </a>
            ))}
        </>
    )

    return (
        <div>
            {/* Same actions at the top of the form (the sticky bar below repeats them) */}
            <div className="mb-6 flex flex-wrap items-center justify-end gap-3">{actionButtons}</div>

            {/* Save indicator */}
            <div className="fixed top-4 right-4 z-40 flex flex-col gap-2 items-end">
                {saved && <span className="text-warm-green text-xs font-semibold bg-card shadow-hover rounded-xl px-3 py-2">Saved ✓</span>}
                {saving && <span className="text-muted text-xs bg-card shadow-hover rounded-xl px-3 py-2">Saving...</span>}
                {saveError && !saving && (
                    <span className="text-warm-red text-xs bg-card shadow-hover border border-warm-red/30 rounded-xl px-3 py-2 max-w-sm text-right">
                        {saveError}
                    </span>
                )}
            </div>

            {/* Section 01 — Basic Info */}
            <div className={cardClass}>
                <SectionTitle num="01" title="BASIC INFO" badge="bg-accent text-white" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Event Title *</label>
                        <input type="text" value={title} onChange={e => setTitle(e.target.value)} maxLength={100} className={inputClass} placeholder="Your event name" required />
                        <p className="text-xs text-muted mt-1 text-right">{title.length}/100</p>
                    </div>
                    <div>
                        <label className={labelClass}>Category *</label>
                        <ThemedSelect value={category} onChange={e => setCategory(e.target.value)} className={inputClass}>
                            <option value="">Select category...</option>
                            {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                        </ThemedSelect>
                    </div>
                    <div>
                        <label className={labelClass}>Tags (comma-separated)</label>
                        <input type="text" value={tags} onChange={e => setTags(e.target.value)} className={inputClass} placeholder="e.g. live music, outdoor, family" />
                        {tags && (
                            <div className="flex flex-wrap gap-1.5 mt-2">
                                {tags.split(',').map(t => t.trim()).filter(Boolean).map(tag => (
                                    <span key={tag} className="text-xs bg-background border border-border px-2 py-0.5 rounded-full text-muted">{tag}</span>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Description</label>
                        {typeof window !== 'undefined' && (
                            <div className="rounded-xl overflow-hidden">
                                <RichTextEditor content={description} onChange={setDescription} />
                            </div>
                        )}
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Banner Images <span className="text-muted font-normal">(up to 4)</span></label>
                        {bannerImages.length > 0 && (
                            <div className="flex flex-wrap gap-3 mb-3">
                                {bannerImages.map((url, i) => (
                                    <div key={url} className="w-24">
                                        <div className="relative w-24 h-36 rounded-xl overflow-hidden border border-border">
                                            <Image src={url} alt={`Banner ${i + 1}`} fill sizes="96px" className="object-cover" />
                                            {i === 0 && (
                                                <span className="absolute bottom-1 left-1 bg-black/60 text-white text-[9px] font-semibold px-1.5 py-0.5 rounded-full">MAIN</span>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => setBannerImages(prev => prev.filter((_, idx) => idx !== i))}
                                                className="absolute top-1 right-1 bg-black/55 rounded-full w-[18px] h-[18px] flex items-center justify-center text-white text-[11px] leading-none"
                                                aria-label="Remove image"
                                            >×</button>
                                        </div>
                                        <div className="mt-1.5 flex flex-col items-start gap-0.5">
                                            <button
                                                type="button"
                                                disabled={bannerUploading}
                                                onClick={() => { replaceIndexRef.current = i; replaceInputRef.current?.click() }}
                                                className="text-[11px] font-semibold text-accent hover:underline disabled:opacity-50"
                                            >Replace</button>
                                            {i > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => makeMainBanner(i)}
                                                    className="text-[11px] font-semibold text-muted hover:text-text hover:underline"
                                                >Make main</button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                        {/* One hidden picker shared by every "Replace" button */}
                        <input
                            ref={replaceInputRef}
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={e => { const at = replaceIndexRef.current ?? undefined; replaceIndexRef.current = null; void uploadBanner(e, at) }}
                        />
                        {bannerImages.length < 4 ? (
                            <label className="block w-full border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:border-warm-red/50 transition-colors">
                                <p className="text-sm text-muted">{bannerUploading ? 'Uploading...' : bannerImages.length === 0 ? 'Click to upload or drag images here' : `Add another image (${bannerImages.length} of 4)`}</p>
                                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => { void uploadBanner(e) }} className="hidden" disabled={bannerUploading} />
                            </label>
                        ) : (
                            <p className="text-xs text-muted">You have the maximum of 4 images. Use Replace on one, or remove one with × to add another.</p>
                        )}
                        {bannerError && <p className="text-warm-red text-xs mt-1">{bannerError}</p>}
                        {bannerUnsaved && (
                            <p className="mt-2 text-xs font-medium text-warm-amberText bg-warm-amber/15 rounded-lg px-3 py-2">
                                Your image change isn&apos;t saved yet — press &ldquo;{isDraft ? 'Save draft' : 'Save changes'}&rdquo; to {isDraft ? 'keep it' : 'update your live event'}.
                            </p>
                        )}
                        <p className="text-xs text-muted mt-1.5">Portrait format 800×1200px (2:3 ratio). Up to 15MB each (we shrink it for you). JPG, PNG or WebP. The first image is the main banner — use Replace to swap it, or Make main to promote another.</p>
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Promo Video (YouTube URL)</label>
                        <input
                            type="text"
                            value={youtubeUrl}
                            onChange={e => setYoutubeUrl(e.target.value)}
                            className={inputClass}
                            placeholder="https://www.youtube.com/watch?v=..."
                        />
                        <p className="text-xs text-muted mt-1.5">Paste a YouTube link to show a promo video on your event page.</p>
                    </div>
                    {/* HX-20 */}
                    <div className="sm:col-span-2">
                        <EventExtrasEditor
                            faqs={faqs}
                            setFaqs={setFaqs}
                            lineup={lineup}
                            setLineup={setLineup}
                            inputClass={inputClass}
                            labelClass={labelClass}
                        />
                    </div>
                </div>
            </div>

            {/* Section 02 — Date & Location */}
            <div className={cardClass}>
                <SectionTitle num="02" title="DATE & LOCATION" badge="bg-warm-orange text-white" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className={labelClass}>Start Date &amp; Time *</label>
                        <DateTimePicker value={startAt} onChange={v => {
                            setStartAt(v)
                            // Default the end date to 3h after the start instead of leaving the end
                            // picker to open on today (confusing when the start is months away).
                            if (v && !endAt) setEndAt(addHoursToLocal(v, 3))
                        }} min={new Date().toISOString().slice(0, 16)} placeholder="Select start date & time" required className={inputClass} />
                    </div>
                    <div>
                        <label className={labelClass}>End Date &amp; Time *</label>
                        <DateTimePicker value={endAt} onChange={setEndAt} min={startAt || new Date().toISOString().slice(0, 16)} placeholder="Select end date & time" required className={inputClass} />
                        <p className="text-xs text-muted mt-1">All times are UK time (Europe/London).</p>
                    </div>
                    <div>
                        <label className={labelClass}>Check-in Opens</label>
                        <DateTimePicker value={checkinStartAt} onChange={setCheckinStartAt} placeholder="Select check-in open time" className={inputClass} />
                    </div>
                    <div>
                        <label className={labelClass}>Check-in Closes</label>
                        <DateTimePicker value={checkinEndAt} onChange={setCheckinEndAt} min={checkinStartAt || undefined} placeholder="Select check-in close time" className={inputClass} />
                        {checkinTimesInvalid && (
                            <p className="text-warm-red text-xs mt-1">Check-in closing time must be after the check-in opening time — otherwise the door scanner will reject every ticket.</p>
                        )}
                    </div>
                    <div>
                        <label className={labelClass}>Venue Name *</label>
                        <input type="text" value={venueName} onChange={e => setVenueName(e.target.value)} className={inputClass} placeholder="e.g. The O2 Arena" required />
                    </div>
                    <div>
                        <label className={labelClass}>City *</label>
                        <input
                            type="text"
                            value={venueCity}
                            onChange={e => setVenueCity(e.target.value)}
                            placeholder="e.g. Manchester"
                            list="uk-cities"
                            className={inputClass}
                            required
                        />
                        <datalist id="uk-cities">
                            {UK_CITIES.map(c => <option key={c} value={c} />)}
                        </datalist>
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Address Line 1</label>
                        <input type="text" value={venueAddress} onChange={e => setVenueAddress(e.target.value)} className={inputClass} placeholder="Street address" />
                        {/* HX-19 */}
                        <label className="flex items-start gap-3 cursor-pointer mt-3">
                            <input
                                type="checkbox"
                                checked={hideAddress}
                                onChange={e => setHideAddress(e.target.checked)}
                                className="mt-0.5 h-4 w-4 rounded border-border accent-[#E63950]"
                            />
                            <span className="text-xs text-muted">
                                <span className="font-semibold text-text">Hide the address until booking.</span> Your event page shows only the area. Buyers see the full address on their booking and ticket.
                            </span>
                        </label>
                        {hideAddress && (
                            <input
                                type="text"
                                value={venueArea}
                                onChange={e => setVenueArea(e.target.value.slice(0, 60))}
                                className={`${inputClass} mt-2`}
                                placeholder={`Area to show, e.g. East London (blank shows ${venueCity.trim() || 'the city'})`}
                                aria-label="Area to show instead of the address"
                            />
                        )}
                    </div>
                    <div>
                        <label className={labelClass}>Postcode *</label>
                        <div className="flex items-center gap-2">
                            <input
                                type="text"
                                value={venuePostcode}
                                onChange={e => setVenuePostcode(e.target.value.toUpperCase())}
                                onBlur={lookupPostcode}
                                className={inputClass}
                                placeholder="SW1A 1AA"
                                required
                            />
                            <button
                                type="button"
                                onClick={lookupPostcode}
                                className="shrink-0 whitespace-nowrap bg-card border border-border rounded-xl px-3 py-2.5 text-xs font-medium text-muted hover:text-text hover:border-warm-red transition-colors"
                            >
                                Look Up
                            </button>
                        </div>
                        {postcodeMsg && (
                            <p className={`text-xs mt-1 ${postcodeStatus === 'success' ? 'text-warm-green' : postcodeStatus === 'error' ? 'text-warm-red' : 'text-muted'}`}>{postcodeMsg}</p>
                        )}
                    </div>
                    <div>
                        <label className={labelClass}>Event Slug</label>
                        <input
                            type="text"
                            value={slug}
                            onChange={e => { slugTouchedRef.current = true; setSlug(e.target.value) }}
                            onBlur={e => setSlug(toSlug(e.target.value))}
                            className={slugLocked ? `${inputClass} opacity-60 cursor-not-allowed` : inputClass}
                            placeholder="your-event-slug"
                            disabled={slugLocked}
                            readOnly={slugLocked}
                        />
                        {slugLocked && (
                            <p className="text-muted text-xs mt-1">
                                Locked once published — changing it would break any links already shared. Contact support if you need it changed.
                            </p>
                        )}
                    </div>
                </div>
            </div>

            {/* Section 03 — Ticket Types */}
            <div className={cardClass}>
                <div className="flex items-center justify-between mb-5">
                    <SectionTitle num="03" title="TICKET TYPES" badge="bg-warm-yellow text-text" inline />
                    <button type="button" onClick={() => setShowTicketPresetModal(true)} className="text-xs text-accent font-semibold hover:underline">+ Add Ticket Type</button>
                </div>
                {tickets.length === 0 && (
                    <p className="text-sm text-muted text-center py-6">No ticket types yet. Add one to start selling.</p>
                )}
                {tickets.map((tt, i) => (
                    <div key={i} className="bg-background rounded-xl p-4 mb-3 last:mb-0">
                        <div className="flex items-center justify-between mb-3">
                            <span className="text-xs text-muted">Ticket {i + 1}{tt.is_group ? ' · Group' : ''}</span>
                            <div className="flex gap-3 text-xs">
                                {i > 0 && <button type="button" onClick={() => moveTicket(i, -1)} aria-label="Move up" className="text-muted hover:text-text">↑</button>}
                                {i < tickets.length - 1 && <button type="button" onClick={() => moveTicket(i, 1)} aria-label="Move down" className="text-muted hover:text-text">↓</button>}
                                <button type="button" onClick={() => removeTicket(i)} className="text-accent font-medium hover:underline">Remove</button>
                            </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <div className="sm:col-span-2">
                                <label className={labelClass}>Name</label>
                                <input type="text" value={tt.name} onChange={e => updateTicket(i, { name: e.target.value })} className={ticketInput} />
                            </div>
                            <div>
                                <label className={labelClass}>Price (£)</label>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    pattern="[0-9]*\.?[0-9]{0,2}"
                                    value={tt.priceStr}
                                    onChange={e => updateTicket(i, { priceStr: e.target.value, price_pence: priceToPence(e.target.value) })}
                                    className={ticketInput}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Total Quantity</label>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    value={tt.qtyStr}
                                    onChange={e => {
                                        const val = e.target.value.replace(/\D/g, '')
                                        updateTicket(i, { qtyStr: val, quantity_total: parseInt(val) || 1 })
                                    }}
                                    placeholder="e.g. 200"
                                    className={ticketInput}
                                />
                            </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 mt-3">
                            <div className="sm:col-span-2">
                                <label className={labelClass}>Description (optional)</label>
                                <input type="text" value={tt.description} onChange={e => updateTicket(i, { description: e.target.value })} className={ticketInput} />
                            </div>
                            <div>
                                <label className={labelClass}>Min per Order</label>
                                <input type="number" min="1" max="100" value={tt.min_per_order} onChange={e => updateTicket(i, { min_per_order: parseInt(e.target.value) || 1 })} className={ticketInput} />
                            </div>
                            <div>
                                <label className={labelClass}>Max per Order</label>
                                <input type="number" min="1" max="100" value={tt.max_per_order} onChange={e => updateTicket(i, { max_per_order: parseInt(e.target.value) || 10 })} className={ticketInput} />
                            </div>
                            <div className="flex items-center justify-between sm:justify-start sm:gap-3 pt-5">
                                <span className="text-sm">Visible</span>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={tt.is_visible}
                                    aria-label="Ticket visible"
                                    onClick={() => updateTicket(i, { is_visible: !tt.is_visible })}
                                    className={`w-10 h-6 rounded-full relative transition-colors ${tt.is_visible ? 'bg-accent' : 'bg-border'}`}
                                >
                                    <span className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-all ${tt.is_visible ? 'right-1' : 'left-1'}`} />
                                </button>
                            </div>
                        </div>
                        {/* Sale window: before start_at the ticket isn't purchasable yet; after
                            end_at it shows as sold out even if stock remains */}
                        <div className="border-t border-border mt-3 pt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className={labelClass}>Start selling on (optional)</label>
                                <p className="text-xs text-muted mb-1.5">Before this date and time this ticket isn&apos;t available to buy</p>
                                <DateTimePicker
                                    value={tt.sale_starts_at}
                                    onChange={val => updateTicket(i, { sale_starts_at: val })}
                                    placeholder="On sale immediately"
                                    className={ticketInput}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Stop selling on (optional)</label>
                                <p className="text-xs text-muted mb-1.5">After this date and time this ticket shows as sold out, even if tickets are left</p>
                                <DateTimePicker
                                    value={tt.sale_ends_at}
                                    onChange={val => updateTicket(i, { sale_ends_at: val })}
                                    placeholder="No stop date"
                                    className={ticketInput}
                                />
                            </div>
                        </div>
                        {/* Group size (shown only for group tickets) */}
                        {tt.is_group && (
                            <div className="border-t border-border mt-3 pt-3">
                                <label className={labelClass}>Group Size</label>
                                <p className="text-xs text-muted mb-1.5">Each purchase generates one QR code per person in the group</p>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    value={tt.groupSizeStr}
                                    onChange={e => {
                                        const val = e.target.value.replace(/\D/g, '').slice(0, 3)
                                        updateTicket(i, { groupSizeStr: val, group_size: parseInt(val) || 0, groupSizeTouched: true })
                                    }}
                                    placeholder={`Minimum ${GROUP_SIZE_MIN}`}
                                    className={`${ticketInput} sm:w-40`}
                                />
                                {tt.groupSizeTouched && groupSizeInvalid(tt) && (
                                    <p className="text-xs text-warm-red mt-1">{GROUP_SIZE_MSG}</p>
                                )}
                            </div>
                        )}
                        {/* Linked ticket: only buyers of the ticked tickets can add this one (e.g. a free Child Entry) */}
                        {(() => {
                            const unlockers = tickets.filter(o => o.key !== tt.key && !o.linkedOn)
                            // A ticket that unlocks others can't itself be linked (a Child Entry never unlocks another)
                            const unlocksOthers = tickets.some(o => o.key !== tt.key && o.linkedOn && o.linkedKeys.includes(tt.key))
                            if (!tt.linkedOn && (unlockers.length === 0 || unlocksOthers)) return null
                            return (
                                <div className="border-t border-border mt-3 pt-3">
                                    <div className="flex items-start justify-between gap-4">
                                        <div>
                                            <p className="text-sm font-medium">Only for buyers of other tickets</p>
                                            <p className="text-xs text-muted mt-0.5">Buyers can add this ticket only together with one of the tickets you tick below.</p>
                                        </div>
                                        <button
                                            type="button"
                                            role="switch"
                                            aria-checked={tt.linkedOn}
                                            aria-label="Only for buyers of other tickets"
                                            onClick={() => updateTicket(i, { linkedOn: !tt.linkedOn })}
                                            className={`w-10 h-6 rounded-full relative transition-colors shrink-0 ${tt.linkedOn ? 'bg-accent' : 'bg-border'}`}
                                        >
                                            <span className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-all ${tt.linkedOn ? 'right-1' : 'left-1'}`} />
                                        </button>
                                    </div>
                                    {tt.linkedOn && (
                                        <>
                                            <p className={`${labelClass} mt-3`}>Which tickets unlock it</p>
                                            {unlockers.length === 0 ? (
                                                <p className="text-xs text-warm-red">Add another ticket type first, then tick it here.</p>
                                            ) : (
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                    {unlockers.map(o => {
                                                        const checked = tt.linkedKeys.includes(o.key)
                                                        return (
                                                            <label key={o.key} className={`flex items-center gap-2.5 bg-card border rounded-xl px-3 py-2.5 text-sm cursor-pointer ${checked ? 'border-accent' : 'border-border text-muted'}`}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={checked}
                                                                    onChange={() => updateTicket(i, {
                                                                        linkedKeys: checked ? tt.linkedKeys.filter(k => k !== o.key) : [...tt.linkedKeys, o.key],
                                                                    })}
                                                                    className="w-4 h-4 accent-[#E63950]"
                                                                />
                                                                <span className="min-w-0 break-words">{o.name.trim() || `Ticket ${tickets.indexOf(o) + 1}`}</span>
                                                            </label>
                                                        )
                                                    })}
                                                </div>
                                            )}
                                            <div className="flex flex-col sm:flex-row sm:items-end gap-2 sm:gap-3 mt-3">
                                                <div className="sm:w-40 shrink-0">
                                                    <label className={labelClass}>{tt.price_pence === 0 ? 'Free per ticket' : 'Allowed per ticket'}</label>
                                                    <input
                                                        type="text"
                                                        inputMode="numeric"
                                                        value={tt.perLinkedStr}
                                                        onChange={e => {
                                                            const val = e.target.value.replace(/\D/g, '').slice(0, 2)
                                                            updateTicket(i, { perLinkedStr: val, perLinked: parseInt(val) || 0 })
                                                        }}
                                                        className={ticketInput}
                                                    />
                                                </div>
                                                <p className="text-xs text-muted sm:pb-2.5">
                                                    Each ticket ticked above lets the buyer add this many. With {tt.perLinked >= 1 ? tt.perLinked : 1}: 2 tickets = up to {2 * (tt.perLinked >= 1 ? tt.perLinked : 1)} of this one.
                                                </p>
                                            </div>
                                            {(tt.perLinked < PER_LINKED_MIN || tt.perLinked > PER_LINKED_MAX) && (
                                                <p className="text-xs text-warm-red mt-1">{PER_LINKED_MSG}</p>
                                            )}
                                            <p className="text-xs text-muted bg-card border border-border rounded-xl px-3 py-2.5 mt-3">
                                                If a main ticket is cancelled or refunded, the tickets that came with it in the same order are cancelled too.
                                            </p>
                                        </>
                                    )}
                                </div>
                            )
                        })()}
                    </div>
                ))}
            </div>

            {/* Section 04 — Additional Settings */}
            <div className="bg-card rounded-2xl shadow-card p-6 mb-8">
                <SectionTitle num="04" title="ADDITIONAL SETTINGS" badge="bg-warm-green text-white" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className={labelClass}>Minimum Age</label>
                        <ThemedSelect value={minAge} onChange={e => setMinAge(parseInt(e.target.value))} className={inputClass}>
                            <option value={0}>No restriction</option>
                            <option value={5}>5+ (family-friendly)</option>
                            <option value={12}>12+</option>
                            <option value={14}>14+</option>
                            <option value={16}>16+</option>
                            <option value={18}>18+</option>
                            <option value={21}>21+</option>
                        </ThemedSelect>
                    </div>
                    <div>
                        <label className={labelClass}>Ticket Availability</label>
                        <ThemedSelect value={ticketAvailability} onChange={e => setTicketAvailability(e.target.value as 'on_sale' | 'coming_soon')} className={inputClass}>
                            <option value="on_sale">On Sale — tickets available now</option>
                            <option value="coming_soon">Coming Soon — tickets not yet released</option>
                        </ThemedSelect>
                    </div>
                    <div className="sm:col-span-2">
                        <label className={labelClass}>Refund Policy</label>
                        <ThemedSelect value={refundPolicy} onChange={e => setRefundPolicy(e.target.value)} className={inputClass}>
                            {REFUND_POLICIES.map(p => <option key={p} value={p}>{p}</option>)}
                        </ThemedSelect>
                    </div>
                </div>
                <p className="text-xs text-muted mt-3">
                    Choose &ldquo;Coming Soon&rdquo; if you haven&apos;t added tickets yet. Visitors will see &ldquo;Tickets Coming Soon&rdquo; instead of &ldquo;Sold Out&rdquo;.
                </p>

                <div className="border-t border-border mt-4 pt-4 flex items-center justify-between gap-3">
                    <div>
                        <p className="text-sm font-medium">Private event</p>
                        <p className="text-xs text-muted mt-0.5">
                            Hidden from search, browse and your organiser page — still fully bookable by anyone with the direct link.
                        </p>
                        {!event?.id && (
                            <p className="text-xs text-muted mt-1">Save this event first to make it private.</p>
                        )}
                        {unlistedError && <p className="text-xs text-warm-red mt-1">{unlistedError}</p>}
                    </div>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={isUnlisted}
                        aria-label="Private event"
                        disabled={!event?.id || unlistedSaving}
                        onClick={toggleUnlisted}
                        className={`w-10 h-6 rounded-full relative transition-colors shrink-0 disabled:opacity-40 ${isUnlisted ? 'bg-accent' : 'bg-border'}`}
                    >
                        <span className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-all ${isUnlisted ? 'right-1' : 'left-1'}`} />
                    </button>
                </div>

                <div className="border-t border-border mt-4 pt-4">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-sm font-medium">Let buyers send tickets to friends</p>
                            <p className="text-xs text-muted mt-0.5">
                                The friend gets a new QR code and their name shows in your attendee list. The old QR stops working. Tickets can&apos;t be resold.
                            </p>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={transfersEnabled}
                            aria-label="Let buyers send tickets to friends"
                            onClick={() => setTransfersEnabled(v => !v)}
                            className={`w-10 h-6 rounded-full relative transition-colors shrink-0 ${transfersEnabled ? 'bg-accent' : 'bg-border'}`}
                        >
                            <span className={`w-4 h-4 bg-white rounded-full absolute top-1 transition-all ${transfersEnabled ? 'right-1' : 'left-1'}`} />
                        </button>
                    </div>
                    {transfersEnabled && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                            <div>
                                <label className={labelClass}>Stop transfers</label>
                                <ThemedSelect value={String(transferCutoff)} onChange={e => setTransferCutoff(parseInt(e.target.value, 10))} className={inputClass}>
                                    {TRANSFER_CUTOFF_OPTIONS.map(o => <option key={o.minutes} value={o.minutes}>{o.label}</option>)}
                                </ThemedSelect>
                            </div>
                            <div>
                                <label className={labelClass}>Times one ticket can be passed on</label>
                                <ThemedSelect value={String(transferMax)} onChange={e => setTransferMax(parseInt(e.target.value, 10))} className={inputClass}>
                                    {TRANSFER_MAX_OPTIONS.map(n => <option key={n} value={n}>{n === 1 ? 'Once' : `Up to ${n} times`}</option>)}
                                </ThemedSelect>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Stripe not connected — blocks publish, drafts still allowed (only shown when the page passes stripeReady={false}) */}
            {!stripeReady && (
                <div className="flex items-start gap-3 bg-warm-yellow/10 rounded-xl p-4 mb-4">
                    <span className="w-9 h-9 rounded-lg bg-warm-yellow/20 flex items-center justify-center text-warm-yellowText shrink-0">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>
                    </span>
                    <div>
                        <p className="text-sm font-medium">Connect Stripe to publish and start selling tickets.</p>
                        <p className="text-xs text-muted mt-1">You can still save this event as a draft. Publishing (and ticket sales) unlocks once Stripe Connect is set up.</p>
                    </div>
                </div>
            )}

            {/* Action bar */}
            {event?.slug && (
                <div className="mb-4 text-right">
                    <a href={`/events/${event.slug}`} target="_blank" rel="noopener noreferrer" className="text-sm text-muted hover:text-text transition-colors">
                        Preview event →
                    </a>
                </div>
            )}
            {errors.length > 0 && (
                <div ref={errorsRef} className="mb-4 bg-warm-red/10 rounded-xl p-4 scroll-mt-24">
                    <p className="text-warm-red text-sm font-medium mb-2">Please fix the following:</p>
                    <ul className="list-disc list-inside space-y-1">
                        {errors.map(e => <li key={e} className="text-warm-red text-xs">{e}</li>)}
                    </ul>
                </div>
            )}
            {/* Action bar — sticks to the bottom of the screen (above the mobile menu) so Save is always in
                reach. Fades out while a ThemedSelect dropdown is open, since on phone that dropdown can
                open low enough to sit behind this bar (DEV-51). */}
            <div className={`sticky bottom-[4.5rem] md:bottom-4 z-30 mt-2 mb-2 bg-white/95 backdrop-blur border border-border rounded-2xl shadow-hover px-4 py-3 flex items-center justify-between gap-3 transition-opacity ${anyDropdownOpen ? 'opacity-0 pointer-events-none' : ''}`}>
                <p className="hidden sm:block text-xs text-muted min-w-0 truncate">
                    {saving
                        ? 'Saving…'
                        : saved
                            ? 'Saved ✓'
                            : bannerUnsaved
                                ? 'Image changed — not saved yet'
                            : isDraft
                                ? 'Draft — not visible to buyers yet'
                                : event?.status === 'published'
                                    ? 'Live — your changes reach buyers when you save'
                                    : `Status: ${event?.status}`}
                </p>
                <div className="flex items-center gap-3 ml-auto">{actionButtons}</div>
            </div>

            {/* Ticket type preset modal */}
            {showTicketPresetModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div onClick={() => setShowTicketPresetModal(false)} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
                    <div className="relative bg-card rounded-2xl shadow-hover p-6 w-full max-w-lg">
                        <div className="flex items-center justify-between mb-5">
                            <h3 className="font-heading text-2xl tracking-wide">CHOOSE TICKET TYPE</h3>
                            <button
                                type="button"
                                onClick={() => setShowTicketPresetModal(false)}
                                aria-label="Close"
                                className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:bg-background hover:text-text transition-colors"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
                            </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                            {[
                                { name: 'General Admission', description: 'Standard entry to the event', icon: '🎟️' },
                                { name: 'VIP', description: 'Premium experience with exclusive access', icon: '⭐' },
                                { name: 'Early Bird', description: 'Limited early release at a special price', icon: '🐦' },
                                { name: 'Student', description: 'Discounted — valid student ID required', icon: '🎓' },
                                { name: 'Group Ticket', description: 'Entry for a group of people', icon: '👥' },
                                { name: 'Under 18', description: 'For attendees aged 17 and under', icon: '🧒' },
                                { name: 'Backstage Pass', description: 'Full access including backstage areas', icon: '🎭' },
                                { name: 'Custom', description: 'Build your own ticket type from scratch', icon: '✏️' },
                            ].map(preset => (
                                <button
                                    key={preset.name}
                                    type="button"
                                    onClick={() => {
                                        setShowTicketPresetModal(false)
                                        addTicketFromPreset(
                                            preset.name === 'Custom' ? '' : preset.name,
                                            preset.name === 'Custom' ? '' : preset.description,
                                            preset.name === 'Group Ticket' ? true : undefined,
                                        )
                                    }}
                                    className="bg-card border border-border rounded-xl p-4 text-center hover:border-warm-red hover:shadow-soft transition-all"
                                >
                                    <div className="text-2xl mb-2">{preset.icon}</div>
                                    <div className="font-bold text-sm mb-1">{preset.name}</div>
                                    <div className="text-xs text-muted line-clamp-2">{preset.description}</div>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
