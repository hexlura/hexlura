-- 086: track the ad-hoc per-booking Stripe transfer created in lib/process-payment-success.ts
-- (plain platform charge for an organiser who has a Connect account but isn't using destination
-- charges). That transfer's id was never recorded anywhere, so a later `transfer.reversed` webhook
-- — which only matches against payouts.stripe_transfer_id — could never find it, leaving a reversed
-- booking looking permanently settled.

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS manual_transfer_id text;

CREATE INDEX IF NOT EXISTS idx_bookings_manual_transfer_id
  ON public.bookings (manual_transfer_id)
  WHERE manual_transfer_id IS NOT NULL;
