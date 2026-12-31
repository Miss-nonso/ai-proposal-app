-- Fix for 0019: Supabase Auth's admin createUser inserts the user first and writes
-- app_metadata in a second statement (same transaction), so the insert trigger
-- never saw the invite marker and the account started active. This trigger
-- catches that update and makes the account inert until admin_finish_invite().
-- app_metadata can only be written with the service key.
create or replace function public.handle_auth_user_invite_marker()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(new.raw_app_meta_data ->> 'app_invite', '') = 'true'
     and coalesce(old.raw_app_meta_data ->> 'app_invite', '') <> 'true' then
    update public.profiles
       set is_active = false, must_change_password = true, updated_at = now()
     where id = new.id and invited_at is null;
  end if;
  return new;
end;
$$;

create trigger on_auth_user_invite_marker
  after update of raw_app_meta_data on auth.users
  for each row execute function public.handle_auth_user_invite_marker();

revoke all on function public.handle_auth_user_invite_marker() from public, anon, authenticated;
