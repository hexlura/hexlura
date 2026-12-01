-- Migration: 088_atomic_checkin
-- Description: app/api/checkin/route.ts did a read-count-then-insert into
-- checkins with no DB-level guard. Two near-simultaneous scans of the same
-- ticket (double-tap, or two staff scanning the same QR together) could both
-- pass the "already scanned" check before either insert landed, producing
-- duplicate checkins rows for one ticket. A unique constraint on
-- (booking_item_id, group_index) plus a single atomic RPC that locks,
-- counts, and inserts in one statement closes the race.

CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_booking_item_group_index
  ON public.checkins(booking_item_id, group_index);

CREATE OR REPLACE FUNCTION public.record_checkin(
  p_booking_item_id uuid,
  p_group_total int,
  p_qr_token text,
  p_checked_in_by uuid
)
RETURNS TABLE (
  id uuid,
  group_index int,
  group_total int,
  checked_in_at timestamptz
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_scanned_count int;
BEGIN
  -- Serialize concurrent calls for the same ticket so the count below is race-free.
  PERFORM pg_advisory_xact_lock(hashtext(p_booking_item_id::text));

  SELECT count(*) INTO v_scanned_count
  FROM public.checkins c
  WHERE c.booking_item_id = p_booking_item_id;

  IF v_scanned_count >= p_group_total THEN
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.checkins (booking_item_id, qr_token, checked_in_by, group_index, group_total)
  VALUES (p_booking_item_id, p_qr_token, p_checked_in_by, v_scanned_count + 1, p_group_total)
  RETURNING checkins.id, checkins.group_index, checkins.group_total, checkins.checked_in_at;
END;
$$;

GRANT EXECUTE ON FUNCTION public.record_checkin(uuid, int, text, uuid) TO service_role;
