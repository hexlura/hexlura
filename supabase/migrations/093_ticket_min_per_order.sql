-- Migration: 093_ticket_min_per_order
-- Description: DEV-60 — organisers can set a minimum tickets-per-order alongside
-- the existing max_per_order (e.g. table tickets sold in pairs only).

ALTER TABLE public.ticket_types ADD COLUMN IF NOT EXISTS min_per_order integer NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';
