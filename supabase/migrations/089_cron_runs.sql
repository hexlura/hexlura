-- Tracks the last run of each Vercel cron job so /admin/system-status can show
-- real "last ran at" times instead of just trusting the schedule. One row per
-- job name, upserted on every run (success or failure) by the route itself.
create table if not exists public.cron_runs (
    job_name text primary key,
    last_run_at timestamptz not null,
    last_status text not null check (last_status in ('success', 'error')),
    detail jsonb,
    updated_at timestamptz not null default now()
);

alter table public.cron_runs enable row level security;

-- Admin-only read; writes happen exclusively via the service-role client in
-- the cron routes themselves, so no insert/update policy is needed.
create policy "Admins can read cron_runs"
    on public.cron_runs for select
    using (
        exists (
            select 1 from public.profiles
            where profiles.id = auth.uid() and profiles.role = 'admin'
        )
    );
