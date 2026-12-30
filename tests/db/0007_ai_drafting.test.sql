-- AI runs, intake analysis, decisions and drafts (0007). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000d001', 'test.sales7a@example.test', '{"full_name":"Test Sales Seven A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000d002', 'test.sales7b@example.test', '{"full_name":"Test Sales Seven B"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d002');

-- Known limits for the test, whatever the live settings are.
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 100000000,
  "drafts_per_proposal_per_day": 2, "analyses_per_proposal_per_day": 10}'::jsonb where key = 'ai_settings';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated;

select pg_temp.act_as('00000000-0000-4000-8000-00000000d001') \gset ignored_
do $$
declare v_id uuid; v_ref text;
begin
  select id, reference into v_id, v_ref from public.create_proposal(true);
  insert into t values ('proposal', v_id::text);
end $$;

-- 1. A blocking finding moves the proposal to "needs information", logged.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_a uuid; v_status text;
begin
  v_a := public.save_analysis(v_p, null, 1, 'Test',
    '[{"id":"G1","kind":"missing","blocking":true,"title":"Project scope is missing"},
      {"id":"V1","kind":"vague","blocking":false,"title":"Goals are vague"}]'::jsonb);
  insert into t values ('analysis', v_a::text);
  select status into v_status from public.proposals where id = v_p;
  if v_status <> 'needs_information' then raise exception 'FAIL: status is %, expected needs_information', v_status; end if;
  if not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.status_changed'
                 and details ->> 'to' = 'needs_information') then
    raise exception 'FAIL: status change not logged';
  end if;
  raise notice 'PASS: a blocking gap moves the proposal to needs information, logged in the same transaction';
end $$;

-- 2. Drafting is refused while a blocking gap is open.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal');
begin
  begin
    perform public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 100000, 1);
    raise exception 'FAIL: draft reserved with a blocking gap open';
  exception when sqlstate 'PX423' then null;
  end;
  raise notice 'PASS: drafting is blocked while a blocking gap is unresolved';
end $$;

-- 3. A decision that doesn't fit the finding is refused; a fitting one resolves it.
do $$
declare v_a uuid := (select v::uuid from t where k = 'analysis'); v_p uuid := (select v::uuid from t where k = 'proposal'); v_status text;
begin
  begin
    perform public.decide_finding(v_a, 'G1', 'use_file', '');
    raise exception 'FAIL: a conflict decision was accepted for a missing-information finding';
  exception when sqlstate '22023' then null;
  end;
  v_status := public.decide_finding(v_a, 'G1', 'accept_gap', 'Client will confirm scope later');
  if v_status <> 'draft' then raise exception 'FAIL: status is % after resolving, expected draft', v_status; end if;
  if not exists (select 1 from public.events where proposal_id = v_p and event_type = 'analysis.decision'
                 and details ->> 'decision' = 'accept_gap') then
    raise exception 'FAIL: decision not logged';
  end if;
  raise notice 'PASS: decisions must fit the finding; resolving the last blocking gap returns the proposal to draft, logged';
end $$;

-- 4. Stale intake revision is refused.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal');
begin
  begin
    perform public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 100000, 99);
    raise exception 'FAIL: reserved against a stale intake revision';
  exception when sqlstate 'PX409' then null;
  end;
  raise notice 'PASS: a call based on an outdated intake is refused';
end $$;

-- 5. Users cannot record what a call cost; only the server can.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_run uuid;
begin
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  insert into t values ('run1', v_run::text);
  begin
    perform public.ai_finish_run(v_run, 'succeeded', 'x', 0, 0, 0, 0, 0, 0, 'end_turn', null, null);
    raise exception 'FAIL: a user finished a run';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.ai_runs set cost_micro_usd = 0 where id = v_run;
    if found then raise exception 'FAIL: a user updated ai_runs'; end if;
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: users cannot record or change the cost of an AI call';
end $$;

reset role;
select public.ai_finish_run((select v::uuid from t where k = 'run1'), 'succeeded', 'claude-sonnet-5-5',
  1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);

-- 6. A finished run saves one draft, once; counts and log are written.
select pg_temp.act_as('00000000-0000-4000-8000-00000000d001') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_run uuid := (select v::uuid from t where k = 'run1');
        v_a uuid := (select v::uuid from t where k = 'analysis'); v_d record;
begin
  select * into v_d from public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}],
       "flags":[{"severity":"review","kind":"number","text":"8"}]},
      {"key":"scope","title":"Scope","blocks":[{"type":"paragraph","text":"Scope"}],"flags":[{"severity":"blocked","kind":"money","text":"$5"}]}]'::jsonb);
  if v_d.number <> 1 then raise exception 'FAIL: first draft numbered %', v_d.number; end if;
  if (select blocked_flags from public.drafts where id = v_d.id) <> 1
     or (select review_flags from public.drafts where id = v_d.id) <> 1 then
    raise exception 'FAIL: flag counts wrong';
  end if;
  begin
    perform public.save_draft(v_p, v_run, v_a, '[{"key":"scope","title":"Scope","blocks":[{"type":"paragraph","text":"Scope"}]}]'::jsonb);
    raise exception 'FAIL: one AI run saved twice';
  exception when insufficient_privilege then null;
  end;
  if not exists (select 1 from public.events where proposal_id = v_p and event_type = 'draft.generated') then
    raise exception 'FAIL: draft not logged';
  end if;
  raise notice 'PASS: one AI run saves exactly one numbered draft, with flag counts, logged';
end $$;

-- 7. Per-proposal daily draft limit (2 in this test).
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal');
begin
  perform public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  begin
    perform public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
    raise exception 'FAIL: third draft today was allowed';
  exception when sqlstate 'PX429' then null;
  end;
  raise notice 'PASS: the per-proposal daily draft limit is enforced';
end $$;

-- 8. Daily spend ceiling counts unfinished reservations.
reset role;
update public.app_settings set value = value || jsonb_build_object('daily_spend_cap_micro_usd',
  public.ai_spent_today_micro_usd() + 50000) where key = 'ai_settings';
select pg_temp.act_as('00000000-0000-4000-8000-00000000d001') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal');
begin
  begin
    perform public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 60000, 1);
    raise exception 'FAIL: call reserved above the daily ceiling';
  exception when sqlstate 'PX402' then null;
  end;
  perform public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 40000, 1);
  raise notice 'PASS: the daily spend ceiling refuses a call that would exceed it';
end $$;

-- 9. Another salesperson sees none of it and can't start a call.
select pg_temp.act_as('00000000-0000-4000-8000-00000000d002') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal');
begin
  if exists (select 1 from public.ai_runs where proposal_id = v_p)
     or exists (select 1 from public.drafts where proposal_id = v_p)
     or exists (select 1 from public.intake_analyses where proposal_id = v_p) then
    raise exception 'FAIL: another salesperson can read AI data';
  end if;
  begin
    perform public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 1000, 1);
    raise exception 'FAIL: another salesperson reserved a call';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another salesperson cannot read AI runs, analyses or drafts, or start a call';
end $$;

reset role;
rollback;
