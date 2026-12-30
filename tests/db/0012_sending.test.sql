-- Sending over SMTP (0012). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1201', 'test.sales12a@example.test', '{"full_name":"Test Sales Twelve A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1202', 'test.sales12b@example.test', '{"full_name":"Test Sales Twelve B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1203', 'test.manager12@example.test', '{"full_name":"Test Manager Twelve"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1204', 'test.admin12@example.test', '{"full_name":"Test Admin Twelve"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1201', '00000000-0000-4000-8000-0000000c1202');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c1203';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1204';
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
create or replace function pg_temp.make_approved(p_key text, p_valid_until date default null) returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid; v_b uuid; v_v uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1201' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags)
  values (v_p, '00000000-0000-4000-8000-0000000c1201', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]')
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  v_v := public.submit_version(v_b, true);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1203');
  perform public.decide_version(v_v, 'approved', '', false);
  if p_valid_until is not null then
    perform set_config('role', 'postgres', true);
    alter table public.proposal_versions disable trigger proposal_versions_protect;
    update public.proposal_versions set valid_until = p_valid_until where id = v_v;
    alter table public.proposal_versions enable trigger proposal_versions_protect;
  end if;
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text);
end $$;

select pg_temp.make_approved('v1');
select pg_temp.make_approved('v_exp', (now() at time zone 'Africa/Lagos')::date - 1);
reset role;

-- 1. Users can't write or delete delivery rows, and can't record outcomes.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  begin
    insert into public.deliveries (proposal_id, version_id, recipient_email, is_test, subject, pdf_sha256, message_id, created_by)
    values ((select v::uuid from t where k = 'v1_p'), (select v::uuid from t where k = 'v1'), 'x@y.zz', true, 'S',
            repeat('cd', 32), '<m>', auth.uid());
    raise exception 'FAIL: a salesperson wrote a delivery row';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.finish_delivery(gen_random_uuid(), 'accepted', '250 OK', '');
    raise exception 'FAIL: a salesperson could record a send outcome';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: delivery rows and outcomes are written only by the database functions and the server';
end $$;
reset role;

-- 2. Refusals are returned and logged: another salesperson, changed file, not on allow-list, expired.
do $$
declare r record; v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1202');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'not_found' then raise exception 'FAIL: another salesperson could send (%)', r.reason; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('00', 32), 'invented.example');
  if r.ok or r.reason <> 'file_changed' then raise exception 'FAIL: sent although the confirmed file differs (%)', r.reason; end if;

  select * into r from public.start_delivery((select v::uuid from t where k = 'v_exp'), repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'expired' then raise exception 'FAIL: sent after validity ended (%)', r.reason; end if;

  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"enabled": true, "allowlist": ["someone@else.example"]}' where key = 'test_mode';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'not_allowed' then raise exception 'FAIL: test mode let an unlisted address through (%)', r.reason; end if;

  -- Test proposals stay limited to the allow-list even with test mode off.
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"enabled": false, "allowlist": []}' where key = 'test_mode';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'not_allowed' then raise exception 'FAIL: a test proposal went to an unlisted address (%)', r.reason; end if;

  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example"]}' where key = 'test_mode';
  select count(*) into v_n from public.events where event_type = 'delivery.refused'
     and proposal_id in ((select v::uuid from t where k = 'v1_p'), (select v::uuid from t where k = 'v_exp_p'));
  if v_n < 4 then raise exception 'FAIL: expected the refusals to be logged, found %', v_n; end if;
  if exists (select 1 from public.deliveries where version_id in ((select v::uuid from t where k = 'v1'), (select v::uuid from t where k = 'v_exp'))) then
    raise exception 'FAIL: a refused send left a delivery row';
  end if;
  raise notice 'PASS: ownership, changed file, validity and allow-list refusals are returned and logged';
end $$;
reset role;

-- 3. Recipient changed since approval is refused.
do $$
declare r record;
begin
  perform set_config('role', 'postgres', true);
  update public.proposal_intakes set client_email = 'other@invented.example' where proposal_id = (select v::uuid from t where k = 'v1_p');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'recipient_changed' then raise exception 'FAIL: recipient change not caught (%)', r.reason; end if;
  perform set_config('role', 'postgres', true);
  update public.proposal_intakes set client_email = 'client@invented.example' where proposal_id = (select v::uuid from t where k = 'v1_p');
  raise notice 'PASS: a recipient changed since approval is refused';
end $$;
reset role;

-- 4. A valid send is recorded first; asking again returns the same send (double click).
do $$
declare r record; r2 record; v_status text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if not r.ok or r.reason <> 'started' or r.already then raise exception 'FAIL: valid send not started (%)', r.reason; end if;
  if r.subject <> '[TEST] Proposal for Invented Ltd' then raise exception 'FAIL: test subject is %', r.subject; end if;
  if r.message_id <> format('<%s.1@invented.example>', r.delivery_id) then raise exception 'FAIL: message id %', r.message_id; end if;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'v1_p');
  if v_status <> 'sending' then raise exception 'FAIL: proposal status is % while sending', v_status; end if;

  select * into r2 from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if not r2.already or r2.delivery_id <> r.delivery_id then raise exception 'FAIL: a second request started another send'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1203');
  select * into r2 from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if not r2.already or r2.delivery_id <> r.delivery_id then raise exception 'FAIL: a manager started a second send'; end if;
  if (select count(*) from public.deliveries where version_id = (select v::uuid from t where k = 'v1')) <> 1 then
    raise exception 'FAIL: more than one delivery row';
  end if;
  insert into t values ('d1', r.delivery_id::text);
  raise notice 'PASS: a valid send is recorded before sending and repeated requests return the same send';
end $$;
reset role;

-- 5. Outcomes: failed → may try again (attempt 2) → accepted; no going back.
do $$
declare r record; v_status text;
begin
  perform set_config('role', 'service_role', true);
  perform public.finish_delivery((select v::uuid from t where k = 'd1'), 'failed', '', 'EAUTH: invalid login');
  reset role;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'v1_p');
  if v_status <> 'approved' then raise exception 'FAIL: after a failed send the proposal is %', v_status; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if not r.ok or r.attempt <> 2 or r.delivery_id <> (select v::uuid from t where k = 'd1') then
    raise exception 'FAIL: retry after failure did not reuse the row as attempt 2';
  end if;
  reset role;
  perform set_config('role', 'service_role', true);
  perform public.finish_delivery(r.delivery_id, 'accepted', '250 2.0.0 OK', '');
  begin
    perform public.finish_delivery(r.delivery_id, 'failed', '', 'late');
    raise exception 'FAIL: an accepted send was changed to failed';
  exception when sqlstate 'PX409' then null;
  end;
  reset role;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'v1_p');
  if v_status <> 'accepted_by_provider' then raise exception 'FAIL: after acceptance the proposal is %', v_status; end if;
  if not exists (select 1 from public.events where event_type = 'delivery.accepted' and details ->> 'delivery_id' = r.delivery_id::text) then
    raise exception 'FAIL: acceptance not logged';
  end if;

  -- Once accepted, asking to send again returns the accepted send.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v1'), repeat('cd', 32), 'invented.example');
  if not r.already then raise exception 'FAIL: an accepted send could be sent again'; end if;
  reset role;

  begin
    update public.deliveries set state = 'sending' where id = (select v::uuid from t where k = 'd1');
    raise exception 'FAIL: a delivery moved backwards';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: failed sends may be retried, accepted sends are final, and status never moves backwards';
end $$;
reset role;

-- 6. An unconfirmed send is not retried by asking again.
do $$
declare r record;
begin
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example"]}' where key = 'test_mode';
  perform pg_temp.make_approved('v3');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v3'), repeat('cd', 32), 'invented.example');
  reset role;
  perform set_config('role', 'service_role', true);
  perform public.finish_delivery(r.delivery_id, 'not_confirmed', '', 'timeout after DATA');
  reset role;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1201');
  select * into r from public.start_delivery((select v::uuid from t where k = 'v3'), repeat('cd', 32), 'invented.example');
  if not r.already then raise exception 'FAIL: an unconfirmed send was started again'; end if;
  if (select status from public.proposals where id = (select v::uuid from t where k = 'v3_p')) <> 'delivery_not_confirmed' then
    raise exception 'FAIL: proposal status after an unconfirmed send';
  end if;
  raise notice 'PASS: an unconfirmed send is never started again automatically';
end $$;
reset role;

-- 7. Test mode: admin only, addresses normalised and checked, turning off logged; allow-list hidden from non-admins.
do $$
declare v jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1203');
  begin
    perform public.admin_set_test_mode(false, '{}');
    raise exception 'FAIL: a manager changed test mode';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.app_settings where key = 'test_mode') then
    raise exception 'FAIL: a manager can read the allow-list';
  end if;
  if not public.test_mode_enabled() then raise exception 'FAIL: test_mode_enabled() is wrong'; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1204');
  begin
    perform public.admin_set_test_mode(true, array['not-an-email']);
    raise exception 'FAIL: an invalid address was accepted';
  exception when sqlstate '22023' then null;
  end;
  v := public.admin_set_test_mode(true, array[' A@Invented.example ', 'a@invented.example', 'b@invented.example']);
  if v -> 'allowlist' <> '["a@invented.example", "b@invented.example"]'::jsonb then
    raise exception 'FAIL: allow-list not normalised: %', v;
  end if;
  perform public.admin_set_test_mode(false, array['a@invented.example', 'b@invented.example']);
  if not exists (select 1 from public.events where event_type = 'settings.test_mode' and summary like 'Test mode turned OFF%'
                  and actor_id = auth.uid()) then
    raise exception 'FAIL: turning test mode off was not logged';
  end if;
  raise notice 'PASS: test mode is admin only, validated, logged, and its allow-list is hidden from non-admins';
end $$;
reset role;

\echo 0012 TESTS PASSED (rolling back test data)
rollback;
