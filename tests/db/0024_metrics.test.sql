-- Metrics, time per version, register first-sent date and the baseline setting (0024). Invented data only. Rolls back.
\set ON_ERROR_STOP on
begin;

-- c2401 salesperson A (owner), c2402 salesperson B, c2403 manager, c2404 admin.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2401', 'test.sales24a@example.test', '{"full_name":"Test Sales TwentyFour A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2402', 'test.sales24b@example.test', '{"full_name":"Test Sales TwentyFour B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2403', 'test.manager24@example.test', '{"full_name":"Test Manager TwentyFour"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2404', 'test.admin24@example.test', '{"full_name":"Test Admin TwentyFour"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c2401', '00000000-0000-4000-8000-0000000c2402');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c2403';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c2404';
update public.app_settings set value = '{"enabled": false}' where key = 'self_approval';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 1000000000}'::jsonb where key = 'ai_settings';
update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example"]}' where key = 'test_mode';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function pg_temp.as_server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;
grant execute on function pg_temp.err(text) to authenticated, service_role;
create or replace function pg_temp.h(p_key text) returns text language sql as $$
  select encode(sha256(convert_to('tok24-' || p_key, 'UTF8')), 'hex')
$$;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- A proposal of salesperson A with one version submitted (p_decide: approved by the manager).
-- p_existing: add another version to an existing proposal (its earlier version must be closed first).
create or replace function pg_temp.make_version(p_key text, p_decide boolean default true, p_existing uuid default null)
returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid; v_b uuid; v_v uuid; v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  if p_existing is null then
    select id into v_p from public.create_proposal(false);
    v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
    perform set_config('role', 'postgres', true);
    perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
    update public.proposal_intakes set client_email = 'Client@Invented.example', company_name = 'Invented Metrics Co ' || p_key,
           call_date = public.business_today() - 10
     where proposal_id = v_p;
    update public.proposals set company_name = 'Invented Metrics Co ' || p_key where id = v_p;
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
    v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
    v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
    perform set_config('role', 'postgres', true);
    perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
    update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c2401' and status = 'reserved';
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
    perform public.save_draft(v_p, v_run, v_a,
      '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  else
    v_p := p_existing;
  end if;
  perform set_config('role', 'postgres', true);
  v_n := coalesce((select max(number) from public.proposal_versions where proposal_id = v_p), 0) + 1;
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags, link_token_hash)
  values (v_p, '00000000-0000-4000-8000-0000000c2401', v_n,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || p_key || '.pdf', repeat('ef', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]',
    pg_temp.h(p_key))
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
    perform public.decide_version(v_v, 'approved', '', false);
  end if;
  perform set_config('role', 'postgres', true);
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text)
  on conflict (k) do update set v = excluded.v;
end $$;

create or replace function pg_temp.send(p_key text) returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('ef', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  perform pg_temp.as_server();
  perform public.finish_delivery(r.delivery_id, 'accepted', '250 OK', '');
  perform set_config('role', 'postgres', true);
end $$;

-- A: returned once (v1), then v2 approved and sent. B: in review only.
select pg_temp.make_version('a1', false);
do $$ begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  perform public.record_version_effort((select v::uuid from t where k = 'a1'), 180);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  perform public.decide_version((select v::uuid from t where k = 'a1'), 'changes_requested', 'Shorter, please (invented)', false);
  perform set_config('role', 'postgres', true);
end $$;
select pg_temp.make_version('a2', true, (select v::uuid from t where k = 'a1_p'));
select pg_temp.send('a2');
select pg_temp.make_version('b1', false);
reset role;

-- 1. Recording time: only the submitter, once, within limits, logged; nobody can write the table directly.
do $$
declare v_a2 uuid := (select v::uuid from t where k = 'a2'); v_p uuid := (select v::uuid from t where k = 'a1_p'); v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 60)', v_a2));
  if v_e <> '42501' then raise exception 'FAIL: a manager recorded time for a version they did not submit (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2402');
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 60)', v_a2));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson recorded time (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 2)', v_a2));
  if v_e <> '22023' then raise exception 'FAIL: 2 minutes was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 12001)', v_a2));
  if v_e <> '22023' then raise exception 'FAIL: over 200 hours was accepted (%)', v_e; end if;
  perform public.record_version_effort(v_a2, 90);
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 30)', v_a2));
  if v_e <> 'PX409' then raise exception 'FAIL: time recorded twice for one version (%)', v_e; end if;
  v_e := pg_temp.err(format('insert into public.version_effort (version_id, proposal_id, minutes, recorded_by) values (%L, %L, 60, %L)',
                            (select v from t where k = 'b1'), (select v from t where k = 'b1_p'), '00000000-0000-4000-8000-0000000c2401'));
  if v_e <> '42501' then raise exception 'FAIL: a user wrote the time table directly (%)', v_e; end if;
  if (select count(*) from public.version_effort where proposal_id = v_p) <> 2 then
    raise exception 'FAIL: the owner can''t read their own time answers';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2402');
  if exists (select 1 from public.version_effort where proposal_id = v_p) then
    raise exception 'FAIL: another salesperson can read the time answers';
  end if;

  perform set_config('role', 'postgres', true);
  -- Setup only: age the version (its guard trigger forbids this, so triggers are off for this one statement).
  set local session_replication_role = replica;
  update public.proposal_versions set created_at = now() - interval '2 days' where id = (select v::uuid from t where k = 'b1');
  set local session_replication_role = origin;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 60)', (select v from t where k = 'b1')));
  perform set_config('role', 'postgres', true);
  set local session_replication_role = replica;
  update public.proposal_versions set created_at = now() where id = (select v::uuid from t where k = 'b1');
  set local session_replication_role = origin;
  if v_e <> '22023' then raise exception 'FAIL: time recorded more than a day after submitting (%)', v_e; end if;
  if (select count(*) from public.events where proposal_id = v_p and event_type = 'version.effort_recorded') <> 2 then
    raise exception 'FAIL: recorded time not logged';
  end if;
  raise notice 'PASS: time per version: only the submitter, once, 5 minutes to 200 hours, within a day, logged; table read-only to users';
end $$;
reset role;

-- 2. Metrics facts: managers and admins only; the right numbers; no names; tests and removed handled.
do $$
declare
  v_a uuid := (select v::uuid from t where k = 'a1_p');
  v_b uuid := (select v::uuid from t where k = 'b1_p');
  r record; v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  v_e := pg_temp.err('select * from public.metrics_facts(current_date - 30, current_date)');
  if v_e <> '42501' then raise exception 'FAIL: a salesperson read the metrics (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  v_e := pg_temp.err('select * from public.metrics_facts(current_date, current_date - 1)');
  if v_e <> '22023' then raise exception 'FAIL: a backwards period was accepted (%)', v_e; end if;
  v_e := pg_temp.err('select * from public.metrics_facts(current_date - 900, current_date)');
  if v_e <> '22023' then raise exception 'FAIL: a period over two years was accepted (%)', v_e; end if;

  select * into r from public.metrics_facts(public.business_today() - 30, public.business_today()) f where f.proposal_id = v_a;
  if not found then raise exception 'FAIL: the sent proposal is missing from the metrics'; end if;
  if r.first_sent_on <> public.business_today() or r.call_date <> public.business_today() - 10
     or r.versions_before_send <> 1 or r.effort_minutes <> 270 or r.removed or r.outcome is not null then
    raise exception 'FAIL: wrong facts for the sent proposal: %', row_to_json(r);
  end if;
  select * into r from public.metrics_facts(public.business_today() - 30, public.business_today()) f where f.proposal_id = v_b;
  if not found or r.first_sent_on is not null or r.versions_before_send is not null or r.effort_minutes is not null then
    raise exception 'FAIL: wrong facts for the unsent proposal';
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2404');
  if not exists (select 1 from public.metrics_facts(public.business_today() - 30, public.business_today()) f where f.proposal_id = v_a) then
    raise exception 'FAIL: the admin can''t read the metrics';
  end if;

  perform set_config('role', 'postgres', true);
  if exists (select 1 from pg_proc where proname = 'metrics_facts'
              and (pg_get_function_result(oid) ~* 'company|email|cents|name|reference')) then
    raise exception 'FAIL: metrics facts return names, emails or amounts';
  end if;

  -- A test proposal is left out; a removed one is returned flagged.
  update public.proposals set is_test = true where id = v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  if exists (select 1 from public.metrics_facts(public.business_today() - 30, public.business_today()) f where f.proposal_id = v_b) then
    raise exception 'FAIL: a test proposal is in the metrics';
  end if;
  perform set_config('role', 'postgres', true);
  update public.proposals set is_test = false where id = v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2404');
  perform public.admin_remove_proposal(v_b, 'Created by mistake (invented)');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  if not (select f.removed from public.metrics_facts(public.business_today() - 30, public.business_today()) f where f.proposal_id = v_b) then
    raise exception 'FAIL: a removed proposal is not flagged in the metrics';
  end if;
  -- Outside the period: nothing.
  if exists (select 1 from public.metrics_facts(public.business_today() - 400, public.business_today() - 300) f where f.proposal_id in (v_a, v_b)) then
    raise exception 'FAIL: proposals outside the period are returned';
  end if;
  perform set_config('role', 'postgres', true);
  raise notice 'PASS: metrics facts: managers and admins only; call date, first send, versions before it and time are right; no names or amounts; tests left out; removed flagged; period respected';
end $$;
reset role;

-- 3. Register shows the first-sent time; only for proposals the user can see.
do $$
declare v_a uuid := (select v::uuid from t where k = 'a1_p'); v_sent timestamptz;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  select r.first_sent_at into v_sent from public.register_rows(500) r where r.id = v_a;
  if v_sent is null or v_sent <> (select min(accepted_at) from public.deliveries where proposal_id = v_a) then
    raise exception 'FAIL: register first-sent time is wrong (%)', v_sent;
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2402');
  if exists (select 1 from public.register_rows(500) r where r.id = v_a) then
    raise exception 'FAIL: another salesperson sees the proposal in the register';
  end if;
  perform set_config('role', 'postgres', true);
  raise notice 'PASS: register returns the first-sent time, and still only to people who can see the proposal';
end $$;
reset role;

-- 4. Baseline setting: admin only, validated, logged; reminder settings still validated as before.
do $$
declare v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2403');
  v_e := pg_temp.err($q$select public.admin_update_setting('baseline', '{"hours_per_proposal": 6}')$q$);
  if v_e <> '42501' then raise exception 'FAIL: a manager changed the baseline (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2404');
  v_e := pg_temp.err($q$select public.admin_update_setting('baseline', '{"hours_per_proposal": -1}')$q$);
  if v_e <> '22023' then raise exception 'FAIL: a negative baseline was accepted (%)', v_e; end if;
  v_e := pg_temp.err($q$select public.admin_update_setting('baseline', '{"win_rate_pct": 140}')$q$);
  if v_e <> '22023' then raise exception 'FAIL: a win rate over 100%% was accepted (%)', v_e; end if;
  v_e := pg_temp.err($q$select public.admin_update_setting('baseline', '{"hours_per_proposal": "six"}')$q$);
  if v_e <> '22023' then raise exception 'FAIL: text was accepted as a number (%)', v_e; end if;
  v_e := pg_temp.err($q$select public.admin_update_setting('baseline', '{"secret": 1}')$q$);
  if v_e <> '22023' then raise exception 'FAIL: an unknown baseline field was accepted (%)', v_e; end if;
  perform public.admin_update_setting('baseline', '{"hours_per_proposal": 6.5, "correction_rounds": 3, "days_call_to_send": 9, "proposals_per_month": 12, "win_rate_pct": 25, "note": "Invented test values"}');
  perform public.admin_update_setting('baseline', '{"days_call_to_send": null}');
  if (select value ->> 'hours_per_proposal' from public.app_settings where key = 'baseline') <> '6.5'
     or (select value -> 'days_call_to_send' from public.app_settings where key = 'baseline') <> 'null'::jsonb then
    raise exception 'FAIL: baseline not saved or not cleared';
  end if;
  v_e := pg_temp.err($q$select public.admin_update_setting('approval_reminders', '{"first_after_hours": 0}')$q$);
  if v_e <> '22023' then raise exception 'FAIL: reminder settings are no longer validated (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  if (select value ->> 'win_rate_pct' from public.app_settings where key = 'baseline') <> '25' then
    raise exception 'FAIL: a salesperson can''t read the baseline';
  end if;
  perform set_config('role', 'postgres', true);
  if (select count(*) from public.events where event_type = 'settings.changed' and details ->> 'key' = 'baseline') < 2 then
    raise exception 'FAIL: baseline changes not logged';
  end if;
  raise notice 'PASS: baseline: admin only, numbers 0–10000 (win rate 0–100) or empty, no unknown fields, logged; reminder checks unchanged';
end $$;
reset role;

-- 5. Permanent deletion takes the time answers with the versions.
do $$
declare v_a uuid := (select v::uuid from t where k = 'a1_p');
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2404');
  perform public.admin_remove_proposal(v_a, 'Taken out (invented)');
  perform set_config('role', 'postgres', true);
  update public.proposals set purge_after = now() - interval '1 minute' where id = v_a;
  perform pg_temp.as_server();
  perform public.purge_removed_proposal(v_a);
  perform set_config('role', 'postgres', true);
  if exists (select 1 from public.version_effort where proposal_id = v_a) then
    raise exception 'FAIL: time answers survived permanent deletion';
  end if;
  if (select purged_at from public.proposals where id = v_a) is null then
    raise exception 'FAIL: purge did not finish';
  end if;
  raise notice 'PASS: permanent deletion removes the time answers too';
end $$;
reset role;

-- 6. With logging failing, recording time fails and leaves nothing.
do $$
declare v_b uuid; v_e text;
begin
  perform pg_temp.make_version('c1', false);
  v_b := (select v::uuid from t where k = 'c1');
  update public.app_settings set value = jsonb_build_object('targets', '["logging"]'::jsonb, 'expires_at', now() + interval '10 minutes')
   where key = 'failure_switch';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2401');
  v_e := pg_temp.err(format('select public.record_version_effort(%L, 60)', v_b));
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
  if v_e = 'none' or exists (select 1 from public.version_effort where version_id = v_b) then
    raise exception 'FAIL: time was recorded while logging was failing (%)', v_e;
  end if;
  raise notice 'PASS: with logging failing, recording time fails and leaves nothing';
end $$;
reset role;

rollback;
