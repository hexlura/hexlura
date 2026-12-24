-- HX-19, part 2: when an organiser hides the address until booking, the street address,
-- postcode and map pin must not be readable by anyone without a booking, by any route
-- (pages, or the public data API, which can read every column of a public events row).
--
-- How: those values move to event_private_venues, which only the server (service role) can
-- read. The events row keeps NULL in those columns while hide_address is on. The server hands
-- the full address back only to buyers with a confirmed booking, the organiser and admins
-- (lib/venue-private.ts). Unticking "hide" puts the values back on the events row.
--
-- Only events with hide_address = true are touched. Today that is one private test event.

CREATE TABLE IF NOT EXISTS public.event_private_venues (
    event_id uuid PRIMARY KEY
        REFERENCES public.events(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    venue_address text,
    venue_postcode text,
    lat numeric,
    lng numeric,
    venue_lat double precision,
    venue_lng double precision,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.event_private_venues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_private_venues FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.move_hidden_venue()
RETURNS trigger AS $$
DECLARE
    p public.event_private_venues%ROWTYPE;
BEGIN
    IF NEW.hide_address THEN
        -- A write that carries real values (the event form sends the whole address) updates
        -- the private copy. A write that doesn't (status change, toggles) leaves it alone.
        IF NEW.venue_address IS NOT NULL OR NEW.venue_postcode IS NOT NULL
           OR NEW.lat IS NOT NULL OR NEW.lng IS NOT NULL
           OR NEW.venue_lat IS NOT NULL OR NEW.venue_lng IS NOT NULL THEN
            INSERT INTO public.event_private_venues AS v
                (event_id, venue_address, venue_postcode, lat, lng, venue_lat, venue_lng, updated_at)
            VALUES (NEW.id, NEW.venue_address, NEW.venue_postcode, NEW.lat, NEW.lng, NEW.venue_lat, NEW.venue_lng, now())
            ON CONFLICT (event_id) DO UPDATE SET
                venue_address = EXCLUDED.venue_address,
                venue_postcode = EXCLUDED.venue_postcode,
                lat = COALESCE(EXCLUDED.lat, v.lat),
                lng = COALESCE(EXCLUDED.lng, v.lng),
                venue_lat = COALESCE(EXCLUDED.venue_lat, v.venue_lat),
                venue_lng = COALESCE(EXCLUDED.venue_lng, v.venue_lng),
                updated_at = now();
        END IF;
        NEW.venue_address := NULL;
        NEW.venue_postcode := NULL;
        NEW.lat := NULL;
        NEW.lng := NULL;
        NEW.venue_lat := NULL;
        NEW.venue_lng := NULL;
    ELSIF TG_OP = 'UPDATE' AND OLD.hide_address THEN
        -- "Hide" switched off: put the address back where the public page reads it
        SELECT * INTO p FROM public.event_private_venues WHERE event_id = NEW.id;
        IF FOUND THEN
            NEW.venue_address := COALESCE(NEW.venue_address, p.venue_address);
            NEW.venue_postcode := COALESCE(NEW.venue_postcode, p.venue_postcode);
            NEW.lat := COALESCE(NEW.lat, p.lat);
            NEW.lng := COALESCE(NEW.lng, p.lng);
            NEW.venue_lat := COALESCE(NEW.venue_lat, p.venue_lat);
            NEW.venue_lng := COALESCE(NEW.venue_lng, p.venue_lng);
            DELETE FROM public.event_private_venues WHERE event_id = NEW.id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.move_hidden_venue() FROM PUBLIC, anon, authenticated;

-- "zz_" so it runs after the existing BEFORE triggers on events (they run in name order)
DROP TRIGGER IF EXISTS zz_move_hidden_venue ON public.events;
CREATE TRIGGER zz_move_hidden_venue
    BEFORE INSERT OR UPDATE ON public.events
    FOR EACH ROW
    EXECUTE FUNCTION public.move_hidden_venue();

-- Move the events that already hide their address (fires the trigger above)
UPDATE public.events SET hide_address = true WHERE hide_address = true;
