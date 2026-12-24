import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { getStripe } from '@/lib/stripe'
import { SystemStatusClient, type ServiceCheck, type CronRunRow, type IncidentRow, type ErrorEventRow } from './system-status-client'

async function checkDatabase(): Promise<ServiceCheck> {
    const started = Date.now()
    try {
        const adminClient = createAdminClient()
        const { error } = await adminClient.from('platform_settings').select('key', { count: 'exact', head: true })
        const ms = Date.now() - started
        if (error) return { name: 'Database', detail: error.message, status: 'down', ms }
        return { name: 'Database', detail: 'Supabase · Postgres + RLS', status: 'up', ms }
    } catch (e) {
        return { name: 'Database', detail: e instanceof Error ? e.message : 'Unreachable', status: 'down', ms: Date.now() - started }
    }
}

async function checkStripe(): Promise<ServiceCheck> {
    const started = Date.now()
    try {
        await getStripe().balance.retrieve()
        return { name: 'Stripe API', detail: 'Payments, Connect, Identity', status: 'up', ms: Date.now() - started }
    } catch (e) {
        return { name: 'Stripe API', detail: e instanceof Error ? e.message : 'Unreachable', status: 'down', ms: Date.now() - started }
    }
}

async function checkStripeWebhooks(): Promise<ServiceCheck> {
    try {
        const endpoints = await getStripe().webhookEndpoints.list({ limit: 10 })
        const total = endpoints.data.length
        const enabled = endpoints.data.filter(e => e.status === 'enabled').length
        if (total === 0) return { name: 'Stripe webhook endpoints', detail: 'None registered', status: 'down' }
        if (enabled < total) return { name: 'Stripe webhook endpoints', detail: `${enabled}/${total} enabled`, status: 'degraded' }
        return { name: 'Stripe webhook endpoints', detail: `${total} registered, all enabled`, status: 'up' }
    } catch (e) {
        return { name: 'Stripe webhook endpoints', detail: e instanceof Error ? e.message : 'Unreachable', status: 'down' }
    }
}

async function checkResend(): Promise<ServiceCheck> {
    // Production uses a sending-only Resend API key, which 401s on /domains
    // and every other read endpoint — only POST /emails is in scope for it.
    // There's no safe read-only ping for a sending-only key, so this reports
    // "configured" rather than attempting a live call that would always read
    // as down regardless of whether email sending actually works.
    if (!process.env.RESEND_API_KEY) return { name: 'Resend (email)', detail: 'RESEND_API_KEY not set', status: 'down' }
    return { name: 'Resend (email)', detail: '28 templates, transactional · configured', status: 'up' }
}

export default async function SystemStatusPage() {
    const supabase = createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/auth/login')

    const adminClient = createAdminClient()

    const [db, stripeApi, stripeWebhooks, resend] = await Promise.all([
        checkDatabase(),
        checkStripe(),
        checkStripeWebhooks(),
        checkResend(),
    ])

    const { data: cronRunsData, error: cronRunsError } = await adminClient
        .from('cron_runs')
        .select('job_name, last_run_at, last_status, detail')
        .order('job_name')

    // Table may not exist yet if migration 089 hasn't been applied — degrade
    // to "no run recorded" rather than throwing, but log so it's not silent.
    if (cronRunsError) console.error('[system-status] cron_runs read failed:', cronRunsError.message)

    const cronRuns = (cronRunsData || []) as CronRunRow[]

    const { data: lastBooking } = await adminClient
        .from('bookings')
        .select('created_at')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

    const { count: checkinsLast24h } = await adminClient
        .from('checkins')
        .select('id', { count: 'exact', head: true })
        .gte('checked_in_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())

    // HX-53: newest site/server errors (migration 100). Missing table = empty list, logged.
    const { data: errorRows, error: errorRowsErr } = await adminClient
        .from('error_events')
        .select('id, created_at, source, message, path, digest')
        .order('created_at', { ascending: false })
        .limit(20)
    if (errorRowsErr) console.error('[system-status] error_events read failed:', errorRowsErr.message)
    const { count: errorsLast24h } = await adminClient
        .from('error_events')
        .select('id', { count: 'exact', head: true })
        .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())

    const services: ServiceCheck[] = [db, stripeApi, stripeWebhooks, resend]

    const deployment = {
        sha: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'unknown',
        ref: process.env.VERCEL_GIT_COMMIT_REF ?? 'unknown',
        env: process.env.VERCEL_ENV ?? 'development',
    }

    // Known, documented incidents only — never fabricate history for dates
    // that didn't happen. See CLAUDE.md "Recurring Failure Modes" and the
    // 24 Nov 2026 security incident.
    const incidents: IncidentRow[] = [
        {
            date: '25 Nov 2026',
            title: 'Event pages returning 500 — server-side sanitization library crash',
            description: 'Public event pages and /terms /privacy went down after a server-side DOM-sanitization dependency crashed on the server runtime. Fixed by removing the dependency; a post-deploy smoke test was added to the standard ship workflow to catch this class of regression immediately.',
        },
        {
            date: '24 Nov 2026',
            title: 'Unauthorized privilege escalation — guest accounts could self-promote to admin',
            description: 'A row-level security policy with no column restriction let an authenticated session set its own role to admin. Policy patched same day, affected sessions revoked, full platform security audit run the following week.',
        },
    ]

    return (
        <SystemStatusClient
            services={services}
            cronRuns={cronRuns}
            lastBookingAt={lastBooking?.created_at ?? null}
            checkinsLast24h={checkinsLast24h ?? 0}
            deployment={deployment}
            incidents={incidents}
            recentErrors={(errorRows || []) as ErrorEventRow[]}
            errorsLast24h={errorRowsErr ? null : (errorsLast24h ?? 0)}
        />
    )
}
