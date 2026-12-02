-- Internal bug/change/feature tracker for the admin portal, replacing an
-- external tool (Notion). Any admin can file an item; the developer (also an
-- admin) updates its status. Single table is enough — no assignee column
-- since there's one developer; add later if the team grows.
create table if not exists public.dev_tasks (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    description text not null default '',
    type text not null check (type in ('bug', 'feature', 'change', 'question')),
    priority text not null check (priority in ('low', 'medium', 'high', 'urgent')),
    status text not null default 'open' check (status in ('open', 'in_progress', 'done', 'wont_fix')),
    created_by uuid references public.profiles(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    resolved_at timestamptz
);

create index if not exists idx_dev_tasks_status on public.dev_tasks(status);

alter table public.dev_tasks enable row level security;

create policy "Admins can read dev_tasks"
    on public.dev_tasks for select
    using (
        exists (
            select 1 from public.profiles
            where profiles.id = auth.uid() and profiles.role = 'admin'
        )
    );

-- Writes go through /api/admin/dev-tasks via the service-role client, which
-- already checks admin role itself — no insert/update policy needed here.
