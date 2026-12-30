-- Disabling an account signs it out everywhere (0006). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000c001', 'test.admin6@example.test', '{"full_name":"Test Admin Six"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000c002', 'test.sales6@example.test', '{"full_name":"Test Sales Six"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-00000000c001';

-- Two signed-in devices for the salesperson.
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000c002'),
  ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-00000000c002');

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

select pg_temp.act_as('00000000-0000-4000-8000-00000000c001') \gset ignored_

do $$ begin
  -- A role change on an active account leaves sessions alone.
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000c002', '{salesperson,manager}', true);
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000c002', '{salesperson}', true);
end $$;

reset role;
do $$ begin
  if (select count(*) from auth.sessions where user_id = '00000000-0000-4000-8000-00000000c002') <> 2 then
    raise exception 'FAIL: a role change on an active account removed sessions';
  end if;
  raise notice 'PASS: changing roles of an active account keeps them signed in';
end $$;

select pg_temp.act_as('00000000-0000-4000-8000-00000000c001') \gset ignored_
do $$ begin
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000c002', '{salesperson}', false);
end $$;

reset role;
do $$
declare e record;
begin
  if (select count(*) from auth.sessions where user_id = '00000000-0000-4000-8000-00000000c002') <> 0 then
    raise exception 'FAIL: sessions survived disabling';
  end if;
  select * into e from public.events
   where event_type = 'admin.user_access_changed' and details ->> 'user_id' = '00000000-0000-4000-8000-00000000c002'
   order by id desc limit 1;
  if e.summary not like '%disabled, signed out everywhere%' or (e.details ->> 'sessions_revoked')::int <> 2 then
    raise exception 'FAIL: disable not logged with revoked session count (%, %)', e.summary, e.details;
  end if;
  raise notice 'PASS: disabling an account deletes all its sessions and logs how many, in the same transaction';
end $$;

select pg_temp.act_as('00000000-0000-4000-8000-00000000c001') \gset ignored_
do $$ begin
  perform public.admin_set_user_access('00000000-0000-4000-8000-00000000c002', '{salesperson}', true);
end $$;
reset role;
do $$ begin
  if not (select is_active from public.profiles where id = '00000000-0000-4000-8000-00000000c002') then
    raise exception 'FAIL: re-enable did not work';
  end if;
  if not exists (select 1 from public.events where summary like '%(re-enabled)%'
                  and details ->> 'user_id' = '00000000-0000-4000-8000-00000000c002') then
    raise exception 'FAIL: re-enable not logged';
  end if;
  raise notice 'PASS: re-enabling is logged (the person signs in again)';
end $$;

rollback;
