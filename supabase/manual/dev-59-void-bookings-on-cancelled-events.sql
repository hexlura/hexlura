-- DEV-59: bookings on events that were cancelled BEFORE the Dec 8 fix still say
-- "Confirmed" (the recheck found 2 on the 7 Dec test event). New cancellations
-- already void their bookings in code; this script fixes the old rows only.
--
-- RUN ONLY AFTER AGHIL APPROVES. Not a migration: run it by hand in the Supabase
-- SQL editor. It changes status only. It issues no refund and sends no email.

-- 1) Preview: which bookings would change
SELECT b.booking_ref, b.status, b.total_pence, e.title AS event_title, e.start_at
FROM public.bookings b
JOIN public.events e ON e.id = b.event_id
WHERE e.status = 'cancelled'
  AND b.status = 'confirmed'
ORDER BY e.start_at, b.booking_ref;

-- Paid ones in that list may still need a refund through the admin refund
-- page; this script does not touch money.

-- 2) Fix
BEGIN;

-- The repo's migrations never add booking_items.status, though the app writes
-- it. Only touch it if the column exists, so the script can't fail half-way.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'booking_items' AND column_name = 'status'
  ) THEN
    UPDATE public.booking_items bi
    SET status = 'cancelled'
    FROM public.bookings b
    JOIN public.events e ON e.id = b.event_id
    WHERE bi.booking_id = b.id
      AND e.status = 'cancelled'
      AND b.status = 'confirmed';
  END IF;
END $$;

UPDATE public.bookings b
SET status = 'cancelled'
FROM public.events e
WHERE e.id = b.event_id
  AND e.status = 'cancelled'
  AND b.status = 'confirmed';

COMMIT;

-- 3) Check: should return 0
SELECT count(*) FROM public.bookings b
JOIN public.events e ON e.id = b.event_id
WHERE e.status = 'cancelled' AND b.status = 'confirmed';
