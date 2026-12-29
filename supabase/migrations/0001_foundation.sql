-- 0001_foundation.sql
-- Stage 1 / Checkpoint 1.1: users and roles, settings, append-only event log,
-- error records, rate limits, and the failure switch.
--
-- Security model:
--   * Row-level security is enabled on every table.
--   * The browser only ever holds the user's own session (anon key + JWT).
--   * Every privileged write goes through a SECURITY DEFINER function that
--     checks the caller's active profile and role, and logs in the same transaction.
--   * A disabled profile (is_active = false) loses all access immediately,
--     because every policy and function checks it on every call.
--
-- Applied by scripts/db-migrate.mjs inside a single transaction (no BEGIN/COMMIT here).

-- ---------------------------------------------------------------------------
-- Roles and profiles
-- ---------------------------------------------------------------------------

create type public.app_role as enum ('salesperson', 'manager', 'admin');

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null unique,
  full_name   text not null check (char_length(full_name) between 1 and 200),
  job_title   text check (job_title is null or char_length(job_title) <= 200),
  roles       public.app_role[] not null default array['salesperson']::public.app_role[]
              check (cardinality(roles) >= 1),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.profiles is
  'One row per user. Roles and is_active are changed only by admins (or the service role).';

-- The caller's profile, but only if it is active. NULL otherwise.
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
      and (required = any (p.roles) or 'admin' = any (p.roles))
  )
$$;

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.current_active_profile_id() is not null
$$;

alter table public.profiles enable row level security;

-- Active users can see their own profile. Managers and admins can see everyone
-- (needed to show owners, approvers and preparers).
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    (id = auth.uid() and is_active)
    or public.has_role('manager')
  );

-- No direct inserts, updates or deletes from the API. Accounts are created in
-- the Supabase dashboard (a trigger creates the profile); role changes go
-- through admin_set_user_access().

-- Create a profile automatically when an auth user is created in the dashboard.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- Append-only event log
-- ---------------------------------------------------------------------------

create table public.events (
  id           bigint generated always as identity primary key,
  occurred_at  timestamptz not null default now(),
  actor_id     uuid references public.profiles (id),
  proposal_id  uuid,                      -- foreign key added with the proposals table
  event_type   text not null check (event_type ~ '^[a-z][a-z0-9_.]{2,80}$'),
  summary      text not null check (char_length(summary) between 1 and 500),
  details      jsonb not null default '{}'::jsonb,
  request_id   text check (request_id is null or char_length(request_id) <= 100)
);

create index events_proposal_idx on public.events (proposal_id, occurred_at desc);
create index events_occurred_idx on public.events (occurred_at desc);
create index events_actor_idx on public.events (actor_id, occurred_at desc);

comment on table public.events is
  'Append-only audit log. Updates and deletes are rejected by trigger for every role.';

create or replace function public.prevent_event_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'The event log is append-only; % is not allowed', tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger events_no_update
  before update or delete on public.events
  for each row execute function public.prevent_event_mutation();

create trigger events_no_truncate
  before truncate on public.events
  for each statement execute function public.prevent_event_mutation();

alter table public.events enable row level security;

-- Managers and admins can read the whole log; everyone else reads only their own actions.
-- Proposal-level read access is added with the proposals table.
create policy events_select on public.events
  for select to authenticated
  using (
    public.has_role('manager')
    or (actor_id = auth.uid() and public.is_active_user())
  );

-- No insert policy: rows are written only through log_event() or the
-- transition functions, inside the same transaction as the action.

-- ---------------------------------------------------------------------------
-- Settings (key/value, admin-only writes)
-- ---------------------------------------------------------------------------

create table public.app_settings (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  value       jsonb not null,
  updated_by  uuid references public.profiles (id),
  updated_at  timestamptz not null default now()
);

alter table public.app_settings enable row level security;

create policy app_settings_select on public.app_settings
  for select to authenticated
  using (public.is_active_user());

insert into public.app_settings (key, value) values
  ('test_mode', '{"enabled": true, "allowlist": []}'::jsonb),
  ('failure_switch', '{"targets": [], "expires_at": null}'::jsonb),
  ('self_approval', '{"enabled": false}'::jsonb),
  ('business_timezone', '"Africa/Lagos"'::jsonb);

-- ---------------------------------------------------------------------------
-- Errors (written by the server, readable by admins)
-- ---------------------------------------------------------------------------

create table public.errors (
  reference    text primary key check (reference ~ '^ERR-[A-Z0-9]{6,12}$'),
  occurred_at  timestamptz not null default now(),
  user_id      uuid references public.profiles (id) on delete set null,
  area         text not null check (char_length(area) between 1 and 80),
  message      text not null check (char_length(message) <= 2000),
  details      jsonb not null default '{}'::jsonb,
  request_path text check (request_path is null or char_length(request_path) <= 500),
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles (id) on delete set null
);

create index errors_occurred_idx on public.errors (occurred_at desc);

alter table public.errors enable row level security;

create policy errors_select on public.errors
  for select to authenticated
  using (public.has_role('admin'));

-- Inserts come from the server with the service role (so an error can be
-- recorded even when the user's own session is the problem).

-- ---------------------------------------------------------------------------
-- Rate limits (fixed window, atomic)
-- ---------------------------------------------------------------------------

create table public.rate_limits (
  bucket        text not null check (char_length(bucket) <= 200),
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, window_start)
);

alter table public.rate_limits enable row level security;
-- No policies: only the service role and check_rate_limit() touch this table.

create or replace function public.check_rate_limit(
  p_bucket text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit arguments';
  end if;

  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.rate_limits as r (bucket, window_start, hits)
  values (p_bucket, v_window, 1)
  on conflict (bucket, window_start)
    do update set hits = r.hits + 1
  returning r.hits into v_hits;

  -- Opportunistic clean-up of old windows (cheap, bounded).
  delete from public.rate_limits
  where window_start < now() - interval '2 days'
    and ctid in (
      select ctid from public.rate_limits
      where window_start < now() - interval '2 days'
      limit 100
    );

  return v_hits <= p_limit;
end;
$$;

revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Logging helper (used by the server and by later transition functions)
-- ---------------------------------------------------------------------------

create or replace function public.log_event(
  p_event_type text,
  p_summary text,
  p_details jsonb default '{}'::jsonb,
  p_proposal_id uuid default null,
  p_request_id text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.current_active_profile_id();
  v_id bigint;
begin
  if auth.uid() is not null and v_actor is null then
    raise exception 'Account is disabled or has no profile'
      using errcode = 'insufficient_privilege';
  end if;

  if public.failure_active('logging') then
    raise exception 'Simulated failure: event logging (failure switch is on)'
      using errcode = 'P0001';
  end if;

  insert into public.events (actor_id, proposal_id, event_type, summary, details, request_id)
  values (v_actor, p_proposal_id, p_event_type, p_summary, coalesce(p_details, '{}'::jsonb), p_request_id)
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Failure switch (admin-only, expires by itself)
-- ---------------------------------------------------------------------------

create or replace function public.failure_active(p_target text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select (s.value -> 'targets') ? p_target
         and (s.value ->> 'expires_at') is not null
         and (s.value ->> 'expires_at')::timestamptz > now()
      from public.app_settings s
      where s.key = 'failure_switch'
    ),
    false
  )
$$;

revoke all on function public.log_event(text, text, jsonb, uuid, text) from public, anon;
grant execute on function public.log_event(text, text, jsonb, uuid, text) to authenticated, service_role;

create or replace function public.admin_set_failure_switch(p_targets text[], p_minutes integer default 15)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed constant text[] := array['ai', 'pdf', 'approval', 'logging', 'email', 'webhook'];
  v_value jsonb;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change the failure switch'
      using errcode = 'insufficient_privilege';
  end if;
  if p_targets is null or not (p_targets <@ v_allowed) then
    raise exception 'Unknown failure target';
  end if;
  if p_minutes < 1 or p_minutes > 15 then
    raise exception 'The failure switch can be on for 1 to 15 minutes';
  end if;

  v_value := jsonb_build_object(
    'targets', to_jsonb(p_targets),
    'expires_at', case when cardinality(p_targets) = 0 then null
                       else to_jsonb(now() + make_interval(mins => p_minutes)) end
  );

  -- Log first, while the switch is still in its previous state, so that
  -- turning on "logging" failures does not block its own audit entry.
  insert into public.events (actor_id, event_type, summary, details)
  values (
    auth.uid(),
    'admin.failure_switch',
    case when cardinality(p_targets) = 0 then 'Failure switch turned off'
         else 'Failure switch turned on: ' || array_to_string(p_targets, ', ') end,
    v_value
  );

  update public.app_settings
     set value = v_value, updated_by = auth.uid(), updated_at = now()
   where key = 'failure_switch';

  return v_value;
end;
$$;

revoke all on function public.admin_set_failure_switch(text[], integer) from public, anon;
grant execute on function public.admin_set_failure_switch(text[], integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Admin: change a user's roles or disable/enable them (logged)
-- ---------------------------------------------------------------------------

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

  insert into public.events (actor_id, event_type, summary, details)
  values (
    auth.uid(),
    'admin.user_access_changed',
    'Access changed for ' || v_before.email,
    jsonb_build_object(
      'user_id', p_user_id,
      'before', jsonb_build_object('roles', v_before.roles, 'is_active', v_before.is_active),
      'after', jsonb_build_object('roles', p_roles, 'is_active', p_is_active)
    )
  );
end;
$$;

revoke all on function public.admin_set_user_access(uuid, public.app_role[], boolean) from public, anon;
grant execute on function public.admin_set_user_access(uuid, public.app_role[], boolean) to authenticated;

-- Helper functions are callable by signed-in users (they only reveal the caller's own status).
revoke all on function public.has_role(public.app_role) from public, anon;
grant execute on function public.has_role(public.app_role) to authenticated, service_role;
revoke all on function public.is_active_user() from public, anon;
grant execute on function public.is_active_user() to authenticated, service_role;
revoke all on function public.current_active_profile_id() from public, anon;
grant execute on function public.current_active_profile_id() to authenticated, service_role;
revoke all on function public.failure_active(text) from public, anon;
grant execute on function public.failure_active(text) to authenticated, service_role;

-- Table privileges: read through RLS only; no direct writes from the API roles.
revoke all on public.profiles, public.events, public.app_settings, public.errors, public.rate_limits from anon;
revoke insert, update, delete, truncate on public.profiles, public.events, public.app_settings, public.errors, public.rate_limits from authenticated;
grant select on public.profiles, public.events, public.app_settings, public.errors to authenticated;
