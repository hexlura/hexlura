'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Event, TicketType } from '@/types';
import { trackMetaEvent } from '@/components/analytics/MetaPixelEvents';
import { fetchGuestCheckoutEnabled } from '@/lib/guest-checkout-client';
import { formatPence, calculateBookingFeePerTicket, type FeeConfig } from '@/lib/fees';
import { isLinkedTicket, linkedAllowance, unlockingNames, type LinkableTicket } from '@/lib/linked-tickets';
import { isNotOnSaleYet, formatOnSaleAt, isLastFew } from '@/lib/tickets/sale-labels';

type GroupTicketType = TicketType & { is_group?: boolean; group_size?: number };

interface BookingWidgetProps {
    event: Event;
    ticketTypes: GroupTicketType[];
    initialQuantities?: Record<string, number>;
    /** Live fee config for this event's organiser (exemptions already applied) */
    feeConfig: FeeConfig;
}

export default function BookingWidget({ event, ticketTypes, initialQuantities, feeConfig }: BookingWidgetProps) {
    const router = useRouter();
    const [selectedTickets, setSelectedTickets] = useState<Record<string, number>>(initialQuantities ?? {});
    const [checkoutLoading, setCheckoutLoading] = useState(false);
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [restoredToast, setRestoredToast] = useState(false);
    const [reservationExpiry, setReservationExpiry] = useState<Date | null>(null);
    const [reservationError, setReservationError] = useState('');
    const [waitlistStatus, setWaitlistStatus] = useState<'idle' | 'checking' | 'loading' | 'joined' | 'error'>('idle');
    // Shown in place of the CTA when the visitor has no session — choose to continue as
    // guest (silent Supabase anonymous auth) or log in before the ticket hold is reserved.
    const [showAuthChoice, setShowAuthChoice] = useState(false);
    // Admin switch (platform_settings.guest_checkout_enabled). Off by default; only
    // read when the auth choice is about to be shown.
    const [guestEnabled, setGuestEnabled] = useState(false);
    const widgetRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const raw = localStorage.getItem('hexlura_pending_checkout');
        if (!raw) return;
        try {
            const pending = JSON.parse(raw);
            if (pending.eventId === event.id && pending.tickets) {
                setSelectedTickets(pending.tickets);
                localStorage.removeItem('hexlura_pending_checkout');
                setRestoredToast(true);
                setTimeout(() => setRestoredToast(false), 4000);
                setTimeout(() => {
                    widgetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }, 100);
            }
        } catch {
            // ignore malformed data
        }
    }, [event.id]);

    useEffect(() => {
        if (!reservationExpiry) return;
        const diff = reservationExpiry.getTime() - Date.now();
        const timeout = setTimeout(() => {
            setReservationExpiry(null);
            setReservationError('Reservation expired — please try again');
            setCheckoutLoading(false);
        }, Math.max(0, diff));
        return () => clearTimeout(timeout);
    }, [reservationExpiry]);

    const handleQuantityChange = (ticketId: string, value: number) => {
        setSelectedTickets(prev => ({ ...prev, [ticketId]: value }));
    };

    // Linked tickets (e.g. a free Child Entry): unlocked only by the ordinary tickets chosen in this
    // order. Their quantity is capped at what those allow, so lowering the adult tickets lowers
    // them too. Ordinary tickets work exactly as before.
    const typesById: Record<string, LinkableTicket> = Object.fromEntries(ticketTypes.map(t => [t.id, t]));
    const ordinaryQty: Record<string, number> = Object.fromEntries(
        ticketTypes.filter(t => !isLinkedTicket(t)).map(t => [t.id, selectedTickets[t.id] || 0]),
    );
    const allowanceFor = (ticket: GroupTicketType) => linkedAllowance(ticket, ordinaryQty, typesById);

    const effectiveQty = (ticket: GroupTicketType) => {
        // HX-11: a ticket whose start-selling time hasn't come can't be picked yet
        if (isNotOnSaleYet(ticket)) return 0;
        const chosen = selectedTickets[ticket.id] || 0;
        if (!isLinkedTicket(ticket)) return chosen;
        const capped = Math.min(chosen, allowanceFor(ticket));
        // Below the ticket's own minimum after the cap? Then none, as the quantity list offers
        return capped < (ticket.min_per_order && ticket.min_per_order > 1 ? ticket.min_per_order : 1) ? 0 : capped;
    };

    const subtotal = ticketTypes.reduce((sum, ticket) => {
        const qty = effectiveQty(ticket);
        return sum + ticket.price_pence * qty;
    }, 0);

    // Buyers see the booking fee built into each ticket price, as at checkout
    const bookingFeeTotal = ticketTypes.reduce(
        (sum, ticket) => sum + calculateBookingFeePerTicket(ticket.price_pence, feeConfig) * effectiveQty(ticket),
        0,
    );
    const processingFee = subtotal > 0 ? feeConfig.processingFeePence : 0;

    const hasSelectedTickets = ticketTypes.some(t => effectiveQty(t) > 0);
    const hasNoTickets = ticketTypes.length === 0;
    const isComingSoon = hasNoTickets || event.ticket_availability === 'coming_soon';
    // A ticket whose organiser-set stop-selling date has passed shows as sold out even if stock remains
    const isTicketSoldOut = (t: (typeof ticketTypes)[number]) =>
        (t.quantity_total - t.quantity_sold) <= 0 || (!!t.sale_ends_at && new Date(t.sale_ends_at) < new Date());
    // A linked ticket can't be bought alone, so it doesn't keep an otherwise sold-out event on sale
    const ordinaryTypes = ticketTypes.filter(t => !isLinkedTicket(t));
    const isAllSoldOut = !isComingSoon && (ordinaryTypes.length > 0 ? ordinaryTypes : ticketTypes).every(isTicketSoldOut);
    const isEventEnded = event.end_at ? new Date(event.end_at) < new Date() : false;

    useEffect(() => {
        if (!isAllSoldOut && !isComingSoon) return
        setWaitlistStatus('checking')
        fetch(`/api/waitlist?event_id=${event.id}`)
            .then(r => r.json())
            .then(d => setWaitlistStatus(d.onWaitlist ? 'joined' : 'idle'))
            .catch(() => setWaitlistStatus('idle'))
    }, [isAllSoldOut, isComingSoon, event.id])

    async function handleJoinWaitlist() {
        const supabase = createClient()
        const { data: { session } } = await supabase.auth.getSession()
        if (!session) {
            router.push(`/auth/login?next=${encodeURIComponent(window.location.pathname)}`)
            return
        }
        setWaitlistStatus('loading')
        try {
            const res = await fetch('/api/waitlist', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ event_id: event.id }),
            })
            const data = await res.json()
            if (data.success) {
                trackMetaEvent('Lead', { content_name: event.title, content_ids: [event.id], content_category: 'waitlist' })
                setWaitlistStatus('joined')
            } else {
                setWaitlistStatus('error')
            }
        } catch {
            setWaitlistStatus('error')
        }
    }
    const isFreeSelection = hasSelectedTickets && subtotal === 0;

    async function handleCheckout() {
        setCheckoutLoading(true);
        trackMetaEvent('AddToCart', {
            content_ids: [event.id],
            content_name: event.title,
            content_type: 'product',
            value: (subtotal + bookingFeeTotal + processingFee) / 100,
            currency: 'GBP',
        });
        setReservationError('');

        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();

        // No session, or a leftover guest session: guests are only let through while the
        // admin switch is on. Otherwise the buyer must log in / register.
        if (!session || session.user.is_anonymous) {
            const guestOk = await fetchGuestCheckoutEnabled();
            if (!session || !guestOk) {
                setGuestEnabled(guestOk);
                setCheckoutLoading(false);
                setShowAuthChoice(true);
                return;
            }
        }

        await reserveAndGoToCheckout();
    }

    function saveSelectionAndGo(path: '/auth/login' | '/auth/register') {
        const returnUrl = window.location.pathname;
        const eventSlug = returnUrl.split('/events/')[1];
        localStorage.setItem('hexlura_pending_checkout', JSON.stringify({
            eventSlug,
            eventId: event.id,
            tickets: selectedTickets,
            returnUrl,
        }));
        router.push(`${path}?next=${encodeURIComponent(returnUrl)}`);
    }

    function logInInstead() {
        saveSelectionAndGo('/auth/login');
    }

    function createAccountInstead() {
        saveSelectionAndGo('/auth/register');
    }

    async function continueAsGuest() {
        setCheckoutLoading(true);
        const supabase = createClient();
        const { error } = await supabase.auth.signInAnonymously();
        if (error) {
            console.error('signInAnonymously failed:', error.status, error.message, error);
            setReservationError(`Unable to continue as guest (${error.status ?? '?'}: ${error.message}).`);
            setCheckoutLoading(false);
            return;
        }
        setShowAuthChoice(false);
        await reserveAndGoToCheckout();
    }

    async function reserveAndGoToCheckout() {
        const selectedItems = ticketTypes
            .map(ticket => ({ id: ticket.id, qty: effectiveQty(ticket) }))
            .filter(({ qty }) => qty > 0);

        const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        try {
            const res = await fetch('/api/reservations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    tickets: selectedItems.map(({ id, qty }) => ({ ticket_type_id: id, quantity: qty })),
                    session_id: sessionId,
                }),
            });
            const data = await res.json();

            if (!data.success) {
                setReservationError('Sorry, these tickets just sold out');
                setCheckoutLoading(false);
                return;
            }

            setReservationExpiry(new Date(data.expires_at));
        } catch {
            setReservationError('Failed to reserve tickets. Please try again.');
            setCheckoutLoading(false);
            return;
        }

        const ticketsParam = selectedItems.map(({ id, qty }) => `${id}:${qty}`).join(',');
        router.push(`/checkout?event_id=${event.id}&tickets=${ticketsParam}`);
    }

    const cardClass = 'bg-card rounded-2xl border border-border shadow-card p-5'
    const cta = 'w-full py-3.5 rounded-full bg-accent text-white font-semibold text-center shadow-glow hover:brightness-110 transition disabled:opacity-50 disabled:shadow-none disabled:cursor-not-allowed flex items-center justify-center gap-2'
    const ghostCta = 'w-full py-3.5 rounded-full border border-border bg-card font-semibold text-center hover:bg-background transition disabled:opacity-50 flex items-center justify-center gap-2'
    const noticeClass = 'rounded-xl bg-background border border-border text-center px-4 py-4 mb-4'
    const okClass = 'rounded-xl bg-warm-green/10 text-warm-green text-center px-4 py-3.5 text-sm font-semibold'

    if (isEventEnded) {
        return (
            <div className={cardClass}>
                <p className="font-heading text-xl tracking-wide mb-4">TICKETS</p>
                <div className={`${noticeClass} text-sm font-semibold text-muted`}>This event has ended.</div>
                <button className={cta} disabled>Event Ended</button>
            </div>
        );
    }

    if (isComingSoon) {
        const joined = waitlistStatus === 'joined'
        return (
            <div className={cardClass}>
                <p className="font-heading text-xl tracking-wide mb-4">TICKETS</p>
                <div className={noticeClass}>
                    <div className="text-3xl mb-2">🕐</div>
                    <div className="text-[15px] font-bold mb-1">Tickets Coming Soon</div>
                    <div className="text-[13px] text-muted">Tickets for this event will be available shortly.<br />Check back soon!</div>
                </div>
                {joined ? (
                    <div className={okClass}>You&apos;re registered! We&apos;ll notify you as soon as tickets go live.</div>
                ) : (
                    <>
                        <button
                            className={cta}
                            disabled={waitlistStatus === 'loading' || waitlistStatus === 'checking'}
                            onClick={handleJoinWaitlist}
                        >
                            {waitlistStatus === 'loading' ? 'Registering...' : 'Register Interest'}
                        </button>
                        <p className="text-xs text-muted text-center mt-2">We&apos;ll let you know as soon as tickets are live.</p>
                        {waitlistStatus === 'error' && (
                            <p className="text-[13px] font-semibold text-accent text-center mt-1">Failed to register. Please try again.</p>
                        )}
                    </>
                )}
            </div>
        );
    }

    if (isAllSoldOut) {
        const joined = waitlistStatus === 'joined'
        return (
            <div className={cardClass}>
                <p className="font-heading text-xl tracking-wide mb-4">TICKETS</p>
                <div className="rounded-xl bg-warm-red/10 text-warm-red text-center px-4 py-4 mb-4 font-semibold text-sm">
                    This event is completely sold out.
                </div>
                {joined ? (
                    <div className={okClass}>You&apos;re on the waitlist! We&apos;ll notify you if tickets become available.</div>
                ) : (
                    <>
                        <button
                            className={cta}
                            disabled={waitlistStatus === 'loading' || waitlistStatus === 'checking'}
                            onClick={handleJoinWaitlist}
                        >
                            {waitlistStatus === 'loading' ? 'Joining...' : 'Join Waitlist'}
                        </button>
                        {waitlistStatus === 'error' && (
                            <p className="text-[13px] font-semibold text-accent text-center mt-2">Failed to join waitlist. Please try again.</p>
                        )}
                    </>
                )}
            </div>
        );
    }

    return (
        <div ref={widgetRef} className={cardClass}>
            <p className="font-heading text-xl tracking-wide mb-4">SELECT TICKETS</p>

            {restoredToast && (
                <div className="text-xs font-semibold text-warm-green bg-warm-green/10 rounded-lg px-3 py-2 mb-3">
                    Your ticket selection has been restored
                </div>
            )}

            <div className="mb-4">
                {ticketTypes.map((ticket, idx) => {
                    const available = ticket.quantity_total - ticket.quantity_sold;
                    const isSoldOut = isTicketSoldOut(ticket);
                    const notOnSaleYet = !isSoldOut && isNotOnSaleYet(ticket);
                    const lastFew = !isSoldOut && !notOnSaleYet && isLastFew(ticket);
                    const quantity = selectedTickets[ticket.id] || 0;
                    const maxQty = ticket.max_per_order || 10;
                    const minQty = ticket.min_per_order && ticket.min_per_order > 1 ? ticket.min_per_order : 1;
                    const isExpanded = expanded[ticket.id] || false;

                    // All-in price of this ticket bought on its own: booking fee plus the per-order fee
                    const ticketFee = ticket.price_pence > 0
                        ? calculateBookingFeePerTicket(ticket.price_pence, feeConfig) + feeConfig.processingFeePence
                        : 0;
                    const isGroup = ticket.is_group === true;
                    const groupSize = ticket.group_size || 1;
                    const isLinked = isLinkedTicket(ticket);
                    const allowance = isLinked ? allowanceFor(ticket) : 0;
                    const isLocked = isLinked && allowance === 0;
                    const qtyCap = isLinked ? Math.min(maxQty, available, allowance) : Math.min(maxQty, available);

                    return (
                        <div key={ticket.id} className={idx < ticketTypes.length - 1 ? 'border-b border-border' : ''}>
                            <div className={`flex items-center justify-between gap-3 py-3 ${isSoldOut ? 'opacity-50' : ''}`}>
                                <div className="min-w-0 flex-1">
                                    <p className={`font-semibold text-sm flex items-center flex-wrap gap-x-2 ${isLocked && !isSoldOut ? 'text-muted' : ''}`}>
                                        {ticket.name}
                                        {isGroup && (
                                            <span className="text-[11px] bg-border text-muted px-2 py-0.5 rounded-full whitespace-nowrap">
                                                Group of {groupSize}
                                            </span>
                                        )}
                                        {lastFew && (
                                            <span className="text-[11px] font-bold bg-warm-amber/15 text-warm-amberText px-2 py-0.5 rounded-full whitespace-nowrap">
                                                Last few
                                            </span>
                                        )}
                                    </p>
                                    {isSoldOut ? (
                                        <p className="text-xs font-semibold text-warm-red">Sold out</p>
                                    ) : notOnSaleYet ? (
                                        <p className="text-xs font-semibold text-warm-amberText">On sale {formatOnSaleAt(ticket.sale_starts_at as string)} (UK time)</p>
                                    ) : isLocked ? (
                                        <p className="text-xs text-muted flex items-center gap-1">
                                            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                                            {unlockingNames(ticket, typesById) ? `Only with ${unlockingNames(ticket, typesById)}` : 'Only with another ticket'}
                                        </p>
                                    ) : isLinked ? (
                                        <p className="text-xs font-semibold text-warm-green">
                                            Up to {allowance}{ticket.price_pence === 0 ? ' free' : ''} with the tickets you&apos;ve picked
                                        </p>
                                    ) : ticket.description ? (
                                        <button
                                            type="button"
                                            onClick={() => setExpanded(prev => ({ ...prev, [ticket.id]: !isExpanded }))}
                                            className="text-xs text-muted hover:text-accent flex items-center gap-1"
                                        >
                                            {isExpanded ? '▴ Hide' : '▾ Details'}
                                        </button>
                                    ) : null}
                                    {(isLinked && !isSoldOut && ticket.description) ? (
                                        <button
                                            type="button"
                                            onClick={() => setExpanded(prev => ({ ...prev, [ticket.id]: !isExpanded }))}
                                            className="text-xs text-muted hover:text-accent flex items-center gap-1"
                                        >
                                            {isExpanded ? '▴ Hide' : '▾ Details'}
                                        </button>
                                    ) : null}
                                </div>
                                <div className="flex items-center gap-3 shrink-0">
                                    <div className="text-right whitespace-nowrap">
                                        <p className={`font-heading text-lg leading-none ${isSoldOut ? 'line-through' : isLocked ? 'text-muted' : ticket.price_pence === 0 ? 'text-warm-green' : ''}`}>
                                            {ticket.price_pence === 0 ? 'Free' : formatPence(ticket.price_pence + ticketFee)}
                                        </p>
                                        {ticketFee > 0 && !isSoldOut && (
                                            <p className="text-[11px] text-muted mt-0.5">incl. {formatPence(ticketFee)} fee</p>
                                        )}
                                    </div>
                                    {!isSoldOut && !notOnSaleYet && (
                                        <select
                                            value={isLinked ? effectiveQty(ticket) : quantity}
                                            onChange={e => handleQuantityChange(ticket.id, parseInt(e.target.value))}
                                            aria-label={`Quantity for ${ticket.name}`}
                                            disabled={isLocked}
                                            className={`bg-card border border-border rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-warm-red/25 ${isLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                        >
                                            <option value={0}>0</option>
                                            {Array.from(
                                                { length: Math.max(qtyCap - minQty + 1, 0) },
                                                (_, i) => minQty + i
                                            ).map(n => (
                                                <option key={n} value={n}>{n}</option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                            </div>
                            {isGroup && !isSoldOut && !notOnSaleYet && (
                                <div className="pb-2">
                                    <p className="text-xs text-muted">1 ticket = {groupSize} people · {groupSize} QR codes will be generated</p>
                                    {quantity > 0 && (
                                        <p className="text-xs font-semibold text-warm-green mt-1">= {quantity * groupSize} people total</p>
                                    )}
                                </div>
                            )}
                            {isExpanded && ticket.description && (
                                <p className="text-[13px] text-muted pb-3">{ticket.description}</p>
                            )}
                        </div>
                    );
                })}
            </div>

            {subtotal > 0 && (
                <div className="rounded-xl bg-background border border-border px-4 py-3 mb-4">
                    <div className="flex justify-between items-baseline font-semibold">
                        <span>Total</span>
                        <span className="font-heading text-xl">{formatPence(subtotal + bookingFeeTotal + processingFee)}</span>
                    </div>
                    {bookingFeeTotal + processingFee > 0 && (
                        <p className="text-xs text-muted text-right mt-0.5">incl. {formatPence(bookingFeeTotal + processingFee)} fee</p>
                    )}
                    {ticketTypes.filter(t => isLinkedTicket(t) && t.price_pence === 0 && effectiveQty(t) > 0).map(t => (
                        <p key={t.id} className="text-xs font-semibold text-warm-green text-right mt-0.5">+ {effectiveQty(t)} {t.name}, free</p>
                    ))}
                </div>
            )}

            {showAuthChoice ? (
                <div className="flex flex-col gap-2">
                    <p className="text-[13px] text-muted text-center">
                        {guestEnabled ? 'How would you like to continue?' : 'Log in or create an account to buy tickets.'}
                    </p>
                    {guestEnabled && (
                        <button className={cta} disabled={checkoutLoading} onClick={continueAsGuest}>
                            {checkoutLoading ? 'Starting...' : 'Continue as Guest'}
                        </button>
                    )}
                    <button className={guestEnabled ? ghostCta : cta} disabled={checkoutLoading} onClick={logInInstead}>
                        Log In to My Account
                    </button>
                    {!guestEnabled && (
                        <button className={ghostCta} disabled={checkoutLoading} onClick={createAccountInstead}>
                            Create an Account
                        </button>
                    )}
                </div>
            ) : (
                <button className={cta} disabled={!hasSelectedTickets || checkoutLoading} onClick={handleCheckout}>
                    {checkoutLoading && (
                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                    )}
                    {checkoutLoading ? 'Loading...' : isFreeSelection ? 'Reserve My Spot' : 'Proceed to Checkout'}
                </button>
            )}
            {isFreeSelection && (
                <p className="text-xs font-semibold text-warm-green text-center mt-2">No payment required</p>
            )}
            {reservationError && (
                <p className="text-[13px] font-semibold text-accent text-center mt-2">{reservationError}</p>
            )}
        </div>
    );
}
