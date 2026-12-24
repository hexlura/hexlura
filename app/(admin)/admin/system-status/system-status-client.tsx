'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { TestAlertButton } from './test-alert-button'

export type ServiceCheck = {
    name: string
    detail: string
    status: 'up' | 'degraded' | 'down'
    ms?: number
}

export type CronRunRow = {
    job_name: string
    last_run_at: string
    last_status: 'success' | 'error'
    detail: Record<string, unknown> | null
}

export type IncidentRow = {
    date: string
    title: string
    description: string
}

export type ErrorEventRow = {
    id: string
    created_at: string
    source: 'client' | 'server' | 'uptime'
    message: string
    path: string | null
    digest: string | null
}

interface Props {
    services: ServiceCheck[]
    cronRuns: CronRunRow[]
    lastBookingAt: string | null
    checkinsLast24h: number
    deployment: { sha: string; ref: string; env: string }
    incidents: IncidentRow[]
    recentErrors?: ErrorEventRow[]
    errorsLast24h?: number | null
}

const DOT: Record<ServiceCheck['status'], string> = {
    up: 'bg-warm-green',
    degraded: 'bg-warm-amber',
    down: 'bg-warm-red',
}

function timeAgo(iso: string | null) {
    if (!iso) return 'never'
    const ms = Date.now() - new Date(iso).getTime()
    const mins = Math.floor(ms / 60000)
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins} min ago`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.floor(hours / 24)}d ago`
}

const CRON_LABELS: Record<string, { label: string; schedule: string }> = {
    'end-events': { label: 'Cron — end-events', schedule: 'Daily 03:00 UTC' },
    'event-reminders': { label: 'Cron — event-reminders', schedule: 'Daily 09:00 UTC' },
}

function ServiceCard({ check }: { check: ServiceCheck }) {
    return (
        <div className="bg-card border border-border rounded-2xl shadow-soft p-5">
            <div className="flex items-start justify-between mb-3">
                <p className="text-sm font-semibold text-text">{check.name}</p>
                <span className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${DOT[check.status]}`} />
            </div>
            <p className="text-sm text-muted">{check.detail}</p>
            {typeof check.ms === 'number' && (
                <p className="text-[11px] text-muted font-mono mt-1">{check.ms}ms</p>
            )}
        </div>
    )
}

export function SystemStatusClient({ services, cronRuns, lastBookingAt, checkinsLast24h, deployment, incidents, recentErrors = [], errorsLast24h = null }: Props) {
    const router = useRouter()
    const [refreshing, setRefreshing] = useState(false)

    const overallDown = services.some(s => s.status === 'down')
    const overallDegraded = !overallDown && services.some(s => s.status === 'degraded')

    function refresh() {
        setRefreshing(true)
        router.refresh()
        setTimeout(() => setRefreshing(false), 600)
    }

    const cronByName = Object.fromEntries(cronRuns.map(r => [r.job_name, r]))

    return (
        <div className="max-w-7xl">
            <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
                <div>
                    <h1 className="font-heading text-4xl text-text tracking-wide">SYSTEM STATUS</h1>
                    <p className="text-muted text-sm mt-1">Live health of every service Hexlura depends on</p>
                </div>
                <button
                    onClick={refresh}
                    disabled={refreshing}
                    className="text-xs font-semibold text-accent bg-accent/10 hover:bg-accent/15 rounded-full px-4 py-2 transition-colors disabled:opacity-60"
                >
                    {refreshing ? 'Checking…' : 'Refresh now'}
                </button>
            </div>

            <div className={`rounded-2xl px-6 py-4 mb-6 flex items-center gap-3 border ${
                overallDown ? 'bg-warm-red/10 border-warm-red/20' : overallDegraded ? 'bg-warm-amber/10 border-warm-amber/20' : 'bg-warm-green/10 border-warm-green/20'
            }`}>
                <span className={`w-2.5 h-2.5 rounded-full ${overallDown ? 'bg-warm-red' : overallDegraded ? 'bg-warm-amber' : 'bg-warm-green'}`} />
                <p className="font-semibold text-sm text-text">
                    {overallDown ? 'Some systems are down' : overallDegraded ? 'Degraded performance' : 'All systems operational'}
                </p>
                <p className="text-xs text-muted">— checked just now, live</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 mb-8">
                {services.map(s => <ServiceCard key={s.name} check={s} />)}

                {Object.entries(CRON_LABELS).map(([jobName, meta]) => {
                    const run = cronByName[jobName]
                    const disabled = run?.detail && typeof run.detail === 'object' && (run.detail as Record<string, unknown>).disabled === true
                    const status: ServiceCheck['status'] = !run ? 'degraded' : run.last_status === 'error' ? 'down' : 'up'
                    return (
                        <div key={jobName} className="bg-card border border-border rounded-2xl shadow-soft p-5">
                            <div className="flex items-start justify-between mb-3">
                                <div>
                                    <p className="text-sm font-semibold text-text">{meta.label}</p>
                                    <p className="text-[11px] text-muted">{meta.schedule}</p>
                                </div>
                                <span className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${disabled ? 'bg-muted' : DOT[status]}`} />
                            </div>
                            {run ? (
                                <>
                                    <p className="text-sm text-muted">{disabled ? 'Disabled (REMINDERS_ENABLED off)' : `Last ran ${timeAgo(run.last_run_at)}`}</p>
                                    <p className="text-[11px] text-muted font-mono mt-1">{new Date(run.last_run_at).toLocaleString('en-GB')}</p>
                                </>
                            ) : (
                                <p className="text-sm text-muted">No run recorded yet</p>
                            )}
                        </div>
                    )
                })}

                <div className="bg-card border border-border rounded-2xl shadow-soft p-5">
                    <div className="flex items-start justify-between mb-3">
                        <div>
                            <p className="text-sm font-semibold text-text">Deployment</p>
                            <p className="text-[11px] text-muted">Vercel · {deployment.env}</p>
                        </div>
                        <span className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 bg-warm-green" />
                    </div>
                    <p className="text-sm text-muted font-mono">{deployment.sha}</p>
                    <p className="text-[11px] text-muted mt-1">branch: {deployment.ref}</p>
                </div>

                <div className="bg-card border border-border rounded-2xl shadow-soft p-5">
                    <div className="flex items-start justify-between mb-3">
                        <div>
                            <p className="text-sm font-semibold text-text">Latest booking</p>
                            <p className="text-[11px] text-muted">Proxy for payment webhook health</p>
                        </div>
                        <span className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${DOT['up']}`} />
                    </div>
                    <p className="text-sm text-muted">{timeAgo(lastBookingAt)}</p>
                </div>

                <div className="bg-card border border-border rounded-2xl shadow-soft p-5">
                    <div className="flex items-start justify-between mb-3">
                        <div>
                            <p className="text-sm font-semibold text-text">Door check-ins</p>
                            <p className="text-[11px] text-muted">Web + Flutter scanner</p>
                        </div>
                        <span className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 bg-warm-green" />
                    </div>
                    <p className="font-mono text-2xl font-medium text-text">{checkinsLast24h}</p>
                    <p className="text-[11px] text-muted mt-1">in the last 24h</p>
                </div>
            </div>

            {/* HX-53: errors the site reported. The first of each kind per hour also alerts admins in-app. */}
            <div className="bg-card border border-border rounded-2xl shadow-soft overflow-hidden mb-8">
                <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3">
                    <h2 className="font-heading text-xl text-text tracking-wide">RECENT ERRORS</h2>
                    <div className="flex items-center gap-3">
                        <span className="text-xs text-muted">
                            {errorsLast24h === null ? 'Error log not set up yet' : `${errorsLast24h} in the last 24h`}
                        </span>
                        <TestAlertButton />
                    </div>
                </div>
                {recentErrors.length === 0 ? (
                    <p className="px-6 py-4 text-sm text-muted">No errors recorded.</p>
                ) : (
                    <div className="divide-y divide-border">
                        {recentErrors.map(err => (
                            <div key={err.id} className="px-6 py-3">
                                <div className="flex items-start justify-between gap-4">
                                    <p className="text-sm font-semibold text-text break-words min-w-0">{err.message}</p>
                                    <span className="text-[11px] text-muted whitespace-nowrap shrink-0">{timeAgo(err.created_at)}</span>
                                </div>
                                <p className="text-[11px] text-muted mt-0.5 break-all">
                                    {err.source}{err.path ? ` · ${err.path}` : ''}{err.digest ? ` · digest ${err.digest}` : ''}
                                </p>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            <div className="bg-card border border-border rounded-2xl shadow-soft overflow-hidden">
                <div className="px-6 py-4 border-b border-border flex items-center justify-between">
                    <h2 className="font-heading text-xl text-text tracking-wide">INCIDENT HISTORY</h2>
                    <span className="text-xs text-muted">{incidents.length} documented incident{incidents.length === 1 ? '' : 's'}</span>
                </div>
                <div className="divide-y divide-border">
                    {incidents.map((inc, i) => (
                        <div key={i} className="px-6 py-4">
                            <div className="flex items-start justify-between gap-4">
                                <p className="text-sm font-semibold text-text">{inc.title}</p>
                                <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap text-success bg-warm-green/10 shrink-0">Resolved</span>
                            </div>
                            <p className="text-xs text-muted mt-0.5">{inc.date}</p>
                            <p className="text-xs text-muted mt-2">{inc.description}</p>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    )
}
