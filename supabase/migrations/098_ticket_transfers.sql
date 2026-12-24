-- 098: ticket transfer ("Send to someone", build kit HX-03).
--
-- Additive: new defaulted columns, one new table, new functions and one new trigger. The one
-- existing thing that changes is the buyer's read policy on booking_items, which gains a
-- "not held by someone else" condition; every row today has no other holder, so it reads the
-- same. The app that runs today never reads or writes any of the new parts, so applying this
-- before the app deploy changes nothing for live users.
--
-- How it works
--   * A ticket (booking_item) is held by the booking's buyer unless holder_user_id says
--     otherwise. holder_user_id NULL = held by bookings.user_id, exactly as today.
--   * Send: the ticket's qr_code is swapped for a fresh random value nobody holds, so the
--     sender's QR stops scanning at once. transfer_status = 'pending'. The sender's QR is kept
--     in ticket_transfers.from_qr_code (service-role only) so cancel / expiry can give it back.
--   * Claim: only the account whose email matches the one the ticket was sent to. The ticket
--     gets another fresh qr_code, holder_user_id = recipient, attendee name/email = recipient.
--   * Cancel (sender, before claim) or expiry (cut-off reached): the sender's QR comes back.
--   * Send/claim/cancel take the same advisory lock as check-in. record_checkin_v2 (below)
--     re-checks under that lock that the scanned QR is still the ticket's current QR and that
--     it isn't waiting to be claimed, so a scan and a send can't both win.
--   * The buyer can no longer read a ticket row once someone else holds it (policy change
--     below), so a friend's new QR and email never reach the buyer's browser.
--
-- All functions are service-role only (called from /api/transfers/*), never from the browser.
-- Idempotent.

-- ── Per-event organiser settings ─────────────────────────────────────────────────────────────
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS transfers_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS transfer_cutoff_minutes integer NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS transfer_max integer NOT NULL DEFAULT 3;

DO $$ BEGIN
  ALTER TABLE public.events ADD CONSTRAINT events_transfer_cutoff_minutes_range
    CHECK (transfer_cutoff_minutes BETWEEN 0 AND 2880);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.events ADD CONSTRAINT events_transfer_max_range
    CHECK (transfer_max BETWEEN 1 AND 10);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Who holds each ticket now ────────────────────────────────────────────────────────────────
ALTER TABLE public.booking_items
  ADD COLUMN IF NOT EXISTS holder_user_id uuid,
  ADD COLUMN IF NOT EXISTS transfer_status text,
  ADD COLUMN IF NOT EXISTS transfer_count integer NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE public.booking_items ADD CONSTRAINT booking_items_transfer_status_check
    CHECK (transfer_status IS NULL OR transfer_status = 'pending');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_booking_items_holder_user_id
  ON public.booking_items(holder_user_id) WHERE holder_user_id IS NOT NULL;

-- ── Transfer log ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ticket_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_item_id uuid NOT NULL REFERENCES public.booking_items(id) ON DELETE CASCADE,
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  from_user_id uuid NOT NULL,
  from_name text,
  to_name text NOT NULL,
  to_email text NOT NULL,
  to_user_id uuid,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'cancelled', 'returned')),
  token_hash text NOT NULL UNIQUE,
  from_qr_code text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  ended_at timestamptz,
  return_notified_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_transfers_one_pending
  ON public.ticket_transfers(booking_item_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_ticket_transfers_booking ON public.ticket_transfers(booking_id);
CREATE INDEX IF NOT EXISTS idx_ticket_transfers_from_qr ON public.ticket_transfers(from_qr_code);
CREATE INDEX IF NOT EXISTS idx_ticket_transfers_pending_expiry
  ON public.ticket_transfers(expires_at) WHERE status = 'pending';

ALTER TABLE public.ticket_transfers ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server routes) reads or writes this table.
REVOKE ALL ON public.ticket_transfers FROM anon, authenticated;

-- ── Send ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transfer_ticket_send(
  p_item_id uuid,
  p_from_user uuid,
  p_from_name text,
  p_to_name text,
  p_to_email text,
  p_token_hash text
)
RETURNS TABLE (transfer_id uuid, expires_at timestamptz, error text)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r record;
  v_expires timestamptz;
  v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_item_id::text));

  SELECT bi.id, bi.qr_code, bi.holder_user_id, bi.transfer_status, bi.transfer_count, bi.quantity,
         b.id AS booking_id, b.user_id AS buyer_id, b.status AS booking_status,
         e.id AS event_id, e.status AS event_status, e.start_at, e.transfers_enabled,
         e.transfer_cutoff_minutes, e.transfer_max,
         COALESCE(tt.is_group, false) AS is_group
    INTO r
    FROM public.booking_items bi
    JOIN public.bookings b ON b.id = bi.booking_id
    JOIN public.events e ON e.id = b.event_id
    LEFT JOIN public.ticket_types tt ON tt.id = bi.ticket_type_id
   WHERE bi.id = p_item_id
   FOR UPDATE OF bi;

  IF NOT FOUND THEN RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'not_found'; RETURN; END IF;
  IF COALESCE(r.holder_user_id, r.buyer_id) IS DISTINCT FROM p_from_user THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'not_holder'; RETURN; END IF;
  IF r.booking_status <> 'confirmed' THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'not_confirmed'; RETURN; END IF;
  IF r.event_status <> 'published' THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'event_closed'; RETURN; END IF;
  IF NOT r.transfers_enabled THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'transfers_off'; RETURN; END IF;
  v_expires := r.start_at - make_interval(mins => r.transfer_cutoff_minutes);
  IF now() >= v_expires THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'cutoff_passed'; RETURN; END IF;
  IF r.transfer_status IS NOT NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'already_pending'; RETURN; END IF;
  IF r.transfer_count >= r.transfer_max THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'limit_reached'; RETURN; END IF;
  IF r.is_group OR COALESCE(r.quantity, 1) > 1 THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'group_ticket'; RETURN; END IF;
  IF r.qr_code IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'no_qr'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.checkins c WHERE c.booking_item_id = p_item_id) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'checked_in'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.refund_requests rr
              WHERE rr.booking_id = r.booking_id AND rr.status IN ('pending', 'organiser_approved')) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::timestamptz, 'refund_open'; RETURN; END IF;

  INSERT INTO public.ticket_transfers
    (booking_item_id, booking_id, event_id, from_user_id, from_name, to_name, to_email,
     token_hash, from_qr_code, expires_at)
  VALUES
    (p_item_id, r.booking_id, r.event_id, p_from_user, p_from_name, p_to_name, lower(p_to_email),
     p_token_hash, r.qr_code, v_expires)
  RETURNING id INTO v_id;

  UPDATE public.booking_items
     SET qr_code = gen_random_uuid()::text, transfer_status = 'pending'
   WHERE id = p_item_id;

  RETURN QUERY SELECT v_id, v_expires, NULL::text;
END;
$$;

-- ── Cancel (sender) or return (cut-off reached): the sender's QR comes back ───────────────────
CREATE OR REPLACE FUNCTION public.transfer_ticket_end(
  p_transfer_id uuid,
  p_user uuid,          -- the sender cancelling, or NULL when the system returns it
  p_status text         -- 'cancelled' or 'returned'
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t record;
BEGIN
  IF p_status NOT IN ('cancelled', 'returned') THEN
    RAISE EXCEPTION 'bad status %', p_status;
  END IF;

  SELECT * INTO t FROM public.ticket_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND OR t.status <> 'pending' THEN RETURN false; END IF;
  IF p_user IS NOT NULL AND t.from_user_id <> p_user THEN RETURN false; END IF;
  IF p_status = 'returned' AND t.expires_at > now() THEN RETURN false; END IF;

  PERFORM pg_advisory_xact_lock(hashtext(t.booking_item_id::text));

  UPDATE public.booking_items
     SET qr_code = t.from_qr_code, transfer_status = NULL
   WHERE id = t.booking_item_id AND transfer_status = 'pending';

  UPDATE public.ticket_transfers
     SET status = p_status, ended_at = now()
   WHERE id = p_transfer_id;

  RETURN true;
END;
$$;

-- Returns every pending transfer whose cut-off has passed. Called lazily by the app.
CREATE OR REPLACE FUNCTION public.transfer_return_expired(p_booking_id uuid DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN
    SELECT id FROM public.ticket_transfers
     WHERE status = 'pending' AND expires_at <= now()
       AND (p_booking_id IS NULL OR booking_id = p_booking_id)
     ORDER BY expires_at
     LIMIT 200
  LOOP
    IF public.transfer_ticket_end(v_id, NULL, 'returned') THEN
      RETURN NEXT v_id;
    END IF;
  END LOOP;
END;
$$;

-- ── Claim ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transfer_ticket_claim(
  p_token_hash text,
  p_user uuid,
  p_email text,
  p_name text
)
RETURNS TABLE (transfer_id uuid, booking_item_id uuid, error text)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  t record;
  r record;
BEGIN
  SELECT * INTO t FROM public.ticket_transfers WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'not_found'; RETURN; END IF;
  IF t.status = 'claimed' THEN RETURN QUERY SELECT t.id, t.booking_item_id, 'already_claimed'; RETURN; END IF;
  IF t.status <> 'pending' THEN RETURN QUERY SELECT t.id, t.booking_item_id, 'no_longer_available'; RETURN; END IF;
  IF lower(p_email) <> t.to_email THEN RETURN QUERY SELECT t.id, t.booking_item_id, 'wrong_account'; RETURN; END IF;
  IF p_user = t.from_user_id THEN RETURN QUERY SELECT t.id, t.booking_item_id, 'own_ticket'; RETURN; END IF;

  IF t.expires_at <= now() THEN
    PERFORM public.transfer_ticket_end(t.id, NULL, 'returned');
    RETURN QUERY SELECT t.id, t.booking_item_id, 'expired'; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(t.booking_item_id::text));

  SELECT bi.transfer_status, b.status AS booking_status, e.status AS event_status, e.transfers_enabled
    INTO r
    FROM public.booking_items bi
    JOIN public.bookings b ON b.id = bi.booking_id
    JOIN public.events e ON e.id = b.event_id
   WHERE bi.id = t.booking_item_id
   FOR UPDATE OF bi;

  IF NOT FOUND OR r.transfer_status IS DISTINCT FROM 'pending' THEN
    RETURN QUERY SELECT t.id, t.booking_item_id, 'no_longer_available'; RETURN; END IF;
  IF r.booking_status <> 'confirmed' OR r.event_status <> 'published' THEN
    RETURN QUERY SELECT t.id, t.booking_item_id, 'no_longer_available'; RETURN; END IF;
  IF NOT r.transfers_enabled THEN
    -- The organiser turned transfers off after it was sent: give it straight back to the sender.
    PERFORM public.transfer_ticket_end(t.id, NULL, 'cancelled');
    RETURN QUERY SELECT t.id, t.booking_item_id, 'transfers_off'; RETURN; END IF;

  UPDATE public.booking_items
     SET holder_user_id = p_user,
         attendee_name = COALESCE(NULLIF(btrim(p_name), ''), t.to_name),
         attendee_email = lower(p_email),
         qr_code = gen_random_uuid()::text,
         transfer_status = NULL,
         transfer_count = transfer_count + 1
   WHERE id = t.booking_item_id;

  UPDATE public.ticket_transfers
     SET status = 'claimed', to_user_id = p_user, claimed_at = now(), ended_at = now()
   WHERE id = t.id;

  RETURN QUERY SELECT t.id, t.booking_item_id, NULL::text;
END;
$$;

-- ── Check-in that knows about transfers ─────────────────────────────────────────────────────
-- Same as record_checkin (088), plus, under the same lock: the ticket's QR must still be the
-- one that was read (p_expected_qr) and it must not be waiting to be claimed. If a send landed
-- between the read and the lock, nothing is inserted and rejected says why.
CREATE OR REPLACE FUNCTION public.record_checkin_v2(
  p_booking_item_id uuid,
  p_group_total int,
  p_qr_token text,
  p_checked_in_by uuid,
  p_expected_qr text
)
RETURNS TABLE (
  id uuid,
  group_index int,
  group_total int,
  checked_in_at timestamptz,
  rejected text
)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_scanned_count int;
  v_item record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_booking_item_id::text));

  SELECT bi.qr_code, bi.transfer_status INTO v_item FROM public.booking_items bi WHERE bi.id = p_booking_item_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::int, NULL::int, NULL::timestamptz, 'not_found'::text; RETURN;
  END IF;
  IF v_item.transfer_status IS NOT NULL OR v_item.qr_code IS DISTINCT FROM p_expected_qr THEN
    RETURN QUERY SELECT NULL::uuid, NULL::int, NULL::int, NULL::timestamptz, 'transferred'::text; RETURN;
  END IF;

  SELECT count(*) INTO v_scanned_count
  FROM public.checkins c
  WHERE c.booking_item_id = p_booking_item_id;

  IF v_scanned_count >= p_group_total THEN
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.checkins (booking_item_id, qr_token, checked_in_by, group_index, group_total)
  VALUES (p_booking_item_id, p_qr_token, p_checked_in_by, v_scanned_count + 1, p_group_total)
  RETURNING checkins.id, checkins.group_index, checkins.group_total, checkins.checked_in_at, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.record_checkin_v2(uuid, int, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_checkin_v2(uuid, int, text, uuid, text) TO service_role;

-- ── The buyer stops seeing a ticket once someone else holds it ──────────────────────────────
-- Same rule as before (rows of the buyer's own bookings) plus: not a row someone else now
-- holds. Every row today has holder_user_id NULL, so nothing changes for existing tickets.
DROP POLICY IF EXISTS "Users can select own booking items" ON public.booking_items;
CREATE POLICY "Users can select own booking items" ON public.booking_items FOR SELECT
USING (
  EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_items.booking_id AND b.user_id = auth.uid())
  AND (booking_items.holder_user_id IS NULL OR booking_items.holder_user_id = auth.uid())
);

REVOKE ALL ON FUNCTION public.transfer_ticket_send(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transfer_ticket_end(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transfer_return_expired(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transfer_ticket_claim(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_ticket_send(uuid, uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_ticket_end(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_return_expired(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_ticket_claim(text, uuid, text, text) TO service_role;

-- ── A buyer can't ask for a refund once a ticket from the order has been sent on ────────────
-- Refunds are whole-order and go back to the buyer's card, so a refund here would cancel the
-- friend's ticket. Only blocks requests made from the browser (auth.uid() set); admin and
-- organiser refunds go through server routes and are unaffected.
-- SECURITY DEFINER: the inserting buyer can't see rows a friend now holds (policy above), and
-- those are exactly the rows this check has to see.
CREATE OR REPLACE FUNCTION public.block_refund_request_after_transfer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.booking_items bi
     WHERE bi.booking_id = NEW.booking_id
       AND (bi.transfer_count > 0 OR bi.transfer_status IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'A ticket from this order has been sent to someone else, so a refund can''t be requested here. Please contact the organiser.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.block_refund_request_after_transfer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refund_request_transfer_guard ON public.refund_requests;
CREATE TRIGGER refund_request_transfer_guard
  BEFORE INSERT ON public.refund_requests
  FOR EACH ROW EXECUTE FUNCTION public.block_refund_request_after_transfer();
