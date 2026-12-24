import React from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import { sanitizeRichText } from '@/lib/sanitize-html';
import BookingWidget from '@/components/events/BookingWidget';
import ShareButton from '@/components/events/ShareButton';
import EventQRButton from '@/components/events/EventQRButton';
import { Review } from '@/types';
import LikeButton from '@/components/events/LikeButton';
import BannerCarousel from '@/components/events/BannerCarousel';
import PromoterRefCapture from '@/components/events/PromoterRefCapture'
import TrackingLinkCapture from '@/components/events/TrackingLinkCapture'
import EventFaqs from '@/components/events/EventFaqs'
import EventLineup from '@/components/events/EventLineup'
import { cleanFaqs, cleanLineup } from '@/lib/event-extras'
import { isAddressHidden, publicArea } from '@/lib/venue-privacy'
import { revealVenue } from '@/lib/venue-private'
import { MetaPixelViewContent } from '@/components/analytics/MetaPixelEvents';
import OrganiserBadge from '@/components/organisers/OrganiserBadge';

import type { Metadata } from 'next';
import { getDynamicPageMetadata } from '@/lib/seo';
import { getFeeConfig, getOrganiserFeeRules, resolveFeeConfig, calculateBookingFeePerTicket } from '@/lib/fees';
import { listingTicketTypes } from '@/lib/linked-tickets';
import { formatVenueAddress } from '@/lib/format-address';
import { loadCityEvents } from '@/lib/city-pages';
import CityEventsPage from '@/components/events/CityEventsPage';
import { buildEventJsonLd, jsonLdScript, shouldEmitEventJsonLd, type JsonLdTicket } from '@/lib/event-jsonld';

export const revalidate = 120;


// Escapes ilike wildcards so a slug lookup is case-insensitive without becoming a pattern match.
function escapeIlike(value: string): string {
    return value.replace(/[\\%_]/g, m => '\\' + m);
}

// Finds an event by its link. An exact match wins; otherwise the lookup is
// case-insensitive (DEV-17). Two events can have links that differ only in case
// ("Devasabhathalam" and "devasabhathalam"): a bare case-insensitive `.single()`
// matched both, errored, and 404'd both pages (NEW-9).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findEventBySlug(supabase: any, slug: string, columns: string) {
    const exact = await supabase.from('events').select(columns).eq('slug', slug).limit(1)
    if (exact.data?.length) return exact.data[0]
    const loose = await supabase.from('events').select(columns).ilike('slug', escapeIlike(slug)).limit(2)
    // Only a single case-insensitive match is safe to show; with two we can't tell which was meant.
    return loose.data?.length === 1 ? loose.data[0] : null
}

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
    const supabase = createClient();
    const event = await findEventBySlug(supabase, params.slug, 'title, description, banner_url, venue_name, start_at, is_unlisted');

    if (!event) {
        // HX-33: /events/<city> when no event has that link
        const city = await loadCityEvents(params.slug.toLowerCase());
        if (city) {
            return getDynamicPageMetadata(`/events/${params.slug.toLowerCase()}`, '/events/[city]', {
                title: `Events in ${city.name}`,
                description: `What's on in ${city.name}: ${city.events.length} upcoming event${city.events.length === 1 ? '' : 's'}, from club nights to live music. Book tickets on Hexlura.`,
            });
        }
        return { title: 'Event Not Found' };
    }

    // Unlisted events (demo/review events) stay reachable by direct link but must
    // never be indexed or surfaced by search engines.
    if (event.is_unlisted) {
        return { title: event.title, robots: { index: false, follow: false } };
    }

    const dateStr = new Intl.DateTimeFormat('en-GB', {
        weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
        timeZone: 'Europe/London',
    }).format(new Date(event.start_at));

    const plainDescription = event.description
        ? event.description.replace(/<[^>]*>/g, '').slice(0, 160)
        : `${event.title} — ${dateStr}${event.venue_name ? ` at ${event.venue_name}` : ''}`;

    return getDynamicPageMetadata(
        `/events/${params.slug}`,
        '/events/[slug]',
        {
            title: event.title,
            description: plainDescription,
            ogImage: event.banner_url || undefined,
        }
    );
}



export default async function EventDetailPage({ params }: { params: { slug: string } }) {
    const supabase = createClient();
    const serviceClient = createServiceClient();
    const slug = params.slug;

    // Round 1 — event + auth in parallel (no dependency between them)
    const [eventData, { data: { user } }] = await Promise.all([
        findEventBySlug(supabase, slug, '*, ticket_types(*), reviews(*, user:profiles(full_name, avatar_url))'),
        supabase.auth.getUser(),
    ]);

    if (!eventData) {
        // Slug may have been changed since this URL was last shared — check
        // whether it matches a previous slug before giving up with a 404.
        const { data: historyRow } = await serviceClient
            .from('event_slug_history')
            .select('events(slug)')
            .eq('old_slug', slug)
            .maybeSingle();

        const currentSlug = (historyRow?.events as { slug?: string } | null)?.slug;
        if (currentSlug) {
            permanentRedirect(`/events/${currentSlug}`);
        }

        // HX-33: a city page, only while that city has public upcoming events
        const city = await loadCityEvents(slug.toLowerCase());
        if (city) {
            if (slug !== slug.toLowerCase()) permanentRedirect(`/events/${slug.toLowerCase()}`);
            return <CityEventsPage name={city.name} slug={slug.toLowerCase()} events={city.events} />;
        }

        notFound();
    }

    const event = eventData;
    const ticketTypes = (event.ticket_types || [])
        .filter((t: { is_visible: boolean }) => t.is_visible !== false)
        .sort((a: { sort_order: number; price_pence: number }, b: { sort_order: number; price_pence: number }) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.price_pence - b.price_pence);
    const reviews = event.reviews || [];
    // Linked tickets (e.g. a free Child Entry that needs an adult ticket) don't decide the event's price
    const listedTypes = listingTicketTypes(ticketTypes as { price_pence: number; requires_ticket_type_ids?: string[] | null }[]);
    const isAllFree = listedTypes.length > 0 && listedTypes.every((t: { price_pence: number }) => t.price_pence === 0);

    // Round 2 — organiser, like count, user's own like — all independent now that we have event.id + user
    const [
        { data: organiser },
        { count: likeCount },
        { data: userLikeRow },
    ] = await Promise.all([
        serviceClient
            .from('organiser_profiles')
            .select('*')
            .eq('id', event.organiser_id)
            .single(),
        supabase
            .from('likes')
            .select('*', { count: 'exact', head: true })
            .eq('event_id', event.id),
        user
            ? supabase.from('likes').select('id').eq('event_id', event.id).eq('user_id', user.id).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
    ]);

    const userLiked = !!userLikeRow;

    // Round 3 — organiser event count + follow count + user follow — parallel once we have organiser.id
    const [
        { count: organiserEventCountRaw },
        { count: followCountRaw },
        { data: followRow },
        { data: promoteAssignmentRow },
        { count: viewerBookingCount },
    ] = await Promise.all([
        organiser?.id
            // NEW-6: same rule as the organiser's public page - only listed, published or ended
            // events. RLS lets the organiser themself see their drafts/cancelled/private events,
            // so the unfiltered count was inflated (e.g. '3 events' vs 0 on the profile).
            ? supabase.from('events').select('*', { count: 'exact', head: true })
                .eq('organiser_id', organiser.id)
                .eq('is_unlisted', false)
                .in('status', ['published', 'ended'])
            : Promise.resolve({ count: 0, error: null }),
        organiser?.id
            ? supabase.from('follows').select('*', { count: 'exact', head: true }).eq('organiser_id', organiser.id)
            : Promise.resolve({ count: 0, error: null }),
        organiser?.id && user
            ? supabase.from('follows').select('id').eq('organiser_id', organiser.id).eq('user_id', user.id).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        // Viewer's own promoter assignment for this event (RLS: promoters read own rows)
        user
            ? supabase
                .from('promoter_event_assignments')
                .select('status, promoter:promoter_profiles!inner(user_id)')
                .eq('event_id', event.id)
                .eq('promoter.user_id', user.id)
                .maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        // HX-19: only needed when the organiser hides the address until booking
        user && isAddressHidden(event)
            ? supabase.from('bookings').select('id', { count: 'exact', head: true })
                .eq('event_id', event.id).eq('user_id', user.id).eq('status', 'confirmed')
            : Promise.resolve({ count: 0, error: null }),
    ]);

    const organiserEventCount = organiserEventCountRaw ?? 0;
    const followCount = followCountRaw ?? 0;
    const userFollowing = !!followRow;

    // HX-19: the street address stays private until booked, unless this viewer has a confirmed
    // booking for the event or runs it. Everyone else sees the area (or city) only.
    const isOwnEvent = !!(user && organiser?.user_id === user.id);
    const hideAddress = isAddressHidden(event) && !isOwnEvent && (viewerBookingCount ?? 0) === 0;
    // Allowed to see it (organiser, or a buyer with a booking): the full address is stored
    // privately while hidden (migration 101), so put it back for this viewer only.
    if (isAddressHidden(event) && !hideAddress) Object.assign(event, await revealVenue(event.id, event));
    const areaText = publicArea(event);
    const venueAddressText = hideAddress
        ? (areaText ? `${areaText} · full address on your ticket` : 'Full address on your ticket after booking')
        : formatVenueAddress(event.venue_address, event.venue_postcode, { venueName: event.venue_name });
    const mapsQuery = hideAddress
        ? [areaText, 'UK'].filter(Boolean).join(' ')
        : `${event.venue_address} ${event.venue_name}`;
    // The widget is a client component, so its props are in the page source: a hidden address
    // (and the exact map pin) must not travel with them.
    const widgetEvent = hideAddress
        ? { ...event, venue_address: null, venue_postcode: null, lat: null, lng: null, venue_lat: null, venue_lng: null }
        : event;
    const faqs = cleanFaqs(event.faqs);
    const lineup = cleanLineup(event.lineup);

    // "Promote this event" button state — hidden for the event's own organiser,
    // declined requesters, and non-published events
    const assignmentStatus = (promoteAssignmentRow as { status?: string } | null)?.status;
    let promoteState: 'none' | 'requested' | 'active' | 'invited' | null;
    if (event.status !== 'published' || (user && organiser?.user_id === user.id) || assignmentStatus === 'declined') {
        promoteState = null;
    } else if (assignmentStatus === 'active') {
        promoteState = 'active';
    } else if (assignmentStatus === 'requested') {
        promoteState = 'requested';
    } else if (assignmentStatus === 'invited') {
        promoteState = 'invited';
    } else {
        promoteState = 'none'; // no relationship yet, or previously removed (may re-request)
    }

    const formattedDate = new Intl.DateTimeFormat('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Europe/London',
    }).format(new Date(event.start_at));

    const timeOpts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London' };
    const shortDateOpts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'Europe/London' };

    // Compare calendar dates in London tz (en-CA gives YYYY-MM-DD)
    const startDateUK = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(event.start_at));
    const endDateUK = event.end_at ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(event.end_at)) : null;
    const isMultiDay = !!endDateUK && endDateUK !== startDateUK;

    const startTime = new Intl.DateTimeFormat('en-US', timeOpts).format(new Date(event.start_at));
    const endTime = event.end_at
        ? new Intl.DateTimeFormat('en-US', timeOpts).format(new Date(event.end_at))
        : null;
    const endShortDate = event.end_at
        ? new Intl.DateTimeFormat('en-GB', shortDateOpts).format(new Date(event.end_at))
        : null;

    // Helper: format a UTC ISO string as "10 Apr, 9:30 PM" in London tz
    function fmtCheckin(iso: string): string {
        const d = new Date(iso);
        const date = new Intl.DateTimeFormat('en-GB', shortDateOpts).format(d);
        const time = new Intl.DateTimeFormat('en-US', timeOpts).format(d);
        return `${date}, ${time}`;
    }

    // Buyer-facing prices include this organiser's fees — default, waived or admin-set custom —
    // worked out by the same rule checkout charges by (lib/fees.ts resolveFeeConfig).
    const liveFeeConfig = await getFeeConfig();
    let bookingFeeConfig = resolveFeeConfig(liveFeeConfig, {
        bookingFeeExempt: !!organiser?.booking_fee_exempt,
        processingFeeExempt: !!organiser?.processing_fee_exempt,
        override: null,
    });
    if (event.organiser_id) {
        try {
            bookingFeeConfig = resolveFeeConfig(liveFeeConfig, await getOrganiserFeeRules(event.organiser_id));
        } catch (err) {
            // Display only — checkout re-reads the rules and shows the exact amount before payment.
            console.error('Event page: organiser fee rules read failed:', err);
        }
    }

    const policyMap: Record<string, { label: string; cls: string }> = {
        'No refunds': { label: 'No Refunds', cls: 'border-warm-red text-warm-red' },
        'Refunds up to 48 hours before event': { label: 'Refunds up to 48hrs before event', cls: 'border-warm-amber text-warm-amberText' },
        'Refunds up to 7 days before event': { label: 'Refunds up to 7 days before event', cls: 'border-warm-amber text-warm-amberText' },
        'Full refunds always available': { label: 'Refunds Available', cls: 'border-warm-green text-warm-green' },
    }
    // Keyed on the exact sentence EventForm saves (components/organiser/EventForm.tsx's REFUND_POLICIES).
    const refundPolicy = event.refund_policy ? policyMap[event.refund_policy] : undefined

    let youtubeId: string | null = null
    if (event.youtube_url) {
        try {
            const parsed = new URL(event.youtube_url)
            youtubeId = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1) : parsed.searchParams.get('v')
        } catch { }
    }

    // HX-36: Google event data. Hidden ticket types are already left out of ticketTypes, and
    // linked tickets (Child Entry) out of listedTypes.
    const eventJsonLd = shouldEmitEventJsonLd(event)
        ? buildEventJsonLd({
            event,
            organiser,
            tickets: listedTypes as unknown as JsonLdTicket[],
            // Same all-in figure as the ticket list: price + booking fee + the per-order fee
            allInPence: t => t.price_pence > 0
                ? t.price_pence + calculateBookingFeePerTicket(t.price_pence, bookingFeeConfig) + bookingFeeConfig.processingFeePence
                : 0,
        })
        : null

    const headingClass = 'font-heading text-2xl tracking-wide mb-3'
    const iconClass = 'text-muted mt-0.5 shrink-0'

    return (
        <div className="flex flex-col lg:block">
            {eventJsonLd && (
                <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(eventJsonLd) }} />
            )}

            {/* Organiser badge — full width, above the grid on desktop only. On mobile a second
                copy renders inside the grid, right after the title/tickets/share block and before
                About (see below), so the ticket price stays near the top (DEV-07). */}
            {organiser && (
                <div className="hidden lg:contents">
                    <OrganiserBadge
                        organiser={organiser}
                        organiserEventCount={organiserEventCount}
                        followCount={followCount}
                        userFollowing={userFollowing}
                        userLiked={userLiked}
                        likeCount={likeCount ?? 0}
                        eventId={event.id}
                        isLoggedIn={!!user}
                        promoteState={promoteState}
                    />
                </div>
            )}

            <div className="order-1 lg:order-none max-w-7xl mx-auto px-6 lg:px-10 pb-10">
                {/* Promoter referral capture: reads ?ref=, sets cookie, logs click. Renders nothing. */}
                <PromoterRefCapture eventId={event.id} />
                {/* HX-27: organiser tracking links (?src=CODE). Renders nothing. */}
                <TrackingLinkCapture eventId={event.id} />
                <MetaPixelViewContent
                    organiserPixelId={organiser?.meta_pixel_id}
                    eventId={event.id}
                    eventName={event.title}
                    valuePence={listedTypes.length > 0 ? listedTypes[0].price_pence : 0}
                />

                {/* Mobile order: poster, title/info/tickets, then the text sections.
                    Desktop: poster + text sections stacked in the left column, tickets sticky on the right. */}
                <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-x-10 gap-y-6 lg:gap-y-0">

                    {/* ============ POSTER (+ hashtags) ============ */}
                    <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:mb-8">
                        {/* Poster (portrait: 3:4 mobile / 2:3 desktop) */}
                        <div className={`relative rounded-3xl overflow-hidden aspect-[3/4] md:aspect-[2/3] w-full max-w-sm md:max-w-none md:w-4/5 mx-auto md:mx-0 bg-gradient-to-br from-accent to-warm-orange shadow-card ${event.tags?.length > 0 ? 'mb-6' : ''}`}>
                            <BannerCarousel
                                images={(event.banner_images?.length ? event.banner_images : event.banner_url ? [event.banner_url] : [])}
                                title={event.title}
                            />
                        </div>

                        {/* Tags */}
                        {event.tags?.length > 0 && (
                            <div className="flex gap-2 flex-wrap">
                                {event.tags.map((tag: string) => (
                                    <span key={tag} className="inline-block px-3 py-1.5 rounded-xl bg-border text-muted text-xs font-medium leading-relaxed break-words max-w-full">{tag}</span>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* ============ ORGANISER (mobile only): after title/tickets/share, before About ============ */}
                    {/* -mx-6 lets the cover photo run edge to edge like it does on desktop; the badge
                        pads its own card. -mb-6 cancels the card's mb-6 so the grid gap alone spaces it. */}
                    {organiser && (
                        <div className="order-3 lg:hidden -mx-6 -mb-6 mt-2">
                            <OrganiserBadge
                                organiser={organiser}
                                organiserEventCount={organiserEventCount}
                                followCount={followCount}
                                userFollowing={userFollowing}
                                userLiked={userLiked}
                                likeCount={likeCount ?? 0}
                                eventId={event.id}
                                isLoggedIn={!!user}
                                promoteState={promoteState}
                            />
                        </div>
                    )}

                    {/* ============ ABOUT, location, reviews (below tickets and organiser on mobile) ============ */}
                    <div className="min-w-0 order-4 lg:order-none lg:col-start-1 lg:row-start-2">
                        {/* YouTube Embed */}
                        {youtubeId && (
                            <div className="mb-8 rounded-2xl overflow-hidden shadow-soft" style={{ aspectRatio: '16/9', width: '100%' }}>
                                <iframe
                                    src={`https://www.youtube.com/embed/${youtubeId}`}
                                    style={{ width: '100%', height: '100%', border: 'none' }}
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                />
                            </div>
                        )}

                        {/* About — hidden entirely when there's nothing to show (DEV-22) */}
                        {event.description && (
                            <section className="mb-8">
                                <h2 className={headingClass}>ABOUT THIS EVENT</h2>
                                <div
                                    className="text-sm text-muted leading-relaxed [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_h2]:font-heading [&_h2]:text-xl [&_h2]:text-text [&_h2]:mt-5 [&_h2]:mb-2 [&_h3]:font-semibold [&_h3]:text-text [&_a]:text-accent [&_a]:underline"
                                    dangerouslySetInnerHTML={{ __html: sanitizeRichText(event.description) }}
                                />
                            </section>
                        )}

                        {/* HX-20: line-up and FAQs, shown only when the organiser added them */}
                        {lineup.length > 0 && <EventLineup lineup={lineup} headingClass={headingClass} />}

                        {/* Location */}
                        <section className="mb-8">
                            <h2 className={headingClass}>LOCATION</h2>
                            {(() => {
                                const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}`;
                                return (
                                    <div className="bg-card rounded-2xl border border-border shadow-soft p-4 flex items-center justify-between gap-4 flex-wrap">
                                        <div>
                                            <p className="font-semibold text-sm">{event.venue_name}</p>
                                            <p className="text-xs text-muted">{venueAddressText}</p>
                                        </div>
                                        <a
                                            href={mapsUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-xs font-semibold text-accent hover:underline shrink-0"
                                        >
                                            {hideAddress ? 'See the area on Google Maps →' : 'Open in Google Maps →'}
                                        </a>
                                    </div>
                                );
                            })()}
                        </section>

                        {faqs.length > 0 && <EventFaqs faqs={faqs} headingClass={headingClass} />}

                        {/* Reviews — hidden entirely when there are none (DEV-22) */}
                        {reviews.length > 0 && (
                            <section>
                                <h2 className={headingClass}>ATTENDEE REVIEWS</h2>
                                <div className="space-y-4">
                                    {reviews.map((review: Review) => (
                                        <div key={review.id} className="bg-card rounded-2xl border border-border shadow-soft p-4">
                                            <div className="flex items-center justify-between mb-2">
                                                <p className="font-semibold text-sm">{review.user?.full_name || 'Anonymous'}</p>
                                                <span className="text-warm-amber text-xs tracking-wide">
                                                    {"★".repeat(review.rating ?? 0)}{"☆".repeat(5 - (review.rating ?? 0))}
                                                </span>
                                            </div>
                                            <p className="text-sm text-muted">{review.comment}</p>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        )}
                    </div>

                    {/* ============ RIGHT: title, meta, tickets ============ */}
                    <div className="order-2 lg:order-none lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-start lg:sticky lg:top-24 h-fit">

                        <div className="mb-3">
                            <span className="inline-block px-3 py-1 rounded-full bg-text text-white text-xs font-semibold" style={{ background: '#1A0E0C' }}>
                                {event.category}
                            </span>
                        </div>

                        <h1 className="font-heading text-4xl leading-none uppercase mb-4">{event.title}</h1>

                        {event.status === 'cancelled' && (
                            <div className="mb-4 rounded-2xl border border-warm-red bg-warm-red/10 p-4">
                                <p className="font-heading text-lg tracking-wide text-warm-red">THIS EVENT HAS BEEN CANCELLED</p>
                                <p className="text-sm text-muted mt-1">Tickets are no longer on sale. If you already booked, check your bookings for refund status.</p>
                            </div>
                        )}

                        {/* Date and venue */}
                        <div className="bg-card rounded-2xl border border-border shadow-soft p-4 space-y-3 mb-4">
                            <div className="flex items-start gap-3">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={iconClass}><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M8 2v4M16 2v4M3 10h18" /></svg>
                                <div>
                                    <p className="text-sm font-semibold">{formattedDate}</p>
                                    {isMultiDay ? (
                                        <p className="text-xs text-muted">{startTime} → {endShortDate}, {endTime} (UK Time)</p>
                                    ) : (
                                        <p className="text-xs text-muted">{startTime}{endTime && endTime !== startTime ? ` – ${endTime}` : ''} (UK Time)</p>
                                    )}
                                </div>
                            </div>
                            <div className="flex items-start gap-3">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={iconClass}><path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>
                                <div>
                                    <p className="text-sm font-semibold">{event.venue_name}</p>
                                    <p className="text-xs text-muted">{venueAddressText}</p>
                                </div>
                            </div>
                            {event.checkin_start_at && (() => {
                                const openStr = fmtCheckin(event.checkin_start_at)
                                const closeStr = event.checkin_end_at ? fmtCheckin(event.checkin_end_at) : null
                                return (
                                    <div className="flex items-start gap-3">
                                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={iconClass}><path d="M13 4H3a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h10" /><path d="M18 8l4 4-4 4" /><path d="M8 12h14" /></svg>
                                        <div>
                                            <p className="text-sm font-semibold">Doors / check-in</p>
                                            <p className="text-xs text-muted">{closeStr ? `Opens ${openStr} · Closes ${closeStr}` : `Opens ${openStr}`}</p>
                                        </div>
                                    </div>
                                )
                            })()}
                        </div>

                        {/* Booking widget */}
                        {event.status !== 'cancelled' && (
                            <div id="booking-widget">
                                <BookingWidget event={widgetEvent} ticketTypes={ticketTypes} feeConfig={bookingFeeConfig} />
                            </div>
                        )}

                        <div className="mt-5">
                        {/* Refund policy badge */}
                        {refundPolicy && (
                            <div className="mb-4">
                                <span className={`inline-block px-3 py-1.5 rounded-full border text-xs font-semibold mb-1 ${refundPolicy.cls}`}>{refundPolicy.label}</span>
                                <p className="text-xs text-muted">Booking and order fees are non-refundable</p>
                            </div>
                        )}

                        {/* Free event badge */}
                        {isAllFree && (
                            <div className="mb-4">
                                <span className="inline-block px-3 py-1.5 rounded-full bg-warm-green/10 text-warm-green text-xs font-bold tracking-wide uppercase">Free Event</span>
                                <p className="text-xs text-muted mt-1.5">Reserve your free spot before it fills up</p>
                            </div>
                        )}

                        {/* Favourite & Share buttons */}
                        <div className="flex items-center gap-2 mt-4 flex-wrap">
                            <LikeButton
                                eventId={event.id}
                                initialLiked={userLiked}
                                initialCount={likeCount ?? 0}
                                isLoggedIn={!!user}
                            />
                            <ShareButton title={event.title} />
                            <EventQRButton />
                        </div>

                        </div>
                    </div>

                </div>
            </div>
        </div>
    );
}
