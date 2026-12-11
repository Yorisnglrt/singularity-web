-- Already applied to production as migrations
-- `public_profiles_view_and_admin_read` and `lock_down_profiles_read`. Do not re-run blindly.

-- 1) Public view with only non-sensitive columns (runs with owner rights, so it works after profiles is locked down)
CREATE OR REPLACE VIEW public.public_profiles AS
SELECT p.id, p.display_name, p.avatar_url, p.bio, p.favorite_producer, p.favorite_track,
       p.favorite_subgenre, p.favorite_venue, p.favorite_festival, p.city, p.points,
       p.created_at, p.is_admin
FROM public.profiles p;
GRANT SELECT ON public.public_profiles TO anon, authenticated, service_role;

-- 2) Admin check without RLS recursion
CREATE OR REPLACE FUNCTION public.current_user_is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT COALESCE((SELECT is_admin FROM public.profiles WHERE id = auth.uid()), false) $$;
REVOKE ALL ON FUNCTION public.current_user_is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_is_admin() TO authenticated, service_role;

-- 3) Admins may read all profiles (scanner, payments)
DROP POLICY IF EXISTS "Admins can read all profiles" ON public.profiles;
CREATE POLICY "Admins can read all profiles" ON public.profiles
  FOR SELECT TO authenticated USING (public.current_user_is_admin());

-- 4) Close public read of the profiles table (emails, qr_token, member codes, consents)
DROP POLICY IF EXISTS "Enable read access for all users" ON public.profiles;
DROP POLICY IF EXISTS "Public Read Minimal Profiles" ON public.profiles;
-- Any authenticated user could insert a profile row with an arbitrary id; keep only the own-id policy
DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.profiles;
