-- Lets a dev_tasks item carry screenshots/screen recordings (image or video)
-- filed along with the bug/change description. Stored as a small JSON array
-- of {url, type, name} rather than a separate table — one task rarely needs
-- more than a few attachments, so a join buys nothing here.
alter table public.dev_tasks
    add column if not exists attachments jsonb not null default '[]'::jsonb;
