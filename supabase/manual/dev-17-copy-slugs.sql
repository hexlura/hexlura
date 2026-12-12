-- DEV-17 (audit recheck 9 Dec 2026) — RUN ONLY AFTER AGHIL APPROVES.
-- Events duplicated before the Dec 8 fix still have links like
-- "chathan-copy-1790518504602-copy-1790591953796". This rebuilds each one from the event's
-- current title (e.g. "club-nights-2k27"). The existing trigger trg_record_event_slug_change
-- saves the old slug in event_slug_history, so old links on posters keep redirecting.

-- 1) Preview: events whose link still carries "-copy-<number>"
SELECT id, title, status, slug
FROM events
WHERE slug ~ '-copy-[0-9]+'
ORDER BY created_at;

-- 2) Fix (run after checking the preview)
BEGIN;
DO $$
DECLARE
  r record;
  base text;
  candidate text;
  n int;
BEGIN
  FOR r IN SELECT id, title FROM events WHERE slug ~ '-copy-[0-9]+' ORDER BY created_at LOOP
    base := trim(both '-' from regexp_replace(lower(r.title), '[^a-z0-9]+', '-', 'g'));
    IF base = '' THEN base := 'event'; END IF;
    candidate := base;
    n := 2;
    WHILE EXISTS (SELECT 1 FROM events WHERE slug = candidate AND id <> r.id)
       OR EXISTS (SELECT 1 FROM event_slug_history WHERE old_slug = candidate AND event_id <> r.id) LOOP
      candidate := base || '-' || n;
      n := n + 1;
    END LOOP;
    UPDATE events SET slug = candidate WHERE id = r.id;
  END LOOP;
END $$;
COMMIT;

-- 3) Check
SELECT id, title, status, slug FROM events WHERE id IN (
  SELECT event_id FROM event_slug_history WHERE old_slug ~ '-copy-[0-9]+'
);
