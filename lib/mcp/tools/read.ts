import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createServiceClient } from '@/lib/supabase/service'
import { requireOwnEvent, type McpOrganiserContext } from '../context'
import { ok, pounds, siteUrl, ukTime } from '../util'
import type { Runner } from '../server'

// Read-only tools. Every query is filtered by ctx.organiserId (taken from the signed-in person).
// Rules carried over from the organiser dashboard:
// - the platform fee and the buyer's gross total are never shown (ticket revenue only)
// - buyers appear by name and count only: no email, phone or address
// - revenue = ticket_subtotal_pence - discount_pence on confirmed bookings

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const MAX_ROWS = 20_000

async function organiserEventIds(ctx: McpOrganiserContext): Promise<{ id: string; title: string }[]> {
    const service = createServiceClient()
    const { data, error } = await service
        .from('events').select('id, title').eq('organiser_id', ctx.organiserId).neq('status', 'deleted')
    if (error) throw error
    return data || []
}

type BookingRow = { id: string; event_id: string; ticket_subtotal_pence: number | null; discount_pence: number | null; created_at: string; status: string }

async function confirmedBookings(eventIds: string[], sinceIso: string | null): Promise<BookingRow[]> {
    if (eventIds.length === 0) return []
    const service = createServiceClient()
    const out: BookingRow[] = []
    for (let from = 0; from < MAX_ROWS; from += 1000) {
        let q = service.from('bookings')
            .select('id, event_id, ticket_subtotal_pence, discount_pence, created_at, status')
            .in('event_id', eventIds).eq('status', 'confirmed')
            .order('created_at', { ascending: true }).range(from, from + 999)
        if (sinceIso) q = q.gte('created_at', sinceIso)
        const { data, error } = await q
        if (error) throw error
        out.push(...(data || []))
        if (!data || data.length < 1000) break
    }
    return out
}

async function countItems(bookingIds: string[]): Promise<number> {
    if (bookingIds.length === 0) return 0
    const service = createServiceClient()
    let total = 0
    for (let i = 0; i < bookingIds.length; i += 300) {
        const { count, error } = await service.from('booking_items')
            .select('id', { count: 'exact', head: true }).in('booking_id', bookingIds.slice(i, i + 300))
        if (error) throw error
        total += count || 0
    }
    return total
}

const net = (b: { ticket_subtotal_pence: number | null; discount_pence: number | null }) =>
    (b.ticket_subtotal_pence || 0) - (b.discount_pence || 0)

export function registerReadTools(server: McpServer, run: Runner) {
    server.registerTool('get_my_account', {
        title: 'My Hexlura account',
        description: 'Shows which Hexlura organiser account you are connected to, your role, and whether you can make changes.',
        inputSchema: {},
        annotations: READ,
    }, async (_args, extra) => run(extra, 'get_my_account', async (ctx) => {
        const events = await organiserEventIds(ctx)
        return ok({
            organiser: ctx.orgName,
            your_role: ctx.role,
            can_make_changes: ctx.canWrite,
            note: ctx.canWrite ? undefined : 'Team members can read; only the account owner can change events, tickets and promo codes (same as on hexlura.com).',
            events_count: events.length,
            dashboard: siteUrl('/organiser'),
        })
    }))

    server.registerTool('list_events', {
        title: 'List my events',
        description: 'Lists your events, newest first, with status, date, venue and tickets sold. Use the id from here in other tools.',
        inputSchema: {
            status: z.enum(['all', 'draft', 'published', 'ended', 'cancelled']).optional().describe('Filter by status. Default all.'),
            upcoming_only: z.boolean().optional().describe('Only events that have not started yet.'),
            limit: z.number().int().min(1).max(50).optional().describe('Default 20.'),
        },
        annotations: READ,
    }, async (args, extra) => run(extra, 'list_events', async (ctx) => {
        const service = createServiceClient()
        let q = service.from('events')
            .select('id, title, slug, status, start_at, venue_name, venue_city, is_unlisted, ticket_availability, ticket_types(quantity_total, quantity_sold)')
            .eq('organiser_id', ctx.organiserId).neq('status', 'deleted')
            .order('start_at', { ascending: false }).limit(args.limit ?? 20)
        if (args.status && args.status !== 'all') q = q.eq('status', args.status)
        if (args.upcoming_only) q = q.gt('start_at', new Date().toISOString())
        const { data, error } = await q
        if (error) throw error
        return ok((data || []).map(e => {
            const tts = (e.ticket_types || []) as { quantity_total: number | null; quantity_sold: number | null }[]
            return {
                id: e.id, title: e.title, status: e.status, starts: ukTime(e.start_at),
                venue: [e.venue_name, e.venue_city].filter(Boolean).join(', ') || null,
                unlisted: !!e.is_unlisted, ticket_sales: e.ticket_availability === 'coming_soon' ? 'coming soon' : 'on sale',
                tickets_sold: tts.reduce((s, t) => s + (t.quantity_sold || 0), 0),
                tickets_total: tts.reduce((s, t) => s + (t.quantity_total || 0), 0),
                page: e.status === 'published' && e.slug ? siteUrl(`/events/${e.slug}`) : null,
            }
        }))
    }))

    server.registerTool('get_event', {
        title: 'Event details',
        description: 'Full details of one of your events, including its ticket types (ids, prices, sold and left).',
        inputSchema: { event_id: z.string().describe('Event id from list_events') },
        annotations: READ,
    }, async (args, extra) => run(extra, 'get_event', async (ctx) => {
        const e = await requireOwnEvent<Record<string, unknown>>(ctx, args.event_id,
            'id, title, slug, status, description, category, tags, venue_name, venue_address, venue_city, venue_postcode, venue_area, hide_address, start_at, end_at, min_age, max_tickets_per_order, refund_policy, ticket_availability, is_unlisted, banner_url, transfers_enabled')
        const service = createServiceClient()
        const { data: tts, error } = await service.from('ticket_types')
            .select('id, name, description, price_pence, quantity_total, quantity_sold, is_visible, sale_starts_at, sale_ends_at, max_per_order, min_per_order, is_group, group_size, sort_order')
            .eq('event_id', args.event_id).order('sort_order', { ascending: true })
        if (error) throw error
        return ok({
            id: e.id, title: e.title, status: e.status, category: e.category, tags: e.tags,
            starts: ukTime(e.start_at as string), ends: ukTime(e.end_at as string),
            venue: { name: e.venue_name, address: e.hide_address ? '(hidden until booking)' : e.venue_address, city: e.venue_city, postcode: e.hide_address ? null : e.venue_postcode, area: e.venue_area },
            min_age: e.min_age, max_tickets_per_order: e.max_tickets_per_order, refund_policy: e.refund_policy,
            ticket_sales: e.ticket_availability === 'coming_soon' ? 'coming soon' : 'on sale',
            unlisted: !!e.is_unlisted, has_poster: !!e.banner_url, ticket_transfers: e.transfers_enabled !== false,
            description: typeof e.description === 'string' ? (e.description as string).slice(0, 4000) : null,
            ticket_types: (tts || []).map(t => ({
                id: t.id, name: t.name, price: pounds(t.price_pence), price_pence: t.price_pence,
                sold: t.quantity_sold || 0, total: t.quantity_total, left: Math.max(0, (t.quantity_total || 0) - (t.quantity_sold || 0)),
                visible: t.is_visible !== false, group: t.is_group ? `group of ${t.group_size}` : null,
                sale_starts: ukTime(t.sale_starts_at), sale_ends: ukTime(t.sale_ends_at), max_per_order: t.max_per_order,
                description: t.description,
            })),
            page: e.status === 'published' && e.slug ? siteUrl(`/events/${e.slug}`) : null,
            edit_on_site: siteUrl(`/organiser/events/${e.id}/edit`),
        })
    }))

    server.registerTool('get_sales_summary', {
        title: 'Sales summary',
        description: 'Ticket revenue, bookings and admissions for one event or all your events, optionally for the last N days. Revenue is your ticket money after promo discounts (Hexlura fees are not included).',
        inputSchema: {
            event_id: z.string().optional().describe('Leave out for all events'),
            days: z.number().int().min(1).max(730).optional().describe('Only bookings from the last N days'),
        },
        annotations: READ,
    }, async (args, extra) => run(extra, 'get_sales_summary', async (ctx) => {
        let events: { id: string; title: string }[]
        if (args.event_id) {
            const e = await requireOwnEvent<{ id: string; title: string }>(ctx, args.event_id, 'id, title')
            events = [{ id: e.id, title: e.title }]
        } else {
            events = await organiserEventIds(ctx)
        }
        const since = args.days ? new Date(Date.now() - args.days * 86_400_000).toISOString() : null
        const bookings = await confirmedBookings(events.map(e => e.id), since)
        const admissions = await countItems(bookings.map(b => b.id))
        const perEvent = new Map<string, { bookings: number; revenue_pence: number }>()
        for (const b of bookings) {
            const cur = perEvent.get(b.event_id) || { bookings: 0, revenue_pence: 0 }
            cur.bookings += 1
            cur.revenue_pence += net(b)
            perEvent.set(b.event_id, cur)
        }
        const total = bookings.reduce((s, b) => s + net(b), 0)
        return ok({
            period: args.days ? `last ${args.days} days` : 'all time',
            ticket_revenue: pounds(total),
            bookings: bookings.length,
            admissions,
            note: 'Ticket revenue after promo discounts. Hexlura booking fees are not part of your revenue and are not shown.',
            by_event: args.event_id ? undefined : events
                .map(e => ({ event_id: e.id, title: e.title, ...(perEvent.get(e.id) || { bookings: 0, revenue_pence: 0 }) }))
                .filter(e => e.bookings > 0)
                .sort((a, b) => b.revenue_pence - a.revenue_pence)
                .slice(0, 30)
                .map(e => ({ event_id: e.event_id, title: e.title, bookings: e.bookings, ticket_revenue: pounds(e.revenue_pence) })),
        })
    }))

    server.registerTool('list_bookings', {
        title: 'List bookings',
        description: 'Recent bookings for one of your events: reference, buyer name, tickets and ticket revenue. Buyer emails and phone numbers are not shared.',
        inputSchema: {
            event_id: z.string(),
            status: z.enum(['confirmed', 'cancelled', 'refunded', 'all']).optional().describe('Default confirmed'),
            limit: z.number().int().min(1).max(50).optional().describe('Default 20'),
        },
        annotations: READ,
    }, async (args, extra) => run(extra, 'list_bookings', async (ctx) => {
        await requireOwnEvent(ctx, args.event_id, 'id')
        const service = createServiceClient()
        let q = service.from('bookings')
            .select('id, booking_ref, status, created_at, ticket_subtotal_pence, discount_pence, user_id, is_complimentary, booking_items(attendee_name)')
            .eq('event_id', args.event_id).order('created_at', { ascending: false }).limit(args.limit ?? 20)
        const status = args.status ?? 'confirmed'
        if (status !== 'all') q = q.eq('status', status)
        else q = q.in('status', ['confirmed', 'cancelled', 'refunded'])
        const { data, error } = await q
        if (error) throw error
        const rows = data || []
        const userIds = Array.from(new Set(rows.map(r => r.user_id).filter(Boolean))) as string[]
        const names = new Map<string, string>()
        if (userIds.length) {
            const { data: profs, error: pErr } = await service.from('profiles').select('id, full_name').in('id', userIds)
            if (pErr) throw pErr
            for (const p of profs || []) if (p.full_name) names.set(p.id, p.full_name)
        }
        return ok(rows.map(r => {
            const items = (r.booking_items || []) as { attendee_name: string | null }[]
            return {
                ref: r.booking_ref, status: r.status, booked: ukTime(r.created_at),
                buyer: (r.user_id && names.get(r.user_id)) || items.find(i => i.attendee_name)?.attendee_name || 'Guest',
                admissions: items.length, ticket_revenue: pounds(net(r)), complimentary: !!r.is_complimentary,
            }
        }))
    }))

    server.registerTool('get_attendance', {
        title: 'Check-in numbers',
        description: 'How many admissions an event has and how many have been checked in at the door.',
        inputSchema: { event_id: z.string() },
        annotations: READ,
    }, async (args, extra) => run(extra, 'get_attendance', async (ctx) => {
        const e = await requireOwnEvent<{ title: string; start_at: string }>(ctx, args.event_id, 'title, start_at')
        const service = createServiceClient()
        const { data: bks, error } = await service.from('bookings').select('id').eq('event_id', args.event_id).eq('status', 'confirmed').limit(MAX_ROWS)
        if (error) throw error
        const bookingIds = (bks || []).map(b => b.id)
        const itemIds: string[] = []
        for (let i = 0; i < bookingIds.length; i += 300) {
            const { data: items, error: iErr } = await service.from('booking_items').select('id').in('booking_id', bookingIds.slice(i, i + 300))
            if (iErr) throw iErr
            itemIds.push(...(items || []).map(x => x.id))
        }
        let checkedIn = 0
        for (let i = 0; i < itemIds.length; i += 300) {
            const { count, error: cErr } = await service.from('checkins').select('id', { count: 'exact', head: true }).in('booking_item_id', itemIds.slice(i, i + 300))
            if (cErr) throw cErr
            checkedIn += count || 0
        }
        return ok({ event: e.title, starts: ukTime(e.start_at), admissions: itemIds.length, checked_in: checkedIn, not_yet: Math.max(0, itemIds.length - checkedIn) })
    }))

    server.registerTool('list_promo_codes', {
        title: 'List promo codes',
        description: 'Promo codes on one of your events, with discount, uses and dates.',
        inputSchema: { event_id: z.string() },
        annotations: READ,
    }, async (args, extra) => run(extra, 'list_promo_codes', async (ctx) => {
        await requireOwnEvent(ctx, args.event_id, 'id')
        const service = createServiceClient()
        const { data, error } = await service.from('promo_codes')
            .select('id, code, discount_type, discount_value, max_uses, uses_count, valid_from, valid_to, min_order_pence, max_discount_pence, ticket_type:ticket_types!ticket_type_id(name)')
            .eq('event_id', args.event_id).eq('is_complimentary', false).order('created_at', { ascending: false })
        if (error) throw error
        return ok((data || []).map(p => ({
            id: p.id, code: p.code,
            discount: p.discount_type === 'percent' ? `${p.discount_value}% off` : `${pounds(p.discount_value)} off`,
            uses: `${p.uses_count || 0}${p.max_uses ? ` of ${p.max_uses}` : ''}`,
            valid_from: ukTime(p.valid_from), valid_to: ukTime(p.valid_to),
            only_for_ticket: (p.ticket_type as unknown as { name: string } | null)?.name || null,
        })))
    }))

    server.registerTool('list_refund_requests', {
        title: 'Refund requests',
        description: 'Refund requests from buyers on your events. Deciding refunds stays on hexlura.com.',
        inputSchema: { status: z.enum(['open', 'all']).optional().describe('Default open (waiting for a decision)') },
        annotations: READ,
    }, async (args, extra) => run(extra, 'list_refund_requests', async (ctx) => {
        const events = await organiserEventIds(ctx)
        if (events.length === 0) return ok([])
        const titles = new Map(events.map(e => [e.id, e.title]))
        const service = createServiceClient()
        const { data, error } = await service.from('refund_requests')
            .select('id, reason, status, created_at, refund_amount_pence, booking:bookings!inner(booking_ref, event_id)')
            .in('booking.event_id', events.map(e => e.id))
            .order('created_at', { ascending: false }).limit(50)
        if (error) throw error
        const open = (s: string) => s === 'pending' || s === 'open'
        return ok({
            rows: (data || []).filter(r => args.status === 'all' || open(r.status)).map(r => {
                const b = r.booking as unknown as { booking_ref: string; event_id: string }
                return { ref: b.booking_ref, event: titles.get(b.event_id) || null, reason: r.reason, status: r.status, asked: ukTime(r.created_at), refund_amount: r.refund_amount_pence != null ? pounds(r.refund_amount_pence) : null }
            }),
            decide_on_site: siteUrl('/organiser/refunds'),
        })
    }))

    server.registerTool('get_payouts_summary', {
        title: 'Payouts',
        description: 'Your payouts from Hexlura: amounts, status and dates. Bank and Stripe settings stay on hexlura.com.',
        inputSchema: {},
        annotations: READ,
    }, async (_args, extra) => run(extra, 'get_payouts_summary', async (ctx) => {
        const service = createServiceClient()
        const { data, error } = await service.from('payouts')
            .select('net_pence, status, requested_at, paid_at, reference, created_at, event:events(title)')
            .eq('organiser_id', ctx.organiserId).order('created_at', { ascending: false }).limit(50)
        if (error) throw error
        const rows = data || []
        const sum = (st: string) => rows.filter(r => r.status === st).reduce((s, r) => s + (r.net_pence || 0), 0)
        return ok({
            paid_total: pounds(sum('paid')), pending_total: pounds(sum('pending')),
            payouts: rows.slice(0, 20).map(r => ({
                event: (r.event as unknown as { title: string } | null)?.title || null, amount: pounds(r.net_pence),
                status: r.status, paid: ukTime(r.paid_at), reference: r.reference,
            })),
            manage_on_site: siteUrl('/organiser/payouts'),
        })
    }))

    server.registerTool('get_ai_activity', {
        title: 'Changes made by AI apps',
        description: 'The log of changes made to your account through AI apps (this connector): what changed, before and after, which app and when.',
        inputSchema: { limit: z.number().int().min(1).max(50).optional() },
        annotations: READ,
    }, async (args, extra) => run(extra, 'get_ai_activity', async (ctx) => {
        const service = createServiceClient()
        const { data, error } = await service.from('audit_logs')
            .select('action, created_at, metadata')
            .like('action', 'mcp.%').eq('metadata->>organiser_id', ctx.organiserId)
            .order('created_at', { ascending: false }).limit(args.limit ?? 20)
        if (error) throw error
        return ok((data || []).map(r => {
            const m = (r.metadata || {}) as Record<string, unknown>
            return { when: ukTime(r.created_at), change: String(r.action).slice(4), app: m.client_name, before: m.before, after: m.after }
        }))
    }))

    server.registerTool('get_site_link', {
        title: 'Link to a Hexlura page',
        description: 'Gives the hexlura.com link for things done on the website, not through AI: Stripe and bank details, payouts, refunds, uploading a poster, editing an event, the event page, attendees, connected AI apps.',
        inputSchema: {
            page: z.enum(['dashboard', 'payouts', 'stripe_and_bank', 'refunds', 'edit_event', 'event_page', 'attendees', 'ai_apps']),
            event_id: z.string().optional().describe('Needed for edit_event, event_page and attendees'),
        },
        annotations: READ,
    }, async (args, extra) => run(extra, 'get_site_link', async (ctx) => {
        const needsEvent = args.page === 'edit_event' || args.page === 'event_page' || args.page === 'attendees'
        if (needsEvent) {
            if (!args.event_id) return ok({ error: 'event_id is needed for this page' })
            const e = await requireOwnEvent<{ id: string; slug: string | null; status: string }>(ctx, args.event_id, 'id, slug, status')
            if (args.page === 'edit_event') return ok({ url: siteUrl(`/organiser/events/${e.id}/edit`), note: 'Upload or change the poster here too.' })
            if (args.page === 'attendees') return ok({ url: siteUrl(`/organiser/events/${e.id}/attendees`) })
            return ok({ url: e.status === 'published' && e.slug ? siteUrl(`/events/${e.slug}`) : null, note: e.status === 'published' ? undefined : 'The event is not published yet.' })
        }
        const paths: Record<string, string> = {
            dashboard: '/organiser', payouts: '/organiser/payouts', stripe_and_bank: '/organiser/settings',
            refunds: '/organiser/refunds', ai_apps: '/organiser/settings/ai-apps',
        }
        return ok({ url: siteUrl(paths[args.page]) })
    }))
}
