-- 0002_backfill_profiles.sql
-- Accounts created in Supabase Auth before 0001 installed the
-- on_auth_user_created trigger have no profile, so they could never sign in.
-- Create the missing profiles (default role: salesperson). Idempotent.

insert into public.profiles (id, email, full_name)
select
  u.id,
  lower(u.email),
  coalesce(nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(u.email, '@', 1))
from auth.users u
where u.email is not null
  and not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;
