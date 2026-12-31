-- Checkpoint 3.3: account management in the app (DECISIONS rows 34–37).
--
-- * Invites: the server creates the login account with a random temporary
--   password (Auth admin API) and emails it. The new-user trigger makes such an
--   account inactive until admin_finish_invite() records the invite (roles, name,
--   3-day expiry) and logs it. A failure in between leaves an account that can't
--   do anything.
-- * While must_change_password is set, the database treats the account as having
--   no access (has_role and current_active_profile_id), so every policy and
--   function refuses it. Only complete_password_change() works.
-- * Password resets use the app's own one-time token; only its SHA-256 is stored.

alter table public.profiles
  add column must_change_password boolean not null default false,
  add column temp_password_expires_at timestamptz,
  add column invited_at timestamptz,
  add column invited_by uuid references public.profiles (id),
  add column password_changed_at timestamptz;

comment on column public.profiles.must_change_password is
  'Set by an invite. The account has no access (has_role/current_active_profile_id) until the password is changed.';

-- ---------------------------------------------------------------------------
-- "Active" now also means "no password change pending".
-- ---------------------------------------------------------------------------

create or replace function public.current_active_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.id = auth.uid()
    and p.is_active
    and not p.must_change_password
$$;

create or replace function public.has_role(required public.app_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_active
      and not p.must_change_password
      and (required = any (p.roles) or 'admin' = any (p.roles))
  )
$$;

-- Proposals only go to someone who has finished signing up.
create or replace function public.check_reassign_target(p_to uuid)
returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles
                  where id = p_to and is_active and not must_change_password and 'salesperson' = any (roles)) then
    raise exception 'Choose an active salesperson to receive the proposals.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.check_reassign_target(uuid) from public, anon, authenticated;

-- Accounts created by an app invite start inactive with a password change
-- pending. app_metadata can only be set with the service key, never by users.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite boolean := coalesce(new.raw_app_meta_data ->> 'app_invite', '') = 'true';
begin
  insert into public.profiles (id, email, full_name, is_active, must_change_password)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1)),
    not v_invite,
    v_invite
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Sign-in and sign-out are logged for accounts with a password change pending too
-- (log_event refuses them, since they have no access yet).
create or replace function public.log_auth_event(p_kind text)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid() and is_active) then
    raise exception 'Sign in first' using errcode = 'insufficient_privilege';
  end if;
  if p_kind not in ('signed_in', 'signed_out') then
    raise exception 'Unknown sign-in event' using errcode = '22023';
  end if;
  if public.failure_active('logging') then
    raise exception 'Simulated failure: event logging (failure switch is on)' using errcode = 'P0001';
  end if;
  insert into public.events (actor_id, event_type, summary)
  values (auth.uid(), 'auth.' || p_kind, case p_kind when 'signed_in' then 'Signed in' else 'Signed out' end)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.log_auth_event(text) from public, anon;
grant execute on function public.log_auth_event(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Invites
-- ---------------------------------------------------------------------------

create or replace function public.admin_finish_invite(
  p_user_id uuid,
  p_roles public.app_role[],
  p_full_name text,
  p_job_title text
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.profiles;
  v_name text := trim(coalesce(p_full_name, ''));
  v_title text := nullif(trim(coalesce(p_job_title, '')), '');
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can invite users.' using errcode = 'insufficient_privilege';
  end if;
  if p_roles is null or cardinality(p_roles) = 0 then
    raise exception 'Choose at least one role.' using errcode = '22023';
  end if;
  if char_length(v_name) not between 1 and 200 then
    raise exception 'Enter the person''s name (up to 200 characters).' using errcode = '22023';
  end if;
  if v_title is not null and char_length(v_title) > 200 then
    raise exception 'The job title is too long (200 characters at most).' using errcode = '22023';
  end if;

  select * into v from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found.' using errcode = '22023';
  end if;
  if v.invited_at is not null or v.is_active or not v.must_change_password then
    raise exception 'This account was not created by a new invite.' using errcode = 'PX409';
  end if;

  update public.profiles
     set roles = p_roles, full_name = v_name, job_title = v_title, is_active = true,
         invited_at = now(), invited_by = auth.uid(),
         temp_password_expires_at = now() + interval '3 days', updated_at = now()
   where id = p_user_id;

  perform public.log_event(
    'admin.user_invited',
    'Invited ' || v.email,
    jsonb_build_object('user_id', p_user_id, 'roles', p_roles, 'expires_at', now() + interval '3 days'),
    null
  );
end;
$$;

-- Called before the server sets a new temporary password, so a password is only
-- ever replaced on an account that is still waiting for its first sign-in.
create or replace function public.admin_resend_invite(p_user_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.profiles;
  v_sessions integer;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can resend invites.' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found.' using errcode = '22023';
  end if;
  if not v.is_active then
    raise exception 'This account is disabled. Enable it first.' using errcode = 'PX409';
  end if;
  if not v.must_change_password or v.invited_at is null then
    raise exception 'This person has already set their password. Send a reset link instead.' using errcode = 'PX409';
  end if;

  update public.profiles
     set temp_password_expires_at = now() + interval '3 days', updated_at = now()
   where id = p_user_id;
  delete from auth.sessions where user_id = p_user_id;
  get diagnostics v_sessions = row_count;

  perform public.log_event(
    'admin.invite_resent',
    'New temporary password issued to ' || v.email,
    jsonb_build_object('user_id', p_user_id, 'expires_at', now() + interval '3 days', 'sessions_revoked', v_sessions),
    null
  );
end;
$$;

-- After the server changed the signed-in user's password: clears the pending
-- change and signs out the user's other sessions, logged in one transaction.
create or replace function public.complete_password_change()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.profiles;
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_sessions integer;
begin
  select * into v from public.profiles where id = auth.uid() for update;
  if not found or not v.is_active then
    raise exception 'Your account is disabled.' using errcode = 'insufficient_privilege';
  end if;
  if v.must_change_password and v.temp_password_expires_at is not null and v.temp_password_expires_at < now() then
    raise exception 'Your temporary password has expired. Ask an admin to resend your invite.' using errcode = 'PX409';
  end if;

  update public.profiles
     set must_change_password = false, temp_password_expires_at = null,
         password_changed_at = now(), updated_at = now()
   where id = v.id;
  delete from auth.sessions where user_id = v.id and id is distinct from v_session;
  get diagnostics v_sessions = row_count;

  if public.failure_active('logging') then
    raise exception 'Simulated failure: event logging (failure switch is on)' using errcode = 'P0001';
  end if;
  insert into public.events (actor_id, event_type, summary, details)
  values (v.id, 'user.password_changed',
          case when v.must_change_password then 'Changed the temporary password' else 'Changed password' end,
          jsonb_build_object('was_required', v.must_change_password, 'other_sessions_revoked', v_sessions));
end;
$$;

-- ---------------------------------------------------------------------------
-- Password resets
-- ---------------------------------------------------------------------------

create table public.password_resets (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  requested_by  uuid references public.profiles (id),   -- null: the user asked from the sign-in page
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  used_at       timestamptz,
  cancelled_at  timestamptz
);
create index password_resets_user_idx on public.password_resets (user_id, created_at desc);
alter table public.password_resets enable row level security;
-- No policies: only the security-definer functions below touch it.
revoke all on public.password_resets from public, anon, authenticated;
grant all on public.password_resets to service_role;

create or replace function public.issue_password_reset(p_user public.profiles, p_token_hash text, p_by uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_cancelled integer;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid token.' using errcode = '22023';
  end if;
  update public.password_resets set cancelled_at = now()
   where user_id = p_user.id and used_at is null and cancelled_at is null;
  get diagnostics v_cancelled = row_count;
  insert into public.password_resets (user_id, token_hash, requested_by, expires_at)
  values (p_user.id, p_token_hash, p_by, now() + interval '30 minutes');
  if public.failure_active('logging') then
    raise exception 'Simulated failure: event logging (failure switch is on)' using errcode = 'P0001';
  end if;
  insert into public.events (actor_id, event_type, summary, details)
  values (p_by,
          case when p_by is null then 'user.password_reset_requested' else 'admin.password_reset_sent' end,
          'Password reset link for ' || p_user.email,
          jsonb_build_object('user_id', p_user.id, 'earlier_links_cancelled', v_cancelled,
                             'expires_at', now() + interval '30 minutes'));
end;
$$;
revoke all on function public.issue_password_reset(public.profiles, text, uuid) from public, anon, authenticated;

-- From the sign-in page (server, service key). Returns no row when there is no
-- active account for the address; the page shows the same reply either way.
create or replace function public.request_password_reset(p_email text, p_token_hash text)
returns table (user_id uuid, email text, full_name text)
language plpgsql security definer set search_path = '' as $$
declare v public.profiles;
begin
  if auth.uid() is not null then
    raise exception 'Not for signed-in calls.' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.profiles p where p.email = lower(trim(coalesce(p_email, ''))) and p.is_active for update;
  if not found then
    return;
  end if;
  perform public.issue_password_reset(v, p_token_hash, null);
  return query select v.id, v.email, v.full_name;
end;
$$;

create or replace function public.admin_send_password_reset(p_user_id uuid, p_token_hash text)
returns table (email text, full_name text)
language plpgsql security definer set search_path = '' as $$
declare v public.profiles;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can send reset links.' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'User not found.' using errcode = '22023';
  end if;
  if not v.is_active then
    raise exception 'This account is disabled. Enable it first.' using errcode = 'PX409';
  end if;
  perform public.issue_password_reset(v, p_token_hash, auth.uid());
  return query select v.email, v.full_name;
end;
$$;

-- What the reset page shows, without using the link up.
create or replace function public.password_reset_status(p_token_hash text)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  select pr.*, p.is_active into r
    from public.password_resets pr join public.profiles p on p.id = pr.user_id
   where pr.token_hash = p_token_hash;
  if not found then return 'unknown'; end if;
  if r.used_at is not null then return 'used'; end if;
  if r.cancelled_at is not null then return 'replaced'; end if;
  if r.expires_at < now() or not r.is_active then return 'expired'; end if;
  return 'valid';
end;
$$;

-- Uses the link up (one winner under concurrent submits), clears any pending
-- change and signs the account out everywhere, logged in one transaction. The
-- server then sets the new password; if that fails the user asks for a new link.
create or replace function public.use_password_reset(p_token_hash text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  r public.password_resets;
  v public.profiles;
  v_sessions integer;
begin
  if auth.uid() is not null then
    raise exception 'Not for signed-in calls.' using errcode = 'insufficient_privilege';
  end if;
  select * into r from public.password_resets where token_hash = p_token_hash for update;
  if not found or r.used_at is not null or r.cancelled_at is not null or r.expires_at < now() then
    raise exception 'This reset link has expired or was already used. Ask for a new one.' using errcode = 'PX409';
  end if;
  select * into v from public.profiles where id = r.user_id for update;
  if not v.is_active then
    raise exception 'This reset link has expired or was already used. Ask for a new one.' using errcode = 'PX409';
  end if;

  update public.password_resets set used_at = now() where id = r.id;
  update public.profiles
     set must_change_password = false, temp_password_expires_at = null,
         password_changed_at = now(), updated_at = now()
   where id = v.id;
  delete from auth.sessions where user_id = v.id;
  get diagnostics v_sessions = row_count;

  if public.failure_active('logging') then
    raise exception 'Simulated failure: event logging (failure switch is on)' using errcode = 'P0001';
  end if;
  insert into public.events (actor_id, event_type, summary, details)
  values (v.id, 'user.password_reset', 'Password reset with an emailed link',
          jsonb_build_object('reset_id', r.id, 'sent_by_admin', r.requested_by is not null, 'sessions_revoked', v_sessions));
  return v.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.admin_finish_invite(uuid, public.app_role[], text, text) from public, anon;
grant execute on function public.admin_finish_invite(uuid, public.app_role[], text, text) to authenticated;
revoke all on function public.admin_resend_invite(uuid) from public, anon;
grant execute on function public.admin_resend_invite(uuid) to authenticated;
revoke all on function public.complete_password_change() from public, anon;
grant execute on function public.complete_password_change() to authenticated;
revoke all on function public.admin_send_password_reset(uuid, text) from public, anon;
grant execute on function public.admin_send_password_reset(uuid, text) to authenticated;
revoke all on function public.request_password_reset(text, text) from public, anon, authenticated;
grant execute on function public.request_password_reset(text, text) to service_role;
revoke all on function public.password_reset_status(text) from public, anon, authenticated;
grant execute on function public.password_reset_status(text) to service_role;
revoke all on function public.use_password_reset(text) from public, anon, authenticated;
grant execute on function public.use_password_reset(text) to service_role;
