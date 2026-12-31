-- Outcomes, follow-up and reassignment (0018). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1801', 'test.sales18a@example.test', '{"full_name":"Test Sales Eighteen A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1802', 'test.sales18b@example.test', '{"full_name":"Test Sales Eighteen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1803', 'test.manager18@example.test', '{"full_name":"Test Manager Eighteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1804', 'test.admin18@example.test', '{"full_name":"Test Admin Eighteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1805', 'test.manager18b@example.test', '{"full_name":"Test Manager Eighteen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1806', 'test.sales18c@example.test', '{"full_name":"Test Sales Eighteen C"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1801', '00000000-0000-4000-8000-0000000c1802', '00000000-0000-4000-8000-0000000c1806');
update public.profiles set is_active = false where id = '00000000-0000-4000-8000-0000000c1806';
update public.profiles set roles = '{manager}' where id in ('00000000-0000-4000-8000-0000000c1803', '00000000-0000-4000-8000-0000000c1805');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1804';
update public.app_settings set value = '{"enabled": false}' where key = 'self_approval';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 1000000000}'::jsonb where key = 'ai_settings';
update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example"]}' where key = 'test_mode';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- An approved version owned by salesperson A, sent to client@invented.example.
create or replace function pg_temp.make_approved(p_key text, p_valid_until date default null, p_decide boolean default true) returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid; v_b uuid; v_v uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1801' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags, link_token_hash)
  values (v_p, '00000000-0000-4000-8000-0000000c1801', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]',
    encode(sha256(convert_to('tok-' || p_key, 'UTF8')), 'hex'))
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1803');
    perform public.decide_version(v_v, 'approved', '', false);
  end if;
  if p_valid_until is not null then
    perform set_config('role', 'postgres', true);
    alter table public.proposal_versions disable trigger proposal_versions_protect;
    update public.proposal_versions set valid_until = p_valid_until where id = v_v;
    alter table public.proposal_versions enable trigger proposal_versions_protect;
  end if;
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text);
end $$;


create or replace function pg_temp.as_system() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'postgres', true);
end $$;
create or replace function pg_temp.h(p_key text) returns text language sql as $$
  select encode(sha256(convert_to('tok-' || p_key, 'UTF8')), 'hex')
$$;
create or replace function pg_temp.as_server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
end $$;
create or replace function pg_temp.send(p_key text, p_outcome text) returns uuid language plpgsql as $$
declare r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  perform pg_temp.as_server();
  perform public.finish_delivery(r.delivery_id, p_outcome, case when p_outcome = 'accepted' then '250 OK' else '' end,
                                 case when p_outcome = 'accepted' then '' else 'test' end);
  perform set_config('role', 'postgres', true);
  insert into t values (p_key || '_d', r.delivery_id::text) on conflict (k) do update set v = excluded.v;
  return r.delivery_id;
end $$;


create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;

select pg_temp.make_approved('a');
select pg_temp.make_approved('b');
select pg_temp.make_approved('c');
reset role;

-- 1. Before the send there is no outcome or follow-up; afterwards only the owner or a manager records one.
do $$
declare v_p uuid := (select v::uuid from t where k = 'a_p'); v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, null, %L)', v_p, 'won', ''));
  if v_e <> 'PX409' then raise exception 'FAIL: outcome on an unsent proposal (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_follow_up(%L, public.business_today() + 1)', v_p));
  if v_e <> 'PX409' then raise exception 'FAIL: follow-up on an unsent proposal (%)', v_e; end if;
  perform pg_temp.send('a', 'accepted');
  perform pg_temp.send('b', 'accepted');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1802');
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, null, %L)', v_p, 'won', ''));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson recorded an outcome (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, null, %L)', v_p, 'no_response', ''));
  if v_e <> '22023' then raise exception 'FAIL: no response without a reason (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, %L, %L)', v_p, 'lost', 'went_quiet', ''));
  if v_e <> '22023' then raise exception 'FAIL: lost with a no-response reason (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, %L, %L)', v_p, 'lost', 'other', ''));
  if v_e <> '22023' then raise exception 'FAIL: other without a note (%)', v_e; end if;
  perform public.set_outcome(v_p, 'no_response', 'went_quiet', '');
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, %L, %L)', v_p, 'no_response', 'went_quiet', ''));
  if v_e <> '22023' then raise exception 'FAIL: an unchanged outcome was saved (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_follow_up(%L, public.business_today() - 1)', v_p));
  if v_e <> '22023' then raise exception 'FAIL: follow-up in the past (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_follow_up(%L, public.business_today() + 366)', v_p));
  if v_e <> '22023' then raise exception 'FAIL: follow-up more than a year ahead (%)', v_e; end if;
  perform public.set_follow_up(v_p, public.business_today() + 7);
  perform pg_temp.as_system();
  if (select outcome || '/' || outcome_reason || '/' || follow_up_on::text from public.proposals where id = v_p)
     <> 'no_response/went_quiet/' || (public.business_today() + 7)::text then
    raise exception 'FAIL: outcome or follow-up not saved';
  end if;
  if not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.outcome_set'
                  and summary like '%No response (went quiet)%')
     or not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.follow_up_set') then
    raise exception 'FAIL: outcome or follow-up not logged';
  end if;
  if (select status from public.proposals where id = v_p) <> 'accepted_by_provider' then
    raise exception 'FAIL: the outcome changed the delivery status';
  end if;
  raise notice 'PASS: outcome and follow-up only on a sent proposal, by the owner or a manager, with valid reasons and dates, logged';
end $$;
reset role;

-- 2. Changing an outcome logs the previous one; Won or Lost ends the follow-up.
do $$
declare v_p uuid := (select v::uuid from t where k = 'a_p'); v_e text; d jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1803');
  perform public.set_outcome(v_p, 'won', 'price', 'Signed after a call');
  perform pg_temp.as_system();
  if (select outcome is distinct from 'won' or outcome_reason is not null or follow_up_on is not null
             or outcome_by <> '00000000-0000-4000-8000-0000000c1803'
        from public.proposals where id = v_p) then
    raise exception 'FAIL: won not saved, reason kept, or follow-up not cleared';
  end if;
  select details into d from public.events where proposal_id = v_p and event_type = 'proposal.outcome_changed' order by id desc limit 1;
  if d is null or d -> 'previous' ->> 'outcome' <> 'no_response' or d -> 'previous' ->> 'reason' <> 'went_quiet'
     or (d ->> 'follow_up_cleared')::boolean is not true then
    raise exception 'FAIL: change not logged with the previous values %', d;
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  v_e := pg_temp.err(format('select public.set_follow_up(%L, public.business_today() + 2)', v_p));
  if v_e <> 'PX409' then raise exception 'FAIL: follow-up set on a won proposal (%)', v_e; end if;
  perform public.set_outcome(v_p, 'lost', 'other', 'Went in-house');
  perform pg_temp.as_system();
  if (select outcome_reason <> 'other' or outcome_note <> 'Went in-house' from public.proposals where id = v_p) then
    raise exception 'FAIL: lost with other and a note not saved';
  end if;
  raise notice 'PASS: an outcome can be changed by the owner or a manager, logged with the previous values; Won or Lost clears the follow-up';
end $$;
reset role;

-- 3. Follow-up reminders: owner on the day (once), managers 3 days later (once); managers on the day if the owner is disabled.
do $$
declare v_b uuid := (select v::uuid from t where k = 'b_p'); v_c uuid := (select v::uuid from t where k = 'c_p'); v_n integer; v_m integer;
begin
  perform pg_temp.as_system();
  update public.proposals set follow_up_on = public.business_today() - 1 where id = v_b;
  perform public.run_scheduled_checks();
  select count(*) into v_n from public.alerts where proposal_id = v_b and kind = 'follow_up.due';
  if v_n <> 1 or not exists (select 1 from public.alerts where proposal_id = v_b and kind = 'follow_up.due'
                               and user_id = '00000000-0000-4000-8000-0000000c1801') then
    raise exception 'FAIL: expected one follow-up alert to the owner, got %', v_n;
  end if;
  perform public.run_scheduled_checks();
  select count(*) into v_n from public.alerts where proposal_id = v_b and kind like 'follow\_up.%';
  if v_n <> 1 then raise exception 'FAIL: the reminder repeated or escalated too early (%)', v_n; end if;
  if not exists (select 1 from public.events where proposal_id = v_b and event_type = 'follow_up.reminder') then
    raise exception 'FAIL: reminder not logged';
  end if;
  -- Three days overdue: managers (and admins) once, never the owner.
  update public.proposals set follow_up_on = public.business_today() - 3, follow_up_reminded_on = public.business_today() - 3 where id = v_b;
  perform public.run_scheduled_checks();
  perform public.run_scheduled_checks();
  select count(*), count(*) filter (where user_id = '00000000-0000-4000-8000-0000000c1801') into v_n, v_m
    from public.alerts where proposal_id = v_b and kind = 'follow_up.overdue';
  if v_m <> 0 or v_n <> (select count(*) from public.profiles where is_active and ('manager' = any (roles) or 'admin' = any (roles))
                          and id <> '00000000-0000-4000-8000-0000000c1801') then
    raise exception 'FAIL: overdue alert went to % people (% to the owner)', v_n, v_m;
  end if;
  if not exists (select 1 from public.events where proposal_id = v_b and event_type = 'follow_up.escalated') then
    raise exception 'FAIL: escalation not logged';
  end if;
  -- A new date starts again.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1801');
  perform public.set_follow_up(v_b, public.business_today() + 3);
  perform pg_temp.as_system();
  if (select follow_up_reminded_on is not null or follow_up_escalated_on is not null from public.proposals where id = v_b) then
    raise exception 'FAIL: a new date did not reset the reminders';
  end if;
  -- Disabled owner: managers on the day, no second escalation.
  perform pg_temp.send('c', 'accepted');
  perform pg_temp.as_system();
  update public.proposals set owner_id = '00000000-0000-4000-8000-0000000c1806', follow_up_on = public.business_today() - 1 where id = v_c;
  perform public.run_scheduled_checks();
  select count(*) into v_n from public.alerts where proposal_id = v_c and kind = 'follow_up.due';
  if v_n = 0 or exists (select 1 from public.alerts where proposal_id = v_c and user_id = '00000000-0000-4000-8000-0000000c1806') then
    raise exception 'FAIL: disabled owner case (% manager alerts)', v_n;
  end if;
  update public.proposals set follow_up_on = public.business_today() - 4, follow_up_reminded_on = public.business_today() - 4,
                              follow_up_escalated_on = public.business_today() - 4 where id = v_c;
  perform public.run_scheduled_checks();
  if exists (select 1 from public.alerts where proposal_id = v_c and kind = 'follow_up.overdue') then
    raise exception 'FAIL: managers alerted twice for a disabled owner';
  end if;
  -- Won proposals are never reminded.
  update public.proposals set follow_up_on = null, follow_up_reminded_on = null, follow_up_escalated_on = null where id = v_c;
  if exists (select 1 from public.alerts where kind like 'follow\_up.%' and proposal_id = (select v::uuid from t where k = 'a_p')) then
    raise exception 'FAIL: a lost proposal was reminded';
  end if;
  raise notice 'PASS: follow-up reminders go to the owner once on the day and to managers once 3 days later; managers on the day if the owner is disabled';
end $$;
reset role;

-- 4. Reassignment: managers only, to an active salesperson; frozen versions unchanged; in-flight sends refused or skipped.
do $$
declare v_a uuid := (select v::uuid from t where k = 'a_p'); v_b uuid := (select v::uuid from t where k = 'b_p');
        v_av uuid := (select v::uuid from t where k = 'a'); v_e text; r jsonb; v_before text;
        s1 uuid := '00000000-0000-4000-8000-0000000c1801'; s2 uuid := '00000000-0000-4000-8000-0000000c1802';
        s3 uuid := '00000000-0000-4000-8000-0000000c1806';
begin
  perform pg_temp.as_system();
  v_before := (select md5(row(created_by, email_body, reply_to, pdf_sha256, state)::text) from public.proposal_versions where id = v_av);
  perform pg_temp.act_as(s1);
  v_e := pg_temp.err(format('select public.reassign_proposal(%L, %L, %L)', v_a, s2, ''));
  if v_e <> '42501' then raise exception 'FAIL: a salesperson reassigned (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1803');
  v_e := pg_temp.err(format('select public.reassign_proposal(%L, %L, %L)', v_a, s3, ''));
  if v_e <> '22023' then raise exception 'FAIL: reassigned to a disabled account (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.reassign_proposal(%L, %L, %L)', v_a, '00000000-0000-4000-8000-0000000c1805', ''));
  if v_e <> '22023' then raise exception 'FAIL: reassigned to someone who is not a salesperson (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.reassign_proposal(%L, %L, %L)', v_a, s1, ''));
  if v_e <> '22023' then raise exception 'FAIL: reassigned to the current owner (%)', v_e; end if;
  perform public.reassign_proposal(v_a, s2, 'Covering for A');
  perform pg_temp.as_system();
  if (select owner_id from public.proposals where id = v_a) <> s2 then
    raise exception 'FAIL: owner not changed';
  end if;
  if (select md5(row(created_by, email_body, reply_to, pdf_sha256, state)::text) from public.proposal_versions where id = v_av) <> v_before then
    raise exception 'FAIL: reassigning changed a frozen version';
  end if;
  if not exists (select 1 from public.events where proposal_id = v_a and event_type = 'proposal.reassigned'
                  and details ->> 'to' = s2::text and details ->> 'note' = 'Covering for A')
     or not exists (select 1 from public.alerts where proposal_id = v_a and kind = 'proposal.reassigned' and user_id = s2) then
    raise exception 'FAIL: reassignment not logged or new owner not alerted';
  end if;
  -- The old owner loses the proposal; the new owner gets it.
  perform pg_temp.act_as(s1);
  v_e := pg_temp.err(format('select public.set_outcome(%L, %L, null, %L)', v_a, 'won', ''));
  if v_e <> '42501' then raise exception 'FAIL: the old owner still records outcomes (%)', v_e; end if;
  if exists (select 1 from public.register_rows(500) x where x.id = v_a) then
    raise exception 'FAIL: the old owner still sees the proposal in the register';
  end if;
  perform pg_temp.act_as(s2);
  perform public.set_outcome(v_a, 'won', null, '');
  if not exists (select 1 from public.register_rows(500) x where x.id = v_a and x.outcome = 'won') then
    raise exception 'FAIL: the new owner does not see the outcome in the register';
  end if;
  -- A send in progress is refused alone and skipped in bulk.
  perform pg_temp.make_approved('d');
  perform pg_temp.act_as(s1);
  perform public.start_delivery((select v::uuid from t where k = 'd'), repeat('cd', 32), 'invented.example');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1803');
  v_e := pg_temp.err(format('select public.reassign_proposal(%L, %L, %L)', (select v from t where k = 'd_p'), s2, ''));
  if v_e <> 'PX409' then raise exception 'FAIL: reassigned during a send (%)', v_e; end if;
  r := public.reassign_all_proposals(s1, s2, '');
  if (r ->> 'skipped')::integer <> 1 or (r ->> 'moved')::integer < 1 then raise exception 'FAIL: bulk result %', r; end if;
  perform pg_temp.as_system();
  if exists (select 1 from public.proposals where owner_id = s1 and status not in ('sending', 'delivery_not_confirmed')) then
    raise exception 'FAIL: bulk left proposals behind';
  end if;
  if (select owner_id from public.proposals where id = v_b) <> s2
     or not exists (select 1 from public.events where event_type = 'proposals.reassigned_all' and details ->> 'skipped' = '1') then
    raise exception 'FAIL: bulk move not done or not logged';
  end if;
  -- A disabled salesperson's proposals can be moved too.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1803');
  r := public.reassign_all_proposals(s3, s2, 'Left the company');
  if (r ->> 'moved')::integer <> 1 then raise exception 'FAIL: disabled salesperson''s proposals not moved %', r; end if;
  v_e := pg_temp.err(format('select public.reassign_all_proposals(%L, %L, %L)', s3, s2, ''));
  if v_e <> '22023' then raise exception 'FAIL: empty bulk move not refused (%)', v_e; end if;
  raise notice 'PASS: managers reassign one or all proposals to an active salesperson, logged and alerted; frozen versions unchanged; sends in progress refused or skipped';
end $$;
reset role;

-- 5. Privileges.
do $$
begin
  if has_function_privilege('anon', 'public.set_outcome(uuid, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.reassign_all_proposals(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.move_proposal_owner(public.proposals, uuid, text, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.check_reassign_target(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.run_scheduled_checks()', 'execute')
     or not has_function_privilege('authenticated', 'public.set_follow_up(uuid, date)', 'execute') then
    raise exception 'FAIL: function privileges';
  end if;
  raise notice 'PASS: only signed-in users call the outcome and reassign functions; internal helpers and scheduled checks are not callable';
end $$;

\echo 0018 TESTS PASSED (rolling back test data)
rollback;
