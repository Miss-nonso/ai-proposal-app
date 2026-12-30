-- Register access, append-only log and failure switch (Checkpoint 1.6). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000a1001', 'test.sales10a@example.test', '{"full_name":"Test Sales Ten A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000a1002', 'test.sales10b@example.test', '{"full_name":"Test Sales Ten B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000a1003', 'test.manager10@example.test', '{"full_name":"Test Manager Ten"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000a1004', 'test.admin10@example.test', '{"full_name":"Test Admin Ten"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000a1001', '00000000-0000-4000-8000-0000000a1002');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000a1003';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000a1004';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated;

-- Two proposals for salesperson A (one with a line item), one for salesperson B.
do $$
declare v uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1001');
  select id into v from public.create_proposal(true);
  insert into t values ('a1', v::text);
  select id into v from public.create_proposal(true);
  insert into t values ('a2', v::text);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1002');
  select id into v from public.create_proposal(true);
  insert into t values ('b1', v::text);
end $$;
reset role;
insert into public.proposal_line_items (proposal_id, position, kind, description, quantity_centi, unit, unit_price_cents, billing, is_optional)
values ((select v::uuid from t where k = 'a1'), 1, 'item', 'Build', 100, 'project', 850000, 'one_off', false),
       ((select v::uuid from t where k = 'a1'), 2, 'item', 'Hosting', 100, 'month', 12000, 'monthly', false);

-- 1. The register shows each user only what they may see.
do $$
declare n integer; items jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1001');
  select count(*) into n from public.register_rows() r where r.id in (select v::uuid from t);
  if n <> 2 then raise exception 'FAIL: salesperson A sees % of the test proposals, expected 2', n; end if;
  if exists (select 1 from public.register_rows() r where r.id = (select v::uuid from t where k = 'b1')) then
    raise exception 'FAIL: salesperson A sees B''s proposal in the register';
  end if;
  select r.items into items from public.register_rows() r where r.id = (select v::uuid from t where k = 'a1');
  if jsonb_array_length(items) <> 2 or items -> 0 ->> 'description' <> 'Build' or (items -> 1 ->> 'unit_price_cents')::bigint <> 12000 then
    raise exception 'FAIL: register line items wrong: %', items;
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1003');
  select count(*) into n from public.register_rows() r where r.id in (select v::uuid from t);
  if n <> 3 then raise exception 'FAIL: manager sees % of the test proposals, expected 3', n; end if;
  raise notice 'PASS: register shows salespeople only their own proposals and managers all of them, with line items';
end $$;
reset role;

-- 2. Disabled users see nothing in the register; anonymous callers can't call it.
update public.profiles set is_active = false where id = '00000000-0000-4000-8000-0000000a1002';
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1002');
  select count(*) into n from public.register_rows();
  if n <> 0 then raise exception 'FAIL: a disabled user sees % register rows', n; end if;
  raise notice 'PASS: a disabled account sees an empty register';
end $$;
reset role;
update public.profiles set is_active = true where id = '00000000-0000-4000-8000-0000000a1002';
set role anon;
do $$
begin
  begin
    perform public.register_rows();
    raise exception 'FAIL: anonymous caller ran register_rows';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the register is not callable without signing in';
end $$;
reset role;

-- 3. The register caps the rows it returns.
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1003');
  select count(*) into n from public.register_rows(1);
  if n <> 1 then raise exception 'FAIL: register_rows(1) returned % rows', n; end if;
  select count(*) into n from public.register_rows(100000);
  if n > 500 then raise exception 'FAIL: register_rows returned more than 500 rows'; end if;
  raise notice 'PASS: register returns at most the requested rows, never more than 500';
end $$;
reset role;

-- 4. The event log refuses changes from an admin account too (and truncate from anyone).
do $$
declare v_id bigint;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1004');
  v_id := public.log_event('test.ten', 'Admin test entry');
  begin
    update public.events set summary = 'changed' where id = v_id;
    raise exception 'FAIL: admin updated the event log';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.events where id = v_id;
    raise exception 'FAIL: admin deleted from the event log';
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  begin
    truncate public.events;
    raise exception 'FAIL: the event log was truncated';
  exception when insufficient_privilege then null;
  end;
  if (select summary from public.events where id = v_id) <> 'Admin test entry' then
    raise exception 'FAIL: the entry changed';
  end if;
  raise notice 'PASS: event log refuses update and delete from an admin, and truncate from the owner';
end $$;
reset role;

-- 5. Forced logging failure aborts a real action: nothing is created and nothing logged.
do $$
declare before_p integer; before_e integer; after_p integer; after_e integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1004');
  perform public.admin_set_failure_switch('{logging}', 5);
  perform set_config('role', 'postgres', true);
  select count(*) into before_p from public.proposals;
  select count(*) into before_e from public.events;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1001');
  begin
    perform public.create_proposal(true);
    raise exception 'FAIL: a proposal was created while logging was forced to fail';
  exception when raise_exception then
    if sqlerrm not like 'Simulated failure: event logging%' then raise; end if;
  end;
  perform set_config('role', 'postgres', true);
  select count(*) into after_p from public.proposals;
  select count(*) into after_e from public.events;
  if after_p <> before_p or after_e <> before_e then
    raise exception 'FAIL: logging failure left changes behind (proposals % -> %, events % -> %)', before_p, after_p, before_e, after_e;
  end if;
  raise notice 'PASS: forced logging failure aborts the action; no proposal and no log row are left';
end $$;
reset role;

-- 6. The switch turns itself off at its expiry time, even if nobody turns it off.
do $$
begin
  update public.app_settings
     set value = jsonb_build_object('targets', '["ai","pdf","approval","logging"]'::jsonb, 'expires_at', now() - interval '1 second')
   where key = 'failure_switch';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1001');
  if public.failure_active('ai') or public.failure_active('pdf') or public.failure_active('approval') or public.failure_active('logging') then
    raise exception 'FAIL: an expired failure switch is still active';
  end if;
  perform public.create_proposal(true);  -- logs normally again
  raise notice 'PASS: an expired failure switch is inactive and actions work again';
end $$;
reset role;

-- 7. A non-admin (manager) can't turn the switch on or off.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000a1003');
  begin
    perform public.admin_set_failure_switch('{ai}', 5);
    raise exception 'FAIL: a manager used the failure switch';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: only an admin can use the failure switch';
end $$;
reset role;

\echo 0010 TESTS PASSED (rolling back test data)
rollback;
