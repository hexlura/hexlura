-- DEV-45: organisers can switch the in-app "new booking" and "low stock / sold out" alerts
-- on or off in Settings. Missing keys mean "on". Schema only; no existing rows change.
-- The app tolerates this column being absent (alerts stay on), so it can be applied before
-- or after the deploy.
ALTER TABLE public.organiser_profiles
    ADD COLUMN IF NOT EXISTS notification_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;

NOTIFY pgrst, 'reload schema';
