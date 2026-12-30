-- Disabling an account also signs it out everywhere: its sessions (and, by
-- cascade, refresh tokens) are deleted in the same transaction as the change
-- and its log entry. Access already stopped on the next request because every
-- request checks is_active; this removes the sessions themselves too.
create or replace function public.admin_set_user_access(
  p_user_id uuid,
  p_roles public.app_role[],
  p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.profiles;
  v_sessions integer := 0;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change user access'
      using errcode = 'insufficient_privilege';
  end if;
  if p_roles is null or cardinality(p_roles) = 0 then
    raise exception 'A user needs at least one role';
  end if;
  if p_user_id = auth.uid() and (not p_is_active or not ('admin' = any (p_roles))) then
    raise exception 'You cannot remove your own admin access or disable yourself';
  end if;

  select * into v_before from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found';
  end if;

  update public.profiles
     set roles = p_roles, is_active = p_is_active, updated_at = now()
   where id = p_user_id;

  if not p_is_active then
    delete from auth.sessions where user_id = p_user_id;
    get diagnostics v_sessions = row_count;
  end if;

  insert into public.events (actor_id, event_type, summary, details)
  values (
    auth.uid(),
    'admin.user_access_changed',
    'Access changed for ' || v_before.email
      || case when not p_is_active and v_before.is_active then ' (disabled, signed out everywhere)'
              when p_is_active and not v_before.is_active then ' (re-enabled)'
              else '' end,
    jsonb_build_object(
      'user_id', p_user_id,
      'before', jsonb_build_object('roles', v_before.roles, 'is_active', v_before.is_active),
      'after', jsonb_build_object('roles', p_roles, 'is_active', p_is_active),
      'sessions_revoked', v_sessions
    )
  );
end;
$$;
