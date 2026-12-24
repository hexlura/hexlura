-- 097: Linked tickets ("Child Entry").
--
-- A ticket type can be set so buyers may add it only together with chosen ticket types of the same
-- event (e.g. a free child ticket with Gold, Silver or Premium). The limit per order is
-- (unlocking tickets in the order) x per_linked_ticket, enforced in /api/checkout/create-intent
-- via lib/linked-tickets.ts.
--
-- Additive only: both columns are NULL for every existing ticket type, and NULL means an ordinary
-- ticket, exactly as before. No existing row, booking or policy changes.

ALTER TABLE public.ticket_types
  ADD COLUMN IF NOT EXISTS requires_ticket_type_ids uuid[] NULL,
  ADD COLUMN IF NOT EXISTS per_linked_ticket integer NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ticket_types_per_linked_ticket_range'
  ) THEN
    ALTER TABLE public.ticket_types
      ADD CONSTRAINT ticket_types_per_linked_ticket_range
      CHECK (per_linked_ticket IS NULL OR (per_linked_ticket BETWEEN 1 AND 10));
  END IF;
END $$;

COMMENT ON COLUMN public.ticket_types.requires_ticket_type_ids IS
  'Ticket types (same event) that unlock this one. NULL/empty = ordinary ticket.';
COMMENT ON COLUMN public.ticket_types.per_linked_ticket IS
  'How many of this ticket each unlocking ticket allows. NULL = 1.';

NOTIFY pgrst, 'reload schema';
