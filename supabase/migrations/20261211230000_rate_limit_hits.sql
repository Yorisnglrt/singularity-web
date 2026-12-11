-- Already applied to production as migration `rate_limit_hits`. Do not re-run blindly.
-- Generic sliding-window rate limiter used by API routes (service_role only)
CREATE TABLE IF NOT EXISTS public.rate_limit_hits (
  id bigserial PRIMARY KEY,
  key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_limit_hits_key_created_idx ON public.rate_limit_hits (key, created_at DESC);
ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_hits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limit_hits TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.rate_limit_hits_id_seq TO service_role;

-- Returns true and records a hit if under the limit, false (nothing recorded) if the limit is reached.
CREATE OR REPLACE FUNCTION public.check_rate_limit(p_key text, p_max integer, p_window_seconds integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_key));

  SELECT pg_catalog.count(*) INTO v_count
  FROM public.rate_limit_hits
  WHERE key = p_key
    AND created_at > pg_catalog.now() - (p_window_seconds || ' seconds')::interval;

  IF v_count >= p_max THEN
    RETURN false;
  END IF;

  INSERT INTO public.rate_limit_hits (key) VALUES (p_key);

  -- Opportunistic cleanup of old rows
  IF pg_catalog.random() < 0.02 THEN
    DELETE FROM public.rate_limit_hits WHERE created_at < pg_catalog.now() - interval '1 day';
  END IF;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;
