-- AI apps that sign in through Supabase's OAuth server get an ordinary user token with an extra
-- client_id claim. They are meant to use the MCP connector only (which reads with the service role),
-- so that token must not work against the database directly. Website and scanner app sessions have
-- no client_id and are not affected.

-- Stop if a pre-request function is already set: this would silently replace it.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_db_role_setting s
        JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) AS c
        WHERE r.rolname = 'authenticator'
          AND c LIKE 'pgrst.db_pre_request=%'
          AND c <> 'pgrst.db_pre_request=public.block_oauth_clients'
    ) THEN
        RAISE EXCEPTION 'authenticator already has a pgrst.db_pre_request function';
    END IF;
END $$;

-- 1. Data API (tables, views, functions, GraphQL): refuse the whole request.
CREATE OR REPLACE FUNCTION public.block_oauth_clients()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'client_id') IS NOT NULL THEN
        RAISE EXCEPTION 'AI app tokens cannot access the database directly' USING ERRCODE = '42501';
    END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION public.block_oauth_clients() TO anon, authenticated, service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.block_oauth_clients';

-- 2. Storage and Realtime don't run the function above, so add a restrictive row policy too.
DO $$
DECLARE t record;
BEGIN
    FOR t IN
        SELECT schemaname, tablename FROM pg_tables
        WHERE rowsecurity AND (schemaname = 'public' OR (schemaname = 'storage' AND tablename = 'objects'))
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS no_oauth_clients ON %I.%I', t.schemaname, t.tablename);
        EXECUTE format(
            'CREATE POLICY no_oauth_clients ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated '
            || 'USING ((SELECT auth.jwt() ->> ''client_id'') IS NULL) '
            || 'WITH CHECK ((SELECT auth.jwt() ->> ''client_id'') IS NULL)',
            t.schemaname, t.tablename);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';

-- Undo:
--   ALTER ROLE authenticator RESET pgrst.db_pre_request;
--   NOTIFY pgrst, 'reload config';
--   DROP POLICY no_oauth_clients ON <each table>;
--   DROP FUNCTION public.block_oauth_clients();
