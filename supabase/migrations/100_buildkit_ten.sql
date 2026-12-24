-- Build kit, ten items (Dec 24). Additive only: new nullable/defaulted columns and two new
-- tables. No existing row or column changes, so every current event and booking reads the
-- same as before (hide_address false, no FAQs, no line-up, no source, no link).
--
-- HX-19  events.hide_address, events.venue_area     (address shown only to buyers)
-- HX-20  events.faqs, events.lineup                  (event page sections)
-- HX-51  bookings.heard_from                         ("How did you hear about us?")
-- HX-27  tracking_links + bookings.tracking_link_id  (per-channel links with sales)
-- HX-53  error_events                                (site/server errors for the admin alert)

-- HX-19 -----------------------------------------------------------------------------------
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS hide_address boolean NOT NULL DEFAULT false;
-- What the public sees instead of the street address, e.g. "East London". Blank = city.
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS venue_area text;

-- HX-20 -----------------------------------------------------------------------------------
-- [{ "q": "...", "a": "..." }], at most 20 (checked in the app)
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS faqs jsonb NOT NULL DEFAULT '[]'::jsonb;
-- [{ "name": "...", "time": "22:00", "note": "..." }], at most 30 (checked in the app)
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS lineup jsonb NOT NULL DEFAULT '[]'::jsonb;

-- HX-51 -----------------------------------------------------------------------------------
ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS heard_from text;
ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_heard_from_check;
ALTER TABLE public.bookings ADD CONSTRAINT bookings_heard_from_check CHECK (
    heard_from IS NULL OR heard_from IN
    ('instagram', 'tiktok', 'facebook', 'whatsapp', 'friend', 'google', 'ai_assistant', 'poster', 'organiser', 'other')
);

-- HX-27 -----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tracking_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
    organiser_id uuid NOT NULL REFERENCES public.organiser_profiles(id) ON DELETE CASCADE,
    label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
    code text NOT NULL CHECK (code ~ '^[a-z0-9-]{2,30}$'),
    visits integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (event_id, code)
);
CREATE INDEX IF NOT EXISTS idx_tracking_links_organiser ON public.tracking_links (organiser_id);

-- Only the server (service role) reads and writes these; organiser APIs check access first.
ALTER TABLE public.tracking_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracking_links FROM anon, authenticated;

ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS tracking_link_id uuid
    REFERENCES public.tracking_links(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_bookings_tracking_link ON public.bookings (tracking_link_id)
    WHERE tracking_link_id IS NOT NULL;

-- Atomic visit counter. Service role only: anon and signed-in users cannot call it.
CREATE OR REPLACE FUNCTION public.increment_tracking_link_visit(p_link_id uuid)
RETURNS void AS $$
    UPDATE public.tracking_links SET visits = visits + 1 WHERE id = p_link_id;
$$ LANGUAGE sql SECURITY INVOKER SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.increment_tracking_link_visit(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_tracking_link_visit(uuid) TO service_role;

-- HX-53 -----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.error_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL CHECK (source IN ('client', 'server', 'uptime')),
    message text NOT NULL,
    path text,
    digest text,
    detail text,
    user_agent text
);
CREATE INDEX IF NOT EXISTS idx_error_events_created ON public.error_events (created_at DESC);

ALTER TABLE public.error_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.error_events FROM anon, authenticated;
