import React from 'react';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import EventCard from '@/components/events/EventCard';
import ShareButton from '@/components/events/ShareButton';
import ReviewsSection from '@/components/organisers/ReviewsSection';
import PortfolioSection from '@/components/organisers/PortfolioSection';
import OrganiserBadge from '@/components/organisers/OrganiserBadge';
import { Event, Review } from '@/types';
import type { Metadata } from 'next';
import { getDynamicPageMetadata } from '@/lib/seo';
import { getListingFees } from '@/lib/fees';
import { FeeProvider } from '@/lib/fee-context';

export const revalidate = 60;

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
    const serviceClient = createServiceClient();
    const { data: org } = await serviceClient
        .from('organiser_profiles')
        .select('org_name, description, logo_url, cover_url')
        .eq('slug', params.slug)
        .single();

    if (!org) return { title: 'Organiser Not Found' };

    const plainDescription = org.description
        ? org.description.replace(/<[^>]*>/g, '').slice(0, 160)
        : `Events by ${org.org_name} on Hexlura`;

    return getDynamicPageMetadata(
        `/organisers/${params.slug}`,
        '/organisers/[slug]',
        {
            title: org.org_name,
            description: plainDescription,
            // DEV-11: the wide cover suits link previews best; fall back to the logo.
            ogImage: org.cover_url || org.logo_url || undefined,
        }
    );
}


type OrganiserRow = {
    id: string;
    user_id: string;
    org_name: string;
    slug: string;
    description: string | null;
    website: string | null;
    logo_url: string | null;
    avatar_url: string | null;
    organiser_type: string | null;
    cover_url: string | null;
    social_instagram: string | null;
    social_facebook: string | null;
    social_website: string | null;
    social_tiktok: string | null;
    social_youtube: string | null;
    social_twitter: string | null;
    social_linkedin: string | null;
    social_spotify: string | null;
    social_links: Record<string, string> | null;
    location: string | null;
    is_approved: boolean;
    is_suspended: boolean;
    approved_at: string | null;
    approved_by: string | null;
    created_at: string;
};






export default async function OrganiserProfilePage({ params }: { params: { slug: string } }) {
    const supabase = createClient();
    const serviceClient = createServiceClient();
    const slug = params.slug;

    // These two don't depend on each other - was two sequential round trips, now one wait.
    const [{ data: organiserData, error: organiserErr }, { data: { user } }] = await Promise.all([
        serviceClient
            .from('organiser_profiles')
            .select('*, profile:profiles!organiser_profiles_user_id_fkey(avatar_url)')
            .eq('slug', slug)
            .single(),
        supabase.auth.getUser(),
    ]);

    if (organiserErr || !organiserData) {
        // HX-48: the organiser may have changed their handle since this link was shared.
        // (Before migration 099 the table doesn't exist: the read just errors and we 404 as before.)
        const { data: historyRow } = await serviceClient
            .from('organiser_slug_history')
            .select('organiser:organiser_profiles(slug)')
            .eq('old_slug', slug)
            .maybeSingle();
        const currentSlug = (historyRow?.organiser as { slug?: string } | null)?.slug;
        if (currentSlug && currentSlug !== slug) {
            permanentRedirect(`/organisers/${encodeURIComponent(currentSlug)}`);
        }
        notFound();
    }

    const rawOrganiser = organiserData as unknown as OrganiserRow & { profile: { avatar_url: string | null } | null };
    const organiser: OrganiserRow = {
        ...rawOrganiser,
        // Prefer profiles.avatar_url; fall back to organiser_profiles.logo_url
        avatar_url: rawOrganiser.profile?.avatar_url || rawOrganiser.logo_url || null,
    };
    const now = new Date().toISOString();

    // None of these depend on each other - was 6 sequential round trips (DEV-20).
    const [
        { data: upcomingData },
        { data: pastData },
        { data: allEventRows },
        { count: totalEventsCount },
        { count: followerCount },
        { data: portfolioData, error: portfolioError },
        listingFees,
    ] = await Promise.all([
        supabase
            .from('events')
            .select('*, ticket_types(*)')
            .eq('organiser_id', organiser.id)
            .eq('status', 'published')
            .eq('is_unlisted', false)
            .or(`end_at.gte.${now},end_at.is.null`)
            .order('start_at', { ascending: true })
            .limit(10),
        supabase
            .from('events')
            .select('*, ticket_types(*)')
            .eq('organiser_id', organiser.id)
            .eq('status', 'ended')
            .eq('is_unlisted', false)
            .order('start_at', { ascending: false })
            .limit(6),
        supabase
            .from('events')
            .select('id')
            .eq('organiser_id', organiser.id),
        supabase
            .from('events')
            .select('*', { count: 'exact', head: true })
            .eq('organiser_id', organiser.id)
            .eq('is_unlisted', false)
            .in('status', ['published', 'ended']),
        supabase
            .from('follows')
            .select('*', { count: 'exact', head: true })
            .eq('organiser_id', organiser.id),
        supabase
            .from('organiser_portfolio')
            .select('id, type, url, thumbnail_url, caption, display_order')
            .eq('organiser_id', organiser.id)
            .eq('is_active', true)
            .order('display_order', { ascending: true })
            .limit(20),
        getListingFees(),
    ]);

    const allEventIds = (allEventRows || []).map((e: { id: string }) => e.id);

    const upcomingEvents = (upcomingData || []).map(ev => ({ ...ev, organiser })) as Event[];
    const pastEvents = (pastData || []).map(ev => ({ ...ev, organiser })) as Event[];

    let portfolio: { id: string; type: 'photo' | 'video'; url: string; thumbnail_url: string | null; caption: string | null; display_order: number }[] = [];
    if (!portfolioError && portfolioData) {
        portfolio = portfolioData as typeof portfolio;
    }

    // These three depend on `user` and/or `allEventIds`, but not on each other.
    const [followRowResult, reviewsResult, canReviewBookingResult] = await Promise.all([
        user
            ? supabase.from('follows').select('id').eq('organiser_id', organiser.id).eq('user_id', user.id).single()
            : Promise.resolve({ data: null }),
        allEventIds.length > 0
            ? supabase.from('reviews').select('*, user:profiles(full_name)').in('event_id', allEventIds).eq('is_visible', true).order('created_at', { ascending: false })
            : Promise.resolve({ data: [] as (Review & { user?: { full_name: string | null } })[] }),
        (user && allEventIds.length > 0 && user.id !== organiser.user_id)
            ? supabase.from('bookings').select('id, event:events!inner(end_at)').eq('user_id', user.id).eq('status', 'confirmed').in('event_id', allEventIds).lt('event.end_at', now).limit(1).single()
            : Promise.resolve({ data: null }),
    ]);

    const userFollowing = !!followRowResult.data;

    const reviews = reviewsResult.data || [];
    const reviewCount = reviews.length;
    const averageRating = reviewCount > 0 ? reviews.reduce((acc, r) => acc + (r.rating ?? 0), 0) / reviewCount : 0;

    const canReview = !!canReviewBookingResult.data;
    let hasReviewed = false;
    if (canReview) {
        const { data: existingReview } = await supabase
            .from('reviews')
            .select('id')
            .eq('user_id', user!.id)
            .in('event_id', allEventIds)
            .single();
        hasReviewed = !!existingReview;
    }

    const h2 = 'font-heading text-2xl lg:text-3xl tracking-wide'
    const countPill = 'ml-2 text-xs font-semibold px-2.5 py-1 rounded-full bg-border align-middle'

    return (
        <FeeProvider fees={listingFees}>
        <div>

            {/* ─── ORGANISER BADGE ─── */}
            <OrganiserBadge
                organiser={organiser}
                organiserEventCount={totalEventsCount ?? 0}
                followCount={followerCount ?? 0}
                userFollowing={userFollowing}
                isLoggedIn={!!user}
                averageRating={averageRating}
                reviewCount={reviewCount}
                extraActions={
                    <ShareButton title={organiser.org_name} />
                }
            />

            <div className="max-w-7xl mx-auto px-6 lg:px-10 pb-6">

                {/* ─── UPCOMING EVENTS ─── */}
                <section className="mb-14">
                    <div className="flex items-center mb-5">
                        <h2 className={h2}>UPCOMING EVENTS<span className={countPill}>{upcomingEvents.length}</span></h2>
                        <Link href={`/events?organiser=${organiser.slug}`} className="ml-auto text-sm font-semibold text-accent hover:underline">
                            See All →
                        </Link>
                    </div>

                    {upcomingEvents.length > 0 ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-5">
                            {upcomingEvents.map(event => (
                                <EventCard key={event.id} event={event} />
                            ))}
                        </div>
                    ) : (
                        <div className="text-center py-10 text-sm text-muted bg-card rounded-2xl border border-dashed border-border">
                            No upcoming events at the moment. Check back soon!
                        </div>
                    )}
                </section>

                {/* ─── PAST EVENTS ─── */}
                {pastEvents.length > 0 && (
                    <section className="mb-14">
                        <h2 className={`${h2} mb-4`}>PAST EVENTS<span className={countPill}>{pastEvents.length}</span></h2>
                        <div className="flex gap-5 overflow-x-auto overflow-y-hidden pb-2" style={{ scrollbarWidth: 'none' }}>
                            {pastEvents.map(event => (
                                <div key={event.id} className="shrink-0 w-40 sm:w-44 opacity-80">
                                    <EventCard event={event} compact />
                                </div>
                            ))}
                        </div>
                    </section>
                )}

                {/* ─── PORTFOLIO ─── */}
                {portfolio.length > 0 && (
                    <section className="mb-14">
                        <h2 className={`${h2} mb-4`}>PORTFOLIO</h2>
                        <PortfolioSection items={portfolio} />
                    </section>
                )}

                {/* ─── REVIEWS ─── */}
                <section className="mb-10">
                    <ReviewsSection
                        organiserId={organiser.id}
                        reviews={reviews.slice(0, 5)}
                        averageRating={averageRating}
                        reviewCount={reviewCount}
                        canReview={canReview}
                        hasReviewed={hasReviewed}
                        isLoggedIn={!!user}
                    />
                </section>
            </div>

        </div>
        </FeeProvider>
    );
}
