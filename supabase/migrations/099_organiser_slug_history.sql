-- HX-48: when an organiser changes their handle (organiser_profiles.slug), keep the old one so
-- links already shared (/organisers/<old>) redirect to the new page instead of a 404.
-- Same pattern as event_slug_history (migration 070). Additive only: no existing row changes.
-- Handle changes made before this migration have no record, so those old links can't redirect.

CREATE TABLE IF NOT EXISTS public.organiser_slug_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organiser_id uuid NOT NULL REFERENCES public.organiser_profiles(id) ON DELETE CASCADE,
    old_slug text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_organiser_slug_history_old_slug ON public.organiser_slug_history (old_slug);
CREATE INDEX IF NOT EXISTS idx_organiser_slug_history_organiser_id ON public.organiser_slug_history (organiser_id);

ALTER TABLE public.organiser_slug_history ENABLE ROW LEVEL SECURITY;

-- Old handles are public already (they were in shared links); reading them only lets the
-- public page redirect. Nobody writes here except the trigger below.
DROP POLICY IF EXISTS "Anyone can read organiser_slug_history" ON public.organiser_slug_history;
CREATE POLICY "Anyone can read organiser_slug_history"
    ON public.organiser_slug_history FOR SELECT
    TO anon, authenticated
    USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.organiser_slug_history FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_organiser_slug_change()
RETURNS trigger AS $$
BEGIN
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
        -- The new handle is live now, so it must not also redirect somewhere.
        DELETE FROM public.organiser_slug_history WHERE old_slug = NEW.slug;
        IF OLD.slug IS NOT NULL AND OLD.slug <> '' THEN
            -- If another organiser used this handle before, the newest owner wins.
            INSERT INTO public.organiser_slug_history (organiser_id, old_slug)
            VALUES (OLD.id, OLD.slug)
            ON CONFLICT (old_slug) DO UPDATE
                SET organiser_id = EXCLUDED.organiser_id, created_at = now();
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.record_organiser_slug_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_record_organiser_slug_change ON public.organiser_profiles;
CREATE TRIGGER trg_record_organiser_slug_change
    AFTER UPDATE OF slug ON public.organiser_profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.record_organiser_slug_change();
