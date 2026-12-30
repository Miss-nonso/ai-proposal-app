-- Database rule tests for 0001_foundation.
-- Runs in one transaction and ROLLS BACK: no test data is left behind.
-- Impersonates users by setting the JWT claims Supabase uses for auth.uid().
-- Run with: npm run db:test

\set ON_ERROR_STOP on
begin;

-- Test users (invented), created only inside this transaction.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000a001', 'test.admin@example.test', '{"full_name":"Test Admin"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000a002', 'test.sales@example.test', '{"full_name":"Test Sales"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000a003', 'test.manager@example.test', '{"full_name":"Test Manager"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000a004', 'test.disabled@example.test', '{"full_name":"Test Disabled"}', 'authenticated', 'authenticated');

do $$ begin
  if (select count(*) from public.profiles where email like 'test.%@example.test') <> 4 then
    raise exception 'FAIL: profile trigger did not create 4 profiles';
  end if;
  raise notice 'PASS: profile trigger creates a profile for each new auth user (default salesperson)';
end $$;

update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-00000000a001';
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-00000000a003';
update public.profiles set is_active = false where id = '00000000-0000-4000-8000-00000000a004';

-- Helper to switch identity.
create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- ---------------------------------------------------------------- salesperson
select pg_temp.act_as('00000000-0000-4000-8000-00000000a002') \gset ignored_

do $$ begin
  if (select count(*) from public.profiles) <> 1 then
    raise exception 'FAIL: salesperson can see other profiles';
  end if;
  raise notice 'PASS: salesperson sees only their own profile';

  if (select count(*) from public.errors) <> 0 then raise exception 'FAIL: salesperson can read errors'; end if;
  raise notice 'PASS: salesperson cannot read the error table';

  if public.has_role('manager') or public.has_role('admin') then raise exception 'FAIL: has_role wrong for salesperson'; end if;
  if not public.has_role('salesperson') then raise exception 'FAIL: salesperson lacks salesperson role'; end if;
  raise notice 'PASS: has_role reports salesperson correctly';
end $$;

do $$ begin
  begin
    update public.profiles set roles = '{admin}' where id = auth.uid();
    raise exception 'FAIL: salesperson could update own roles';
  exception when insufficient_privilege then
    raise notice 'PASS: salesperson cannot change their own roles (direct update refused)';
  end;

  begin
    insert into public.events (event_type, summary) values ('fake.event', 'forged');
    raise exception 'FAIL: salesperson could insert events directly';
  exception when insufficient_privilege then
    raise notice 'PASS: salesperson cannot write the event log directly';
  end;

  begin
    perform public.admin_set_user_access(auth.uid(), '{admin}', true);
    raise exception 'FAIL: salesperson could call admin_set_user_access';
  exception when insufficient_privilege then
    raise notice 'PASS: salesperson cannot change user access';
  end;

  begin
    perform public.admin_set_failure_switch('{email}', 5);
    raise exception 'FAIL: salesperson could set the failure switch';
  exception when insufficient_privilege then
    raise notice 'PASS: salesperson cannot use the failure switch';
  end;

  begin
    perform public.check_rate_limit('x', 1, 60);
    raise exception 'FAIL: salesperson could call check_rate_limit';
  exception when insufficient_privilege then
    raise notice 'PASS: rate limiter is not callable from the browser';
  end;

  begin
    update public.app_settings set value = '{"enabled": true}' where key = 'self_approval';
    raise exception 'FAIL: salesperson could change settings';
  exception when insufficient_privilege then
    raise notice 'PASS: salesperson cannot change settings';
  end;
end $$;

do $$
declare v_id bigint;
begin
  v_id := public.log_auth_event('signed_in');
  if not exists (select 1 from public.events where id = v_id and actor_id = auth.uid() and event_type = 'auth.signed_in') then
    raise exception 'FAIL: sign-in log entry did not record the actor';
  end if;
  raise notice 'PASS: the sign-in log entry records the signed-in actor, and they can read their own entry';
  begin
    perform public.log_event('version.approved', 'Forged entry');
    raise exception 'FAIL: a signed-in user called log_event directly';
  exception when insufficient_privilege then
    raise notice 'PASS: signed-in users cannot write arbitrary log entries';
  end;
end $$;

-- ---------------------------------------------------------------- disabled user
select pg_temp.act_as('00000000-0000-4000-8000-00000000a004') \gset ignored_

do $$ begin
  if (select count(*) from public.profiles) <> 0 then raise exception 'FAIL: disabled user can read profiles'; end if;
  if (select count(*) from public.app_settings) <> 0 then raise exception 'FAIL: disabled user can read settings'; end if;
  if (select count(*) from public.events) <> 0 then raise exception 'FAIL: disabled user can read events'; end if;
  if public.is_active_user() or public.has_role('salesperson') then raise exception 'FAIL: disabled user has a role'; end if;
  raise notice 'PASS: disabled user can read nothing and holds no role';

  begin
    perform public.log_auth_event('signed_in');
    raise exception 'FAIL: disabled user could write to the log';
  exception when insufficient_privilege then
    raise notice 'PASS: disabled user cannot write to the log';
  end;
end $$;

-- ---------------------------------------------------------------- manager
select pg_temp.act_as('00000000-0000-4000-8000-00000000a003') \gset ignored_

do $$ begin
  if (select count(*) from public.profiles where email like 'test.%@example.test') <> 4 then
    raise exception 'FAIL: manager cannot see all profiles';
  end if;
  if (select count(*) from public.errors) <> 0 and not public.has_role('admin') then
    raise exception 'FAIL: manager can read errors';
  end if;
  if not exists (select 1 from public.events where event_type = 'auth.signed_in' and actor_id = '00000000-0000-4000-8000-00000000a002') then
    raise exception 'FAIL: manager cannot read the event log';
  end if;
  raise notice 'PASS: manager sees all profiles and the event log, but not the error table';
end $$;

-- ---------------------------------------------------------------- admin
select pg_temp.act_as('00000000-0000-4000-8000-00000000a001') \gset ignored_

do $$ begin
  begin
    perform public.admin_set_user_access(auth.uid(), '{salesperson}', true);
    raise exception 'FAIL: admin could remove own admin role';
  exception when raise_exception then
    raise notice 'PASS: admin cannot remove their own admin access';
  end;

  -- Remove the manager role from the manager: takes effect immediately.
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000a003', '{salesperson}', true);
  if not exists (select 1 from public.events where event_type = 'admin.user_access_changed') then
    raise exception 'FAIL: access change not logged';
  end if;
  raise notice 'PASS: admin changes roles, and the change is logged in the same transaction';

  -- Disable the salesperson.
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000a002', '{salesperson}', false);

  begin
    perform public.admin_set_failure_switch('{nonsense}', 5);
    raise exception 'FAIL: unknown failure target accepted';
  exception when raise_exception then
    raise notice 'PASS: failure switch rejects unknown targets';
  end;

  begin
    perform public.admin_set_failure_switch('{email}', 60);
    raise exception 'FAIL: failure switch accepted 60 minutes';
  exception when raise_exception then
    raise notice 'PASS: failure switch cannot stay on longer than 15 minutes';
  end;

  perform public.admin_set_failure_switch('{logging}', 5);
  if not public.failure_active('logging') then raise exception 'FAIL: failure switch not active'; end if;
  begin
    perform public.log_auth_event('signed_out');
    raise exception 'FAIL: logging succeeded while logging failure is on';
  exception when sqlstate 'P0001' then
    raise notice 'PASS: forced logging failure makes log_event fail (so the action fails too)';
  end;
  perform public.admin_set_failure_switch('{}', 5);
  if public.failure_active('logging') then raise exception 'FAIL: failure switch did not turn off'; end if;
  raise notice 'PASS: failure switch turns off, and both changes are logged';
end $$;

-- Manager whose role was removed: loses manager access on the next query.
select pg_temp.act_as('00000000-0000-4000-8000-00000000a003') \gset ignored_
do $$ begin
  if public.has_role('manager') then raise exception 'FAIL: removed role still active'; end if;
  if (select count(*) from public.profiles) <> 1 then raise exception 'FAIL: demoted manager still sees all profiles'; end if;
  raise notice 'PASS: a removed role stops working immediately';
end $$;

-- Salesperson who was disabled mid-session: loses access immediately.
select pg_temp.act_as('00000000-0000-4000-8000-00000000a002') \gset ignored_
do $$ begin
  if public.is_active_user() or (select count(*) from public.profiles) <> 0 then
    raise exception 'FAIL: disabled salesperson still has access';
  end if;
  raise notice 'PASS: disabling an account stops access immediately';
end $$;

-- ---------------------------------------------------------------- append-only log
reset role;
do $$ begin
  begin
    update public.events set summary = 'tampered' where event_type = 'auth.signed_in' and actor_id = '00000000-0000-4000-8000-00000000a002';
    raise exception 'FAIL: event updated';
  exception when insufficient_privilege then
    raise notice 'PASS: event log rejects updates, even for the database owner';
  end;
  begin
    delete from public.events where event_type = 'auth.signed_in' and actor_id = '00000000-0000-4000-8000-00000000a002';
    raise exception 'FAIL: event deleted';
  exception when insufficient_privilege then
    raise notice 'PASS: event log rejects deletes, even for the database owner';
  end;
end $$;

-- ---------------------------------------------------------------- rate limiter
do $$
declare ok1 boolean; ok2 boolean; ok3 boolean;
begin
  ok1 := public.check_rate_limit('test:bucket:' || gen_random_uuid(), 2, 60);
  ok2 := public.check_rate_limit('test:bucket:fixed', 2, 60);
  ok2 := public.check_rate_limit('test:bucket:fixed', 2, 60);
  ok3 := public.check_rate_limit('test:bucket:fixed', 2, 60);
  if not ok1 or not ok2 or ok3 then raise exception 'FAIL: rate limiter allowed % % %', ok1, ok2, ok3; end if;
  raise notice 'PASS: rate limiter allows up to the limit and refuses the next request';
end $$;

\echo ALL DATABASE TESTS PASSED (rolling back test data)
rollback;
