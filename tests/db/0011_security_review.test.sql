-- Security review fixes (Stage 1). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000b1101', 'test.sales11a@example.test', '{"full_name":"Test Sales Eleven A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000b1102', 'test.sales11b@example.test', '{"full_name":"Test Sales Eleven B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000b1103', 'test.manager11@example.test', '{"full_name":"Test Manager Eleven"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000b1101', '00000000-0000-4000-8000-0000000b1102');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000b1103';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
-- A generous ceiling so earlier spend today doesn't interfere.
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 1000000000}'::jsonb where key = 'ai_settings';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated;

do $$
declare v uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  select id into v from public.create_proposal(true);
  insert into t values ('a1', v::text);
  select id into v from public.create_proposal(true);
  insert into t values ('a2', v::text);
end $$;
reset role;

-- 1. Attachment log entries are built by the database, once, and only by someone who may edit the proposal.
do $$
declare v_att uuid; v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  v_att := public.register_attachment((select v::uuid from t where k = 'a1'), 'brief.txt', 'text/plain', 10, 'supporting');
  begin
    perform public.log_attachment_added(v_att);
    raise exception 'FAIL: logged a file that has not been checked';
  exception when sqlstate '22023' then null;
  end;
  perform set_config('role', 'postgres', true);
  update public.attachments set status = 'read', sha256 = repeat('a', 64) where id = v_att;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1102');
  begin
    perform public.log_attachment_added(v_att);
    raise exception 'FAIL: another salesperson logged an upload on this proposal';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  perform public.log_attachment_added(v_att);
  begin
    perform public.log_attachment_added(v_att);
    raise exception 'FAIL: the same upload was logged twice';
  exception when sqlstate '22023' then null;
  end;
  select count(*) into v_n from public.events
   where event_type = 'attachment.added' and details ->> 'attachment_id' = v_att::text
     and summary = 'brief.txt added (read)' and actor_id = auth.uid();
  if v_n <> 1 then raise exception 'FAIL: expected one attachment log entry, found %', v_n; end if;
  raise notice 'PASS: upload log entries are written by the database once, only for an editor of the proposal';
end $$;
reset role;

-- 2. Unknown sign-in event kinds are refused.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  begin
    perform public.log_auth_event('version.approved');
    raise exception 'FAIL: log_auth_event accepted an arbitrary kind';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'PASS: sign-in logging accepts only sign-in and sign-out';
end $$;
reset role;

-- 3. AI reservations: capped per task, at most two in flight, stale ones stop counting.
do $$
declare v_p uuid := (select v::uuid from t where k = 'a1'); v_r1 uuid; v_r2 uuid; v_before bigint; v_after bigint;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  v_r1 := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 2000000, 1);
  if (select reserved_micro_usd from public.ai_runs where id = v_r1) <> 250000 then
    raise exception 'FAIL: an analysis reservation was not capped at $0.25';
  end if;
  v_r2 := public.ai_reserve_run((select v::uuid from t where k = 'a2'), 'analysis', 'claude-sonnet-5-5', 1000, 1);
  begin
    perform public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 1000, 1);
    raise exception 'FAIL: a third reservation in flight was allowed';
  exception when sqlstate 'PX429' then
    if sqlerrm <> 'busy' then raise; end if;
  end;

  -- Make the first reservation 20 minutes old: it no longer counts, and frees a slot.
  perform set_config('role', 'postgres', true);
  v_before := public.ai_spent_today_micro_usd();
  update public.ai_runs set created_at = greatest(now() - interval '20 minutes', public.business_day_start())
   where id = v_r1;
  v_after := public.ai_spent_today_micro_usd();
  if (select created_at from public.ai_runs where id = v_r1) <= now() - interval '15 minutes' then
    if v_before - v_after <> 250000 then
      raise exception 'FAIL: a stale reservation still counts (before %, after %)', v_before, v_after;
    end if;
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
    perform public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 1000, 1);
    raise notice 'PASS: reservations are capped per task, two at most in flight, and stale ones stop counting';
  else
    -- The business day started less than 15 minutes ago; the stale part can't be shown now.
    raise notice 'PASS: reservations are capped per task and two at most in flight (stale check skipped: business day just started)';
  end if;
end $$;
reset role;

-- 4. A code-only intake check (no AI run) must report blocking gaps.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  begin
    perform public.save_analysis((select v::uuid from t where k = 'a2'), null, 1, 'Looks fine', '[]'::jsonb);
    raise exception 'FAIL: a clean intake check was saved without an AI run';
  exception when sqlstate '22023' then null;
  end;
  perform public.save_analysis((select v::uuid from t where k = 'a2'), null, 1, 'Too thin',
    '[{"id":"G1","kind":"missing","blocking":true,"title":"Project scope is missing"}]'::jsonb);
  raise notice 'PASS: an intake check without an AI run can only report blocking gaps';
end $$;
reset role;

-- 5. save_draft validates every section like a hand edit.
do $$
declare v_p uuid := (select v::uuid from t where k = 'a1'); v_ar uuid; v_a uuid; v_run uuid;
begin
  perform set_config('role', 'postgres', true);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000b1101' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 100000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  begin
    perform public.save_draft(v_p, v_run, v_a,
      '[{"key":"introduction","title":"Introduction","blocks":[{"type":"heading","text":"<script>x</script>"}]}]'::jsonb);
    raise exception 'FAIL: save_draft stored a block type that is not allowed';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.save_draft(v_p, v_run, v_a, '[{"key":"introduction","title":"Introduction","blocks":[]}]'::jsonb);
    raise exception 'FAIL: save_draft stored an empty section';
  exception when sqlstate '22023' then null;
  end;
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  raise notice 'PASS: save_draft refuses sections a hand edit could not save';
end $$;
reset role;

-- 6. Internal helpers can't be called by signed-in users.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  begin
    perform public.latest_draft_id((select v::uuid from t where k = 'a1'));
    raise exception 'FAIL: latest_draft_id callable by a signed-in user';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.unresolved_blocking_count((select v::uuid from t where k = 'a1'));
    raise exception 'FAIL: unresolved_blocking_count callable by a signed-in user';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.latest_analysis_id((select v::uuid from t where k = 'a1'));
    raise exception 'FAIL: latest_analysis_id callable by a signed-in user';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: internal helper functions are not callable by signed-in users';
end $$;
reset role;

-- 7. The rate card is readable by managers and admins only.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1101');
  if exists (select 1 from public.app_settings where key = 'rate_card') then
    raise exception 'FAIL: a salesperson can read the rate card';
  end if;
  if not exists (select 1 from public.app_settings where key = 'business_profile') then
    raise exception 'FAIL: a salesperson can no longer read the business profile';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000b1103');
  if not exists (select 1 from public.app_settings where key = 'rate_card') then
    raise exception 'FAIL: a manager cannot read the rate card';
  end if;
  raise notice 'PASS: the rate card is hidden from salespeople and visible to managers';
end $$;
reset role;

\echo 0011 TESTS PASSED (rolling back test data)
rollback;
