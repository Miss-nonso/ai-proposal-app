-- Account management: invites, forced password change, resets (0019). Rolls back.
\set ON_ERROR_STOP on
begin;

-- c1901 admin, c1902 salesperson (existing account), c1903 invitee (created like the app does).
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1901', 'test.admin19@example.test', '{"full_name":"Test Admin Nineteen"}', '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1902', 'test.sales19@example.test', '{"full_name":"Test Sales Nineteen"}', '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1903', 'test.new19@example.test', '{"full_name":"Test New Nineteen"}', '{"app_invite": true}', 'authenticated', 'authenticated');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1901';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';

create or replace function pg_temp.act_as(p_id uuid, p_session uuid default null) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_id, 'role', 'authenticated', 'session_id', p_session)::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;
grant execute on function pg_temp.err(text) to authenticated, service_role;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- 1. Invite: the new account starts with no access; only an admin can finish it.
do $$
declare v public.profiles; v_e text;
begin
  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c1903';
  if v.is_active or not v.must_change_password then
    raise exception 'FAIL: an app-invited account did not start inactive with a change pending (%, %)', v.is_active, v.must_change_password;
  end if;
  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c1902';
  if not v.is_active or v.must_change_password then
    raise exception 'FAIL: a dashboard-created account changed behaviour';
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1902');
  v_e := pg_temp.err($q$select public.admin_finish_invite('00000000-0000-4000-8000-0000000c1903', '{salesperson}', 'New Person', '')$q$);
  if v_e <> '42501' then raise exception 'FAIL: a salesperson finished an invite (%)', v_e; end if;
  if not public.has_role('salesperson') then raise exception 'FAIL: an existing account lost its access'; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1901');
  v_e := pg_temp.err($q$select public.admin_finish_invite('00000000-0000-4000-8000-0000000c1902', '{salesperson}', 'X', '')$q$);
  if v_e <> 'PX409' then raise exception 'FAIL: finish_invite accepted an existing account (%)', v_e; end if;
  v_e := pg_temp.err($q$select public.admin_finish_invite('00000000-0000-4000-8000-0000000c1903', '{}', 'X', '')$q$);
  if v_e <> '22023' then raise exception 'FAIL: invite with no roles (%)', v_e; end if;
  perform public.admin_finish_invite('00000000-0000-4000-8000-0000000c1903', '{salesperson}', '  New Person ', 'Account Lead');
  v_e := pg_temp.err($q$select public.admin_finish_invite('00000000-0000-4000-8000-0000000c1903', '{salesperson}', 'New Person', '')$q$);
  if v_e <> 'PX409' then raise exception 'FAIL: an invite was finished twice (%)', v_e; end if;
  perform set_config('role', 'postgres', true);

  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c1903';
  if not v.is_active or not v.must_change_password or v.full_name <> 'New Person' or v.job_title <> 'Account Lead'
     or v.invited_by <> '00000000-0000-4000-8000-0000000c1901'
     or abs(extract(epoch from v.temp_password_expires_at - (now() + interval '3 days'))) > 5 then
    raise exception 'FAIL: invite not recorded as expected (%)', row_to_json(v);
  end if;
  if not exists (select 1 from public.events where event_type = 'admin.user_invited'
                  and actor_id = '00000000-0000-4000-8000-0000000c1901'
                  and details ->> 'user_id' = '00000000-0000-4000-8000-0000000c1903') then
    raise exception 'FAIL: invite not logged';
  end if;
  raise notice 'PASS: an invited account starts with no access, only an admin finishes the invite (once), with roles, name, 3-day expiry and a log entry; existing accounts are unaffected';
end $$;

-- 2. While a change is pending the account has no access anywhere.
do $$
declare v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1903');
  if public.has_role('salesperson') or public.current_active_profile_id() is not null or public.is_active_user() then
    raise exception 'FAIL: an account with a pending password change has access';
  end if;
  v_e := pg_temp.err('select public.create_proposal(true)');
  if v_e = 'none' then raise exception 'FAIL: an account with a pending change created a proposal'; end if;
  if (select count(*) from public.app_settings) <> 0 then raise exception 'FAIL: pending account can read settings'; end if;
  -- Sign-in and sign-out are still logged.
  perform public.log_auth_event('signed_in');
  -- It can still read its own profile (the app needs the flag to show the password page).
  if not exists (select 1 from public.profiles where id = '00000000-0000-4000-8000-0000000c1903' and must_change_password) then
    raise exception 'FAIL: pending account cannot read its own profile';
  end if;
  perform set_config('role', 'postgres', true);

  -- Proposals can't be reassigned to someone who hasn't finished signing up.
  v_e := pg_temp.err($q$select public.check_reassign_target('00000000-0000-4000-8000-0000000c1903')$q$);
  if v_e <> '22023' then raise exception 'FAIL: reassign target allowed a pending account (%)', v_e; end if;
  if not exists (select 1 from public.events where event_type = 'auth.signed_in' and actor_id = '00000000-0000-4000-8000-0000000c1903') then
    raise exception 'FAIL: sign-in of a pending account not logged';
  end if;
  raise notice 'PASS: a pending account has no roles, no settings, no proposals and cannot receive reassigned proposals, but can read its own profile and its sign-in is logged';
end $$;

-- 3. Resend invite (pending only) signs out the old sessions; the change itself
--    clears the flag and signs out other sessions; an expired temporary password can't be changed.
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-0000000019e1', '00000000-0000-4000-8000-0000000c1903'),
  ('00000000-0000-4000-8000-0000000019e2', '00000000-0000-4000-8000-0000000c1903');
do $$
declare v_e text; v public.profiles;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1902');
  v_e := pg_temp.err($q$select public.admin_resend_invite('00000000-0000-4000-8000-0000000c1903')$q$);
  if v_e <> '42501' then raise exception 'FAIL: salesperson resent an invite (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1901');
  v_e := pg_temp.err($q$select public.admin_resend_invite('00000000-0000-4000-8000-0000000c1902')$q$);
  if v_e <> 'PX409' then raise exception 'FAIL: resend accepted an account that already has its password (%)', v_e; end if;
  perform public.admin_resend_invite('00000000-0000-4000-8000-0000000c1903');
  perform set_config('role', 'postgres', true);
  if exists (select 1 from auth.sessions where user_id = '00000000-0000-4000-8000-0000000c1903') then
    raise exception 'FAIL: resend left old sessions';
  end if;
  if not exists (select 1 from public.events where event_type = 'admin.invite_resent' and (details ->> 'sessions_revoked')::int = 2) then
    raise exception 'FAIL: resend not logged with the session count';
  end if;

  -- Expired temporary password.
  update public.profiles set temp_password_expires_at = now() - interval '1 minute' where id = '00000000-0000-4000-8000-0000000c1903';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1903');
  v_e := pg_temp.err('select public.complete_password_change()');
  if v_e <> 'PX409' then raise exception 'FAIL: expired temporary password accepted (%)', v_e; end if;
  perform set_config('role', 'postgres', true);
  update public.profiles set temp_password_expires_at = now() + interval '1 day' where id = '00000000-0000-4000-8000-0000000c1903';

  insert into auth.sessions (id, user_id) values
    ('00000000-0000-4000-8000-0000000019e3', '00000000-0000-4000-8000-0000000c1903'),
    ('00000000-0000-4000-8000-0000000019e4', '00000000-0000-4000-8000-0000000c1903');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1903', '00000000-0000-4000-8000-0000000019e3');
  perform public.complete_password_change();
  if not public.has_role('salesperson') then raise exception 'FAIL: access not granted after the change'; end if;
  perform set_config('role', 'postgres', true);

  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c1903';
  if v.must_change_password or v.temp_password_expires_at is not null or v.password_changed_at is null then
    raise exception 'FAIL: change not recorded (%)', row_to_json(v);
  end if;
  if (select array_agg(id::text) from auth.sessions where user_id = '00000000-0000-4000-8000-0000000c1903')
     <> array['00000000-0000-4000-8000-0000000019e3'] then
    raise exception 'FAIL: other sessions not signed out, or the current one was';
  end if;
  if not exists (select 1 from public.events where event_type = 'user.password_changed'
                  and actor_id = '00000000-0000-4000-8000-0000000c1903'
                  and (details ->> 'was_required')::boolean and (details ->> 'other_sessions_revoked')::int = 1) then
    raise exception 'FAIL: password change not logged';
  end if;
  raise notice 'PASS: resend only works before the first change and signs out old sessions; an expired temporary password is refused; the change grants access, signs out other sessions only, and is logged';
end $$;

-- 4. Resets: no answer for unknown or disabled addresses; one live link per user;
--    single use; 30 minutes; signs out everywhere.
do $$
declare v_e text; v_n bigint; r record; v_uid uuid;
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_n := (select count(*) from public.events);
  if exists (select 1 from public.request_password_reset('nobody19@example.test', repeat('a', 64))) then
    raise exception 'FAIL: reset issued for an unknown address';
  end if;
  if (select count(*) from public.events) <> v_n then raise exception 'FAIL: unknown address left a log entry'; end if;

  select * into r from public.request_password_reset('  TEST.Sales19@example.test ', repeat('b', 64));
  if r.user_id <> '00000000-0000-4000-8000-0000000c1902' then raise exception 'FAIL: reset not issued (case/space)'; end if;
  perform public.request_password_reset('test.sales19@example.test', repeat('c', 64));
  if public.password_reset_status(repeat('b', 64)) <> 'replaced' or public.password_reset_status(repeat('c', 64)) <> 'valid'
     or public.password_reset_status(repeat('d', 64)) <> 'unknown' then
    raise exception 'FAIL: statuses (%, %)', public.password_reset_status(repeat('b', 64)), public.password_reset_status(repeat('c', 64));
  end if;
  v_e := pg_temp.err(format('select public.use_password_reset(%L)', repeat('b', 64)));
  if v_e <> 'PX409' then raise exception 'FAIL: a replaced link worked (%)', v_e; end if;
  perform set_config('role', 'postgres', true);
  if abs(extract(epoch from (select expires_at from public.password_resets where token_hash = repeat('c', 64)) - (now() + interval '30 minutes'))) > 5 then
    raise exception 'FAIL: reset link does not last 30 minutes';
  end if;

  insert into auth.sessions (id, user_id) values
    ('00000000-0000-4000-8000-0000000019e5', '00000000-0000-4000-8000-0000000c1902'),
    ('00000000-0000-4000-8000-0000000019e6', '00000000-0000-4000-8000-0000000c1902');
  perform set_config('role', 'service_role', true);
  v_uid := public.use_password_reset(repeat('c', 64));
  if v_uid <> '00000000-0000-4000-8000-0000000c1902' then raise exception 'FAIL: use returned the wrong user'; end if;
  v_e := pg_temp.err(format('select public.use_password_reset(%L)', repeat('c', 64)));
  if v_e <> 'PX409' then raise exception 'FAIL: a reset link worked twice (%)', v_e; end if;
  if public.password_reset_status(repeat('c', 64)) <> 'used' then raise exception 'FAIL: used status'; end if;
  perform set_config('role', 'postgres', true);
  if exists (select 1 from auth.sessions where user_id = '00000000-0000-4000-8000-0000000c1902') then
    raise exception 'FAIL: reset left sessions';
  end if;
  if not exists (select 1 from public.events where event_type = 'user.password_reset' and actor_id = '00000000-0000-4000-8000-0000000c1902')
     or not exists (select 1 from public.events where event_type = 'user.password_reset_requested'
                     and (details ->> 'earlier_links_cancelled')::int = 1) then
    raise exception 'FAIL: reset not logged';
  end if;

  -- Expired link.
  perform set_config('role', 'service_role', true);
  perform public.request_password_reset('test.sales19@example.test', repeat('e', 64));
  perform set_config('role', 'postgres', true);
  update public.password_resets set expires_at = now() - interval '1 second' where token_hash = repeat('e', 64);
  perform set_config('role', 'service_role', true);
  if public.password_reset_status(repeat('e', 64)) <> 'expired' then raise exception 'FAIL: expired status'; end if;
  v_e := pg_temp.err(format('select public.use_password_reset(%L)', repeat('e', 64)));
  if v_e <> 'PX409' then raise exception 'FAIL: an expired link worked (%)', v_e; end if;

  -- Disabled account: nothing issued.
  perform set_config('role', 'postgres', true);
  update public.profiles set is_active = false where id = '00000000-0000-4000-8000-0000000c1902';
  perform set_config('role', 'service_role', true);
  if exists (select 1 from public.request_password_reset('test.sales19@example.test', repeat('f', 64))) then
    raise exception 'FAIL: reset issued to a disabled account';
  end if;
  perform set_config('role', 'postgres', true);
  update public.profiles set is_active = true where id = '00000000-0000-4000-8000-0000000c1902';
  raise notice 'PASS: resets give no answer for unknown or disabled addresses, keep one live link per user for 30 minutes, work once, sign out everywhere and are logged';
end $$;

-- 5. Admin reset links, a reset clears a pending change, and privileges.
do $$
declare v_e text; r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1902');
  v_e := pg_temp.err(format('select public.admin_send_password_reset(%L, %L)', '00000000-0000-4000-8000-0000000c1901', repeat('1', 64)));
  if v_e <> '42501' then raise exception 'FAIL: a salesperson sent a reset link (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.request_password_reset(%L, %L)', 'test.admin19@example.test', repeat('2', 64)));
  if v_e <> '42501' then raise exception 'FAIL: authenticated can call request_password_reset (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.use_password_reset(%L)', repeat('2', 64)));
  if v_e <> '42501' then raise exception 'FAIL: authenticated can call use_password_reset (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.password_reset_status(%L)', repeat('2', 64)));
  if v_e <> '42501' then raise exception 'FAIL: authenticated can call password_reset_status (%)', v_e; end if;
  v_e := pg_temp.err('select count(*) from public.password_resets');
  if v_e <> '42501' then raise exception 'FAIL: authenticated can read password_resets (%)', v_e; end if;
  perform set_config('role', 'postgres', true);

  -- A pending invitee who forgot the temporary password can use a reset instead.
  update public.profiles set must_change_password = true, temp_password_expires_at = now() + interval '1 day'
   where id = '00000000-0000-4000-8000-0000000c1903';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1901');
  select * into r from public.admin_send_password_reset('00000000-0000-4000-8000-0000000c1903', repeat('3', 64));
  if r.email <> 'test.new19@example.test' then raise exception 'FAIL: admin reset returned %', r.email; end if;
  perform set_config('role', 'postgres', true);
  if not exists (select 1 from public.events where event_type = 'admin.password_reset_sent'
                  and actor_id = '00000000-0000-4000-8000-0000000c1901') then
    raise exception 'FAIL: admin reset not logged';
  end if;
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.use_password_reset(repeat('3', 64));
  perform set_config('role', 'postgres', true);
  if (select must_change_password from public.profiles where id = '00000000-0000-4000-8000-0000000c1903') then
    raise exception 'FAIL: a reset left the pending change';
  end if;

  if has_function_privilege('anon', 'public.admin_finish_invite(uuid, public.app_role[], text, text)', 'execute')
     or has_function_privilege('anon', 'public.complete_password_change()', 'execute')
     or has_function_privilege('authenticated', 'public.issue_password_reset(public.profiles, text, uuid)', 'execute') then
    raise exception 'FAIL: privileges too wide';
  end if;
  raise notice 'PASS: only admins send reset links; reset functions and the token table are closed to signed-in users; a reset clears a pending change';
end $$;

rollback;
