-- Migration: 092_email_list_import_sources
-- Description: DEV-49 — organisers can import a list from their own attendees or
-- followers, not just manual paste/CSV. Both carry implied consent (an existing
-- buyer or follower relationship with the organiser), unlike a manually typed
-- address, so they're recorded as distinct sources rather than silently merged
-- into 'manual'.

ALTER TABLE public.organiser_email_list_entries DROP CONSTRAINT organiser_email_list_entries_source_check;
ALTER TABLE public.organiser_email_list_entries ADD CONSTRAINT organiser_email_list_entries_source_check
  CHECK (source IN ('manual', 'csv', 'attendees', 'followers'));

NOTIFY pgrst, 'reload schema';
