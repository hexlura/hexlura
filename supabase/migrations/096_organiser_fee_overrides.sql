-- 096: Per-organiser custom fees, set by admins.
--
-- Platform-wide fees stay in platform_settings (booking_fee_percent / _min_pence / _max_pence,
-- order_processing_fee_pence) and remain the default for every organiser. An admin can give one
-- organiser its own booking fee (percent + min + max per ticket, set together) and/or its own
-- order processing fee. A NULL part means "use the platform default".
--
-- Waivers stay where they are (organiser_profiles.booking_fee_exempt / processing_fee_exempt)
-- and always win over a custom fee: checkout's Stripe charge shape (direct charge when both are
-- waived) depends on those flags, so "no fee" is a waiver, never a custom £0 fee.
--
-- Precedence per fee, implemented once in lib/fees.ts resolveFeeConfig():
--   waived -> 0;  custom -> this table;  otherwise -> platform_settings.
--
-- Only the service role reads or writes this table (RLS on, no policies; client grants revoked),
-- so organisers can never see or change their own fee. Past bookings are unaffected: every
-- booking stores the fees it was charged.

CREATE TABLE IF NOT EXISTS public.organiser_fee_overrides (
  organiser_id uuid PRIMARY KEY REFERENCES public.organiser_profiles(id) ON DELETE CASCADE,
  booking_fee_percent numeric(5,2),
  booking_fee_min_pence integer,
  booking_fee_max_pence integer,
  order_processing_fee_pence integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  -- The three booking-fee parts are one setting: all set or all default.
  CONSTRAINT organiser_fee_overrides_booking_all_or_none CHECK (
    (booking_fee_percent IS NULL AND booking_fee_min_pence IS NULL AND booking_fee_max_pence IS NULL)
    OR (booking_fee_percent IS NOT NULL AND booking_fee_min_pence IS NOT NULL AND booking_fee_max_pence IS NOT NULL)
  ),
  -- Same limits as CUSTOM_FEE_LIMITS in lib/fees.ts. A custom booking fee must be able to charge
  -- something (percent > 0 or min > 0); £0 is the waiver.
  CONSTRAINT organiser_fee_overrides_booking_range CHECK (
    booking_fee_percent IS NULL OR (
      booking_fee_percent >= 0 AND booking_fee_percent <= 50
      AND booking_fee_min_pence BETWEEN 0 AND 10000
      AND booking_fee_max_pence BETWEEN 1 AND 10000
      AND booking_fee_min_pence <= booking_fee_max_pence
      AND (booking_fee_percent > 0 OR booking_fee_min_pence > 0)
    )
  ),
  CONSTRAINT organiser_fee_overrides_processing_range CHECK (
    order_processing_fee_pence IS NULL OR order_processing_fee_pence BETWEEN 1 AND 1000
  ),
  -- A row with nothing custom in it is deleted instead.
  CONSTRAINT organiser_fee_overrides_not_empty CHECK (
    booking_fee_percent IS NOT NULL OR order_processing_fee_pence IS NOT NULL
  )
);

ALTER TABLE public.organiser_fee_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organiser_fee_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organiser_fee_overrides TO service_role;

-- Sets one organiser's fees in a single transaction, so the waiver flags and the custom fee can
-- never disagree. Modes per fee: 'default' | 'waived' | 'custom'. Called only from the admin API
-- (service role) after it has checked the caller is an admin; not callable by clients.
CREATE OR REPLACE FUNCTION public.set_organiser_fees(
  p_organiser_id uuid,
  p_booking_mode text,
  p_booking_percent numeric,
  p_booking_min_pence integer,
  p_booking_max_pence integer,
  p_processing_mode text,
  p_processing_pence integer,
  p_actor uuid
) RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF p_booking_mode NOT IN ('default', 'waived', 'custom') OR p_processing_mode NOT IN ('default', 'waived', 'custom') THEN
    RAISE EXCEPTION 'invalid fee mode' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.organiser_profiles WHERE id = p_organiser_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organiser not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.organiser_profiles
  SET booking_fee_exempt = (p_booking_mode = 'waived'),
      processing_fee_exempt = (p_processing_mode = 'waived')
  WHERE id = p_organiser_id;

  IF p_booking_mode = 'custom' OR p_processing_mode = 'custom' THEN
    INSERT INTO public.organiser_fee_overrides AS o (
      organiser_id, booking_fee_percent, booking_fee_min_pence, booking_fee_max_pence,
      order_processing_fee_pence, updated_at, updated_by
    ) VALUES (
      p_organiser_id,
      CASE WHEN p_booking_mode = 'custom' THEN p_booking_percent END,
      CASE WHEN p_booking_mode = 'custom' THEN p_booking_min_pence END,
      CASE WHEN p_booking_mode = 'custom' THEN p_booking_max_pence END,
      CASE WHEN p_processing_mode = 'custom' THEN p_processing_pence END,
      now(), p_actor
    )
    ON CONFLICT (organiser_id) DO UPDATE SET
      booking_fee_percent = EXCLUDED.booking_fee_percent,
      booking_fee_min_pence = EXCLUDED.booking_fee_min_pence,
      booking_fee_max_pence = EXCLUDED.booking_fee_max_pence,
      order_processing_fee_pence = EXCLUDED.order_processing_fee_pence,
      updated_at = EXCLUDED.updated_at,
      updated_by = EXCLUDED.updated_by;
  ELSE
    DELETE FROM public.organiser_fee_overrides WHERE organiser_id = p_organiser_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_organiser_fees(uuid, text, numeric, integer, integer, text, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_organiser_fees(uuid, text, numeric, integer, integer, text, integer, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
