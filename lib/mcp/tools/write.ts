import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { createServiceClient } from '@/lib/supabase/service'
import { CATEGORIES } from '@/lib/config/categories'
import { McpAccessError, requireOwnEvent, UUID_RE, type McpOrganiserContext } from '../context'
import type { McpAuthExtra } from '../auth'
import { checkConfirmCode, issueConfirmCode } from '../confirm'
import { logMcpChange } from '../log'
import { cleanText, fail, ok, parseEventTime, pounds, siteUrl, toSlug, ukTime } from '../util'
import { fetchPosterImage } from '../poster'
import { notifyEventPublished } from '../publish-notify'
import type { Runner } from '../server'

// Write tools. Rules:
// - owner only (the site's RLS lets only the owner change events, tickets and promo codes)
// - every write is two-step: without confirm_code it only previews; with the code from that preview
//   (after the person said yes) it applies. See lib/mcp/confirm.ts.
// - the service role bypasses the database's client guards (migrations 081/085), so the same rules
//   are enforced here: explicit field allowlists, status only draft -> published, nothing on events
//   Hexlura cancelled, archived or deleted.
// - cancel event, refunds, Stripe, bank and payout settings are NOT here; they stay on hexlura.com.

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const
const CHANGE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const
const LOCKED = new Set(['archived', 'cancelled', 'deleted'])
const MAX_PRICE_PENCE = 1_000_000
const MAX_FIXED_DISCOUNT_PENCE = 1_000_000

const confirmField = z.string().max(600).optional()
    .describe('Leave out the first time: you get a preview and a confirm code. Show the preview to the person; only if they say yes, call again with the same inputs and this code.')

type Applied = { entityType: 'event' | 'ticket_type' | 'promo_code'; entityId: string; eventId: string | null; before: unknown; after: unknown; result: Record<string, unknown> }

async function twoStep(p: {
    ctx: McpOrganiserContext; auth: McpAuthExtra; tool: string
    args: Record<string, unknown>; confirmCode?: string
    snapshot: unknown; preview: Record<string, unknown>
    apply: () => Promise<Applied>
}): Promise<CallToolResult> {
    const bind = { userId: p.ctx.userId, organiserId: p.ctx.organiserId, tool: p.tool, args: p.args, snapshot: p.snapshot }
    if (!p.confirmCode) {
        const { code, expiresAt } = issueConfirmCode(bind)
        return ok({
            status: 'preview_only_nothing_changed',
            preview: p.preview,
            confirm_code: code,
            code_expires: ukTime(expiresAt),
            next_step: `Show this preview to the person and ask them to confirm. Only if they say yes, call ${p.tool} again with exactly the same inputs plus confirm_code.`,
        })
    }
    const check = await checkConfirmCode(p.confirmCode, bind)
    if (!check.ok) return fail(check.reason)
    const applied = await p.apply()
    await logMcpChange({ ctx: p.ctx, auth: p.auth, tool: p.tool, entityType: applied.entityType, entityId: applied.entityId, eventId: applied.eventId, before: applied.before, after: applied.after, nonce: check.nonce })
    return ok({ status: 'done', ...applied.result })
}

function requireWrite(ctx: McpOrganiserContext) {
    if (!ctx.canWrite) throw new McpAccessError('Only the organiser account owner can make changes. Team members can read.')
}

function textToHtml(text: string): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    return text.split(/\n{2,}/).map(par => `<p>${esc(par).replace(/\n/g, '<br>')}</p>`).join('')
}

function refreshEventPages(slug: string | null | undefined) {
    try {
        revalidatePath('/')
        revalidatePath('/events')
        if (slug) revalidatePath(`/events/${slug}`)
    } catch (e) {
        console.error('[mcp] revalidate failed:', e)
    }
}

function time(label: string, v: string | undefined): string | undefined {
    if (v === undefined) return undefined
    const iso = parseEventTime(v)
    if (!iso) throw new McpAccessError(`${label} must be a date and time like 2027-03-06T19:30 (UK time).`)
    return iso
}

async function ownTicketType(ctx: McpOrganiserContext, ticketTypeId: string) {
    if (!UUID_RE.test(ticketTypeId)) throw new McpAccessError('That ticket type id is not valid.')
    const service = createServiceClient()
    const { data, error } = await service.from('ticket_types')
        .select('id, event_id, name, description, price_pence, quantity_total, quantity_sold, is_visible, sale_starts_at, sale_ends_at, max_per_order, event:events!inner(organiser_id, status, slug, title)')
        .eq('id', ticketTypeId).maybeSingle()
    if (error) throw error
    const ev = data?.event as unknown as { organiser_id: string; status: string; slug: string | null; title: string } | undefined
    if (!data || !ev || ev.organiser_id !== ctx.organiserId) throw new McpAccessError('Ticket type not found in your account.')
    if (LOCKED.has(ev.status)) throw new McpAccessError(`This event was ${ev.status} by Hexlura and cannot be changed.`)
    return { tt: data, ev }
}

async function ownPromo(ctx: McpOrganiserContext, promoId: string) {
    if (!UUID_RE.test(promoId)) throw new McpAccessError('That promo code id is not valid.')
    const service = createServiceClient()
    const { data, error } = await service.from('promo_codes')
        .select('id, event_id, organiser_id, code, discount_type, discount_value, max_uses, uses_count, valid_from, valid_to, is_complimentary')
        .eq('id', promoId).maybeSingle()
    if (error) throw error
    if (!data || data.organiser_id !== ctx.organiserId || data.is_complimentary) throw new McpAccessError('Promo code not found in your account.')
    return data
}

export function registerWriteTools(server: McpServer, run: Runner) {
    // ── create_event_draft ────────────────────────────────────────────────────────────────────
    server.registerTool('create_event_draft', {
        title: 'Create an event (draft)',
        description: 'Creates a new event as a DRAFT (not visible to buyers). Times are UK time like 2027-03-06T19:30. Add tickets with add_ticket_type, then publish_event. Two-step: preview first, then confirm.',
        inputSchema: {
            title: z.string().min(3).max(120),
            category: z.enum(CATEGORIES),
            starts: z.string().describe('UK time, e.g. 2027-03-06T19:30'),
            ends: z.string().describe('UK time, after starts'),
            venue_name: z.string().min(2).max(120),
            venue_city: z.string().min(2).max(80),
            venue_postcode: z.string().min(3).max(10),
            venue_address: z.string().max(200).optional(),
            description: z.string().max(8000).optional().describe('Plain text; blank lines make paragraphs'),
            min_age: z.number().int().min(0).max(25).optional(),
            confirm_code: confirmField,
        },
        annotations: WRITE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'create_event_draft', async (ctx, auth) => {
        requireWrite(ctx)
        const startAt = time('starts', args.starts)!
        const endAt = time('ends', args.ends)!
        if (endAt <= startAt) return fail('The end time must be after the start time.')
        const row = {
            title: cleanText(args.title, 120),
            category: args.category,
            start_at: startAt, end_at: endAt,
            venue_name: cleanText(args.venue_name, 120),
            venue_city: cleanText(args.venue_city, 80),
            venue_postcode: cleanText(args.venue_postcode, 10).toUpperCase(),
            venue_address: args.venue_address ? [cleanText(args.venue_address, 200), cleanText(args.venue_city, 80)].filter(Boolean).join(', ') : cleanText(args.venue_city, 80),
            description: args.description ? textToHtml(cleanText(args.description, 8000)) : '',
            min_age: args.min_age ?? null,
        }
        return twoStep({
            ctx, auth, tool: 'create_event_draft', args, confirmCode: confirm_code, snapshot: null,
            preview: { action: 'Create a new DRAFT event (buyers cannot see it until you publish)', title: row.title, category: row.category, starts: ukTime(startAt), ends: ukTime(endAt), venue: `${row.venue_name}, ${row.venue_city} ${row.venue_postcode}`, min_age: row.min_age },
            apply: async () => {
                const service = createServiceClient()
                const base = toSlug(row.title) || `event-${Date.now()}`
                for (const slug of [base, `${base}-${Math.random().toString(36).slice(2, 6)}`, `${base}-${Math.random().toString(36).slice(2, 8)}`]) {
                    const { data, error } = await service.from('events').insert({
                        ...row, slug, organiser_id: ctx.organiserId, status: 'draft', tags: [],
                        ticket_availability: 'on_sale', is_featured: false, is_unlisted: false,
                    }).select('id, slug').single()
                    if (error?.code === '23505') continue
                    if (error) throw error
                    return {
                        entityType: 'event', entityId: data.id, eventId: data.id, before: null,
                        after: { ...row, status: 'draft' },
                        result: { event_id: data.id, message: 'Draft event created. Add tickets next, then publish.', edit_on_site: siteUrl(`/organiser/events/${data.id}/edit`) },
                    }
                }
                throw new McpAccessError('Could not find a free link name for this title. Try a slightly different title.')
            },
        })
    }))

    // ── update_event ──────────────────────────────────────────────────────────────────────────
    server.registerTool('update_event', {
        title: 'Change event details',
        description: 'Changes details of one of your events (title, description, times, venue, age, ticket sales on/coming soon). Only the fields you send change. Two-step: preview first, then confirm.',
        inputSchema: {
            event_id: z.string(),
            title: z.string().min(3).max(120).optional(),
            category: z.enum(CATEGORIES).optional(),
            starts: z.string().optional().describe('UK time, e.g. 2027-03-06T19:30'),
            ends: z.string().optional(),
            venue_name: z.string().min(2).max(120).optional(),
            venue_address: z.string().max(200).optional(),
            venue_city: z.string().min(2).max(80).optional(),
            venue_postcode: z.string().min(3).max(10).optional(),
            description: z.string().max(8000).optional().describe('Plain text; replaces the whole description'),
            min_age: z.number().int().min(0).max(25).optional(),
            max_tickets_per_order: z.number().int().min(1).max(50).optional(),
            ticket_sales: z.enum(['on_sale', 'coming_soon']).optional(),
            confirm_code: confirmField,
        },
        annotations: CHANGE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'update_event', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<Record<string, unknown>>(ctx, args.event_id,
            'id, slug, status, title, category, start_at, end_at, venue_name, venue_address, venue_city, venue_postcode, description, min_age, max_tickets_per_order, ticket_availability, hide_address')
        if (LOCKED.has(ev.status as string)) return fail(`This event was ${ev.status} by Hexlura and cannot be changed.`)
        const changes: Record<string, unknown> = {}
        if (args.title !== undefined) changes.title = cleanText(args.title, 120)
        if (args.category !== undefined) changes.category = args.category
        if (args.starts !== undefined) changes.start_at = time('starts', args.starts)
        if (args.ends !== undefined) changes.end_at = time('ends', args.ends)
        if (args.venue_name !== undefined) changes.venue_name = cleanText(args.venue_name, 120)
        if (args.venue_address !== undefined) changes.venue_address = cleanText(args.venue_address, 200)
        if (args.venue_city !== undefined) changes.venue_city = cleanText(args.venue_city, 80)
        if (args.venue_postcode !== undefined) changes.venue_postcode = cleanText(args.venue_postcode, 10).toUpperCase()
        if (args.description !== undefined) changes.description = textToHtml(cleanText(args.description, 8000))
        if (args.min_age !== undefined) changes.min_age = args.min_age
        if (args.max_tickets_per_order !== undefined) changes.max_tickets_per_order = args.max_tickets_per_order
        if (args.ticket_sales !== undefined) changes.ticket_availability = args.ticket_sales
        const keys = Object.keys(changes)
        if (keys.length === 0) return fail('Nothing to change: send at least one field.')
        const start = (changes.start_at ?? ev.start_at) as string | null
        const end = (changes.end_at ?? ev.end_at) as string | null
        if (start && end && end <= start) return fail('The end time must be after the start time.')
        // A hidden address lives in event_private_venues, and the events row holds NULL. The
        // move_hidden_venue trigger (migration 101) stores address and postcode together, so a write
        // carrying only one of them would erase the other: send the stored value along with it.
        const write = { ...changes }
        if (ev.hide_address && (changes.venue_address !== undefined || changes.venue_postcode !== undefined)) {
            const { data: pv, error: pvErr } = await createServiceClient().from('event_private_venues')
                .select('venue_address, venue_postcode').eq('event_id', args.event_id).maybeSingle()
            if (pvErr) throw pvErr
            ev.venue_address = pv?.venue_address ?? null
            ev.venue_postcode = pv?.venue_postcode ?? null
            write.venue_address = changes.venue_address ?? ev.venue_address
            write.venue_postcode = changes.venue_postcode ?? ev.venue_postcode
        }
        const before = Object.fromEntries(keys.map(k => [k, ev[k] ?? null]))
        const show = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) =>
            [k, (k === 'start_at' || k === 'end_at') ? ukTime(v as string) : k === 'description' ? `${String(v ?? '').replace(/<[^>]+>/g, ' ').slice(0, 300)}…` : v]))
        return twoStep({
            ctx, auth, tool: 'update_event', args, confirmCode: confirm_code, snapshot: before,
            preview: { event: ev.title, status: ev.status, before: show(before), after: show(changes), note: ev.status === 'published' ? 'This event is live: buyers will see the change straight away.' : undefined },
            apply: async () => {
                const service = createServiceClient()
                const { data, error } = await service.from('events').update(write)
                    .eq('id', args.event_id).eq('organiser_id', ctx.organiserId).not('status', 'in', '("archived","cancelled","deleted")')
                    .select('id')
                if (error) throw error
                if (!data || data.length === 0) throw new McpAccessError('The event could not be changed (it may have been cancelled or removed).')
                refreshEventPages(ev.slug as string)
                return { entityType: 'event', entityId: args.event_id, eventId: args.event_id, before, after: changes, result: { message: 'Event updated.', changed: keys } }
            },
        })
    }))

    // ── set_event_poster ──────────────────────────────────────────────────────────────────────
    server.registerTool('set_event_poster', {
        title: 'Set event poster from an image link',
        description: 'Sets the main poster of an event from a public https image link (JPEG, PNG or WebP, up to 5 MB). To upload a file instead, use the edit page link from get_site_link. Two-step: preview first, then confirm.',
        inputSchema: { event_id: z.string(), image_url: z.string().url().max(2000), confirm_code: confirmField },
        annotations: CHANGE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'set_event_poster', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<{ id: string; slug: string | null; status: string; title: string; banner_url: string | null; banner_images: string[] | null }>(
            ctx, args.event_id, 'id, slug, status, title, banner_url, banner_images')
        if (LOCKED.has(ev.status)) return fail(`This event was ${ev.status} by Hexlura and cannot be changed.`)
        let u: URL
        try { u = new URL(args.image_url) } catch { return fail('That is not a valid link.') }
        if (u.protocol !== 'https:') return fail('The image link must start with https://')
        return twoStep({
            ctx, auth, tool: 'set_event_poster', args, confirmCode: confirm_code, snapshot: ev.banner_url,
            preview: { event: ev.title, action: ev.banner_url ? 'Replace the main poster' : 'Add a main poster', image_link: u.toString() },
            apply: async () => {
                const img = await fetchPosterImage(u)
                const service = createServiceClient()
                const path = `organisers/${ctx.organiserId}/mcp-${Date.now()}.${img.ext}`
                const { error: upErr } = await service.storage.from('event-banners').upload(path, img.bytes, { contentType: img.mime })
                if (upErr) throw upErr
                const url = service.storage.from('event-banners').getPublicUrl(path).data.publicUrl
                const rest = (ev.banner_images || []).filter(x => x && x !== ev.banner_url)
                const { error } = await service.from('events').update({ banner_url: url, banner_images: [url, ...rest] })
                    .eq('id', ev.id).eq('organiser_id', ctx.organiserId)
                if (error) throw error
                refreshEventPages(ev.slug)
                return { entityType: 'event', entityId: ev.id, eventId: ev.id, before: { banner_url: ev.banner_url }, after: { banner_url: url }, result: { message: 'Poster set.', poster: url } }
            },
        })
    }))

    // ── add_ticket_type ───────────────────────────────────────────────────────────────────────
    server.registerTool('add_ticket_type', {
        title: 'Add a ticket type',
        description: 'Adds a ticket type to one of your events. Price in pence (1500 = £15.00; 0 = free). Two-step: preview first, then confirm.',
        inputSchema: {
            event_id: z.string(),
            name: z.string().min(1).max(80),
            price_pence: z.number().int().min(0).max(MAX_PRICE_PENCE),
            quantity_total: z.number().int().min(1).max(100_000),
            description: z.string().max(500).optional(),
            max_per_order: z.number().int().min(1).max(50).optional(),
            sale_starts: z.string().optional().describe('UK time'),
            sale_ends: z.string().optional().describe('UK time'),
            visible: z.boolean().optional().describe('Default true'),
            confirm_code: confirmField,
        },
        annotations: WRITE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'add_ticket_type', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<{ id: string; slug: string | null; status: string; title: string }>(ctx, args.event_id, 'id, slug, status, title')
        if (LOCKED.has(ev.status)) return fail(`This event was ${ev.status} by Hexlura and cannot be changed.`)
        const saleStarts = time('sale_starts', args.sale_starts) ?? null
        const saleEnds = time('sale_ends', args.sale_ends) ?? null
        if (saleStarts && saleEnds && saleEnds <= saleStarts) return fail('Sale end must be after sale start.')
        const row = {
            event_id: ev.id, name: cleanText(args.name, 80), description: args.description ? cleanText(args.description, 500) : null,
            price_pence: args.price_pence, quantity_total: args.quantity_total, quantity_sold: 0,
            max_per_order: args.max_per_order ?? 10, min_per_order: 1, is_visible: args.visible ?? true,
            sale_starts_at: saleStarts, sale_ends_at: saleEnds, is_group: false, group_size: 1,
        }
        return twoStep({
            ctx, auth, tool: 'add_ticket_type', args, confirmCode: confirm_code, snapshot: null,
            preview: { event: ev.title, action: 'Add ticket type', name: row.name, price: row.price_pence === 0 ? 'Free' : pounds(row.price_pence), quantity: row.quantity_total, max_per_order: row.max_per_order, visible: row.is_visible, sale_starts: ukTime(saleStarts), sale_ends: ukTime(saleEnds), note: ev.status === 'published' && row.is_visible ? 'This event is live: buyers can buy this ticket straight away.' : undefined },
            apply: async () => {
                const service = createServiceClient()
                const { data: last, error: lErr } = await service.from('ticket_types').select('sort_order').eq('event_id', ev.id).order('sort_order', { ascending: false }).limit(1)
                if (lErr) throw lErr
                const { data, error } = await service.from('ticket_types').insert({ ...row, sort_order: ((last?.[0]?.sort_order as number | undefined) ?? -1) + 1 }).select('id').single()
                if (error) throw error
                refreshEventPages(ev.slug)
                return { entityType: 'ticket_type', entityId: data.id, eventId: ev.id, before: null, after: row, result: { ticket_type_id: data.id, message: 'Ticket type added.' } }
            },
        })
    }))

    // ── update_ticket_type ────────────────────────────────────────────────────────────────────
    server.registerTool('update_ticket_type', {
        title: 'Change a ticket type',
        description: 'Changes a ticket type: name, price, quantity, visibility, max per order, description or sale window. Tickets already sold keep the price they were bought at. Two-step: preview first, then confirm.',
        inputSchema: {
            ticket_type_id: z.string(),
            name: z.string().min(1).max(80).optional(),
            price_pence: z.number().int().min(0).max(MAX_PRICE_PENCE).optional(),
            quantity_total: z.number().int().min(1).max(100_000).optional(),
            visible: z.boolean().optional(),
            max_per_order: z.number().int().min(1).max(50).optional(),
            description: z.string().max(500).optional(),
            sale_starts: z.string().optional().describe('UK time'),
            sale_ends: z.string().optional().describe('UK time'),
            confirm_code: confirmField,
        },
        annotations: CHANGE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'update_ticket_type', async (ctx, auth) => {
        requireWrite(ctx)
        const { tt, ev } = await ownTicketType(ctx, args.ticket_type_id)
        const changes: Record<string, unknown> = {}
        if (args.name !== undefined) changes.name = cleanText(args.name, 80)
        if (args.price_pence !== undefined) changes.price_pence = args.price_pence
        if (args.quantity_total !== undefined) {
            if (args.quantity_total < (tt.quantity_sold || 0)) return fail(`${tt.quantity_sold} are already sold, so the quantity can't be lower than that.`)
            changes.quantity_total = args.quantity_total
        }
        if (args.visible !== undefined) changes.is_visible = args.visible
        if (args.max_per_order !== undefined) changes.max_per_order = args.max_per_order
        if (args.description !== undefined) changes.description = cleanText(args.description, 500)
        if (args.sale_starts !== undefined) changes.sale_starts_at = time('sale_starts', args.sale_starts)
        if (args.sale_ends !== undefined) changes.sale_ends_at = time('sale_ends', args.sale_ends)
        const keys = Object.keys(changes)
        if (keys.length === 0) return fail('Nothing to change: send at least one field.')
        const s = (changes.sale_starts_at ?? tt.sale_starts_at) as string | null
        const e = (changes.sale_ends_at ?? tt.sale_ends_at) as string | null
        if (s && e && e <= s) return fail('Sale end must be after sale start.')
        const before = Object.fromEntries(keys.map(k => [k, (tt as Record<string, unknown>)[k] ?? null]))
        const fmt = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) =>
            [k, k === 'price_pence' ? pounds(v as number) : (k === 'sale_starts_at' || k === 'sale_ends_at') ? ukTime(v as string) : v]))
        return twoStep({
            ctx, auth, tool: 'update_ticket_type', args, confirmCode: confirm_code, snapshot: before,
            preview: { event: ev.title, ticket: tt.name, already_sold: tt.quantity_sold || 0, before: fmt(before), after: fmt(changes), note: changes.price_pence !== undefined ? 'People who already bought keep the price they paid.' : undefined },
            apply: async () => {
                const service = createServiceClient()
                let q = service.from('ticket_types').update(changes).eq('id', tt.id)
                if (changes.quantity_total !== undefined) q = q.lte('quantity_sold', changes.quantity_total as number)
                const { data, error } = await q.select('id')
                if (error) throw error
                if (!data || data.length === 0) throw new McpAccessError('The ticket could not be changed (more may have sold meanwhile). Ask for a new preview.')
                refreshEventPages(ev.slug)
                return { entityType: 'ticket_type', entityId: tt.id, eventId: tt.event_id, before, after: changes, result: { message: 'Ticket type updated.', changed: keys } }
            },
        })
    }))

    // ── publish_event ─────────────────────────────────────────────────────────────────────────
    server.registerTool('publish_event', {
        title: 'Publish an event',
        description: 'Makes a draft event live so buyers can see it and buy tickets. Checks the required details first. Two-step: preview first, then confirm.',
        inputSchema: { event_id: z.string(), confirm_code: confirmField },
        annotations: WRITE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'publish_event', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<Record<string, unknown>>(ctx, args.event_id,
            'id, slug, status, title, category, start_at, end_at, venue_name, venue_city, venue_postcode, hide_address, ticket_availability, is_unlisted')
        if (ev.status === 'published') return ok({ status: 'nothing_to_do', message: 'This event is already published.' })
        if (ev.status !== 'draft') return fail(`Only draft events can be published (this one is ${ev.status}).`)
        const service = createServiceClient()
        const { count: ticketCount, error: tErr } = await service.from('ticket_types').select('id', { count: 'exact', head: true }).eq('event_id', ev.id)
        if (tErr) throw tErr
        let postcode = ev.venue_postcode as string | null
        if (!postcode && ev.hide_address) {
            const { data: pv, error: pvErr } = await service.from('event_private_venues').select('venue_postcode').eq('event_id', ev.id).maybeSingle()
            if (pvErr) throw pvErr
            postcode = pv?.venue_postcode ?? null
        }
        const missing: string[] = []
        if (!String(ev.title || '').trim()) missing.push('title')
        if (!ev.category) missing.push('category')
        if (!ev.start_at) missing.push('start time')
        if (!ev.end_at) missing.push('end time')
        if (!String(ev.venue_name || '').trim()) missing.push('venue name')
        if (!String(ev.venue_city || '').trim()) missing.push('city')
        if (!String(postcode || '').trim()) missing.push('postcode')
        if (!ticketCount && ev.ticket_availability !== 'coming_soon') missing.push('at least one ticket type')
        if (ev.end_at && (ev.end_at as string) < new Date().toISOString()) missing.push('a future end time (this event has already ended)')
        if (missing.length) return fail(`Can't publish yet. Missing: ${missing.join(', ')}.`)
        return twoStep({
            ctx, auth, tool: 'publish_event', args, confirmCode: confirm_code, snapshot: { status: ev.status },
            preview: { event: ev.title, action: 'Publish: the event goes live and buyers can buy tickets', starts: ukTime(ev.start_at as string), ticket_types: ticketCount || 0, listing: ev.is_unlisted ? 'Unlisted (only people with the link)' : 'Listed on Hexlura' },
            apply: async () => {
                const { data, error } = await service.from('events').update({ status: 'published' })
                    .eq('id', ev.id).eq('organiser_id', ctx.organiserId).eq('status', 'draft').select('id, slug')
                if (error) throw error
                if (!data || data.length === 0) throw new McpAccessError('The event is no longer a draft. Ask for a new preview.')
                refreshEventPages(ev.slug as string)
                await notifyEventPublished(ev.id as string)
                return { entityType: 'event', entityId: ev.id as string, eventId: ev.id as string, before: { status: 'draft' }, after: { status: 'published' }, result: { message: 'Event is live.', page: ev.slug ? siteUrl(`/events/${ev.slug}`) : null } }
            },
        })
    }))

    // ── set_event_listing ─────────────────────────────────────────────────────────────────────
    server.registerTool('set_event_listing', {
        title: 'Listed or unlisted',
        description: 'Makes an event unlisted (only people with the link can find it) or listed (shown on Hexlura and in search). Two-step: preview first, then confirm.',
        inputSchema: { event_id: z.string(), unlisted: z.boolean(), confirm_code: confirmField },
        annotations: CHANGE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'set_event_listing', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<{ id: string; slug: string | null; status: string; title: string; is_unlisted: boolean | null }>(ctx, args.event_id, 'id, slug, status, title, is_unlisted')
        if (LOCKED.has(ev.status)) return fail(`This event was ${ev.status} by Hexlura and cannot be changed.`)
        if (!!ev.is_unlisted === args.unlisted) return ok({ status: 'nothing_to_do', message: `The event is already ${args.unlisted ? 'unlisted' : 'listed'}.` })
        return twoStep({
            ctx, auth, tool: 'set_event_listing', args, confirmCode: confirm_code, snapshot: { is_unlisted: !!ev.is_unlisted },
            preview: { event: ev.title, before: ev.is_unlisted ? 'Unlisted' : 'Listed', after: args.unlisted ? 'Unlisted (only people with the link)' : 'Listed on Hexlura' },
            apply: async () => {
                const service = createServiceClient()
                const { error } = await service.from('events').update({ is_unlisted: args.unlisted }).eq('id', ev.id).eq('organiser_id', ctx.organiserId)
                if (error) throw error
                refreshEventPages(ev.slug)
                try { revalidatePath('/sitemap.xml') } catch { /* best effort */ }
                return { entityType: 'event', entityId: ev.id, eventId: ev.id, before: { is_unlisted: !!ev.is_unlisted }, after: { is_unlisted: args.unlisted }, result: { message: args.unlisted ? 'Event is now unlisted.' : 'Event is now listed.' } }
            },
        })
    }))

    // ── create_promo_code ─────────────────────────────────────────────────────────────────────
    server.registerTool('create_promo_code', {
        title: 'Create a promo code',
        description: 'Creates a discount code for one of your events. percent: 1-100. fixed: pence off (500 = £5). Two-step: preview first, then confirm.',
        inputSchema: {
            event_id: z.string(),
            code: z.string().regex(/^[A-Za-z0-9-]{3,30}$/).optional().describe('3-30 letters, numbers or hyphens. Leave out to make one.'),
            discount_type: z.enum(['percent', 'fixed']),
            discount_value: z.number().int().min(1),
            max_uses: z.number().int().min(1).max(100_000).optional(),
            valid_from: z.string().optional().describe('UK time'),
            valid_to: z.string().optional().describe('UK time'),
            ticket_type_id: z.string().optional().describe('Only for this ticket type'),
            confirm_code: confirmField,
        },
        annotations: WRITE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'create_promo_code', async (ctx, auth) => {
        requireWrite(ctx)
        const ev = await requireOwnEvent<{ id: string; status: string; title: string }>(ctx, args.event_id, 'id, status, title')
        if (LOCKED.has(ev.status)) return fail(`This event was ${ev.status} by Hexlura and cannot be changed.`)
        if (args.discount_type === 'percent' && args.discount_value > 100) return fail('Percent discount must be between 1 and 100.')
        if (args.discount_type === 'fixed' && args.discount_value > MAX_FIXED_DISCOUNT_PENCE) return fail('Fixed discount must be between 1p and £10,000.')
        const validFrom = time('valid_from', args.valid_from) ?? null
        const validTo = time('valid_to', args.valid_to) ?? null
        if (validFrom && validTo && validTo <= validFrom) return fail('valid_to must be after valid_from.')
        const service = createServiceClient()
        let ticketName: string | null = null
        if (args.ticket_type_id) {
            if (!UUID_RE.test(args.ticket_type_id)) return fail('That ticket type id is not valid.')
            const { data: t, error } = await service.from('ticket_types').select('id, name').eq('id', args.ticket_type_id).eq('event_id', ev.id).maybeSingle()
            if (error) throw error
            if (!t) return fail('That ticket type is not on this event.')
            ticketName = t.name
        }
        if (confirm_code && !args.code) return fail('When confirming, send the code exactly as shown in the preview.')
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        const code = (args.code || Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')).toUpperCase()
        // A generated code is part of the preview, so bind it into what the confirm code covers.
        const bound = { ...args, code }
        return twoStep({
            ctx, auth, tool: 'create_promo_code', args: bound, confirmCode: confirm_code, snapshot: null,
            preview: { event: ev.title, code, discount: args.discount_type === 'percent' ? `${args.discount_value}% off` : `${pounds(args.discount_value)} off`, max_uses: args.max_uses ?? 'no limit', valid_from: ukTime(validFrom), valid_to: ukTime(validTo), only_for_ticket: ticketName, next_step_note: args.code ? undefined : 'When confirming, also send code exactly as shown here.' },
            apply: async () => {
                const row = {
                    event_id: ev.id, organiser_id: ctx.organiserId, code, is_complimentary: false, ticket_type_id: args.ticket_type_id ?? null,
                    discount_type: args.discount_type, discount_value: args.discount_value, min_order_pence: 0, max_uses: args.max_uses ?? null,
                    uses_count: 0, valid_from: validFrom, valid_to: validTo,
                }
                const { data, error } = await service.from('promo_codes').insert(row).select('id').single()
                if (error?.code === '23505') throw new McpAccessError('That code already exists for this event.')
                if (error) throw error
                return { entityType: 'promo_code', entityId: data.id, eventId: ev.id, before: null, after: row, result: { promo_code_id: data.id, code, message: 'Promo code created.' } }
            },
        })
    }))

    // ── update_promo_code ─────────────────────────────────────────────────────────────────────
    server.registerTool('update_promo_code', {
        title: 'Change a promo code',
        description: 'Changes a promo code: discount amount, use limit or dates. To stop a code now, set valid_to to now. Two-step: preview first, then confirm.',
        inputSchema: {
            promo_code_id: z.string(),
            discount_value: z.number().int().min(1).optional(),
            max_uses: z.number().int().min(1).max(100_000).optional(),
            valid_from: z.string().optional().describe('UK time'),
            valid_to: z.string().optional().describe('UK time'),
            confirm_code: confirmField,
        },
        annotations: CHANGE,
    }, async ({ confirm_code, ...args }, extra) => run(extra, 'update_promo_code', async (ctx, auth) => {
        requireWrite(ctx)
        const p = await ownPromo(ctx, args.promo_code_id)
        const changes: Record<string, unknown> = {}
        if (args.discount_value !== undefined) {
            if (p.discount_type === 'percent' && args.discount_value > 100) return fail('Percent discount must be between 1 and 100.')
            if (p.discount_type === 'fixed' && args.discount_value > MAX_FIXED_DISCOUNT_PENCE) return fail('Fixed discount must be between 1p and £10,000.')
            changes.discount_value = args.discount_value
        }
        if (args.max_uses !== undefined) {
            if (args.max_uses < (p.uses_count || 0)) return fail(`It has already been used ${p.uses_count} times, so the limit can't be lower than that.`)
            changes.max_uses = args.max_uses
        }
        if (args.valid_from !== undefined) changes.valid_from = time('valid_from', args.valid_from)
        if (args.valid_to !== undefined) changes.valid_to = time('valid_to', args.valid_to)
        const keys = Object.keys(changes)
        if (keys.length === 0) return fail('Nothing to change: send at least one field.')
        const vf = (changes.valid_from ?? p.valid_from) as string | null
        const vt = (changes.valid_to ?? p.valid_to) as string | null
        if (vf && vt && vt <= vf) return fail('valid_to must be after valid_from.')
        const before = Object.fromEntries(keys.map(k => [k, (p as Record<string, unknown>)[k] ?? null]))
        const fmt = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) =>
            [k, k === 'discount_value' ? (p.discount_type === 'percent' ? `${v}% off` : `${pounds(v as number)} off`) : (k === 'valid_from' || k === 'valid_to') ? ukTime(v as string) : v]))
        return twoStep({
            ctx, auth, tool: 'update_promo_code', args, confirmCode: confirm_code, snapshot: before,
            preview: { code: p.code, used: p.uses_count || 0, before: fmt(before), after: fmt(changes) },
            apply: async () => {
                const service = createServiceClient()
                const { error } = await service.from('promo_codes').update(changes).eq('id', p.id).eq('organiser_id', ctx.organiserId)
                if (error) throw error
                return { entityType: 'promo_code', entityId: p.id, eventId: p.event_id, before, after: changes, result: { message: 'Promo code updated.', changed: keys } }
            },
        })
    }))
}
