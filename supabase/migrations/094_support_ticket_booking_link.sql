-- DEV-57: let a support ticket reference the booking it's about.
ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS booking_id uuid REFERENCES public.bookings(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_support_tickets_booking_id ON public.support_tickets(booking_id);
