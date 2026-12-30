-- Scheduled jobs and alerts (0014). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1401', 'test.sales14a@example.test', '{"full_name":"Test Sales Fourteen A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1402', 'test.sales14b@example.test', '{"full_name":"Test Sales Fourteen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1403', 'test.manager14@example.test', '{"full_name":"Test Manager Fourteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1404', 'test.admin14@example.test', '{"full_name":"Test Admin Fourteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1405', 'test.manager14b@example.test', '{"full_name":"Test Manager Fourteen B"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1401', '00000000-0000-4000-8000-0000000c1402');
update public.profiles set roles = '{manager}' where id in ('00000000-0000-4000-8000-0000000c1403', '00000000-0000-4000-8000-0000000c1405');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1404';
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
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1401' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags)
  values (v_p, '00000000-0000-4000-8000-0000000c1401', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]')
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1403');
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

-- Other people's real accounts would receive test reminders; limit this run to the test accounts.
update public.profiles set is_active = false
 where id not in (select id from public.profiles where email like 'test.%@example.test')
   and ('manager' = any (roles) or 'admin' = any (roles));
update public.app_settings set value = '{"enabled": true, "first_after_hours": 24, "repeat_every_hours": 24, "backup_after_days": 2,
  "approver_id": null, "backup_approver_id": null}' where key = 'approval_reminders';

-- The scheduler runs with no signed-in user.
create or replace function pg_temp.as_system() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'postgres', true);
end $$;
create or replace function pg_temp.backdate_version(p_id uuid, p_hours integer) returns void language plpgsql as $$
begin
  alter table public.proposal_versions disable trigger proposal_versions_protect;
  update public.proposal_versions set created_at = now() - make_interval(hours => p_hours) where id = p_id;
  alter table public.proposal_versions enable trigger proposal_versions_protect;
end $$;

-- 1. Only the scheduler and the server run the checks and send alert emails.
do $$
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1404');
  begin
    perform public.run_scheduled_checks();
    raise exception 'FAIL: an admin ran the scheduled checks directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.claim_alert_emails(5);
    raise exception 'FAIL: a user claimed alert emails';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cron_tick();
    raise exception 'FAIL: a user ran the cron tick';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_system();
  if not exists (select 1 from cron.job where jobname = 'proposal-scheduled-checks' and schedule = '*/5 * * * *') then
    raise exception 'FAIL: the 5-minute job is not scheduled';
  end if;
  raise notice 'PASS: scheduled checks and alert emails run only from the scheduler and the server; the job is scheduled every 5 minutes';
end $$;
reset role;

-- 2. A send stuck in "sending" for 10+ minutes becomes "not confirmed", is logged and alerts; never resent.
select pg_temp.make_approved('s');
reset role;
do $$
declare r record; v_res jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  select * into r from public.start_delivery((select v::uuid from t where k = 's'), repeat('cd', 32), 'invented.example');
  perform pg_temp.as_system();
  v_res := public.run_scheduled_checks();
  if (select state from public.deliveries where id = r.delivery_id) <> 'sending' then raise exception 'FAIL: a fresh send was marked stuck'; end if;
  alter table public.deliveries disable trigger deliveries_protect;
  update public.deliveries set updated_at = now() - interval '11 minutes' where id = r.delivery_id;
  alter table public.deliveries enable trigger deliveries_protect;
  v_res := public.run_scheduled_checks();
  if (v_res ->> 'stuck_sends')::integer <> 1 then raise exception 'FAIL: stuck count %', v_res; end if;
  if (select state from public.deliveries where id = r.delivery_id) <> 'delivery_not_confirmed'
     or (select status from public.proposals where id = (select v::uuid from t where k = 's_p')) <> 'delivery_not_confirmed' then
    raise exception 'FAIL: stuck send not marked not confirmed';
  end if;
  if not exists (select 1 from public.events where event_type = 'delivery.not_confirmed' and details ->> 'reason' = 'stuck'
                  and proposal_id = (select v::uuid from t where k = 's_p') and actor_id is null) then
    raise exception 'FAIL: stuck send not logged';
  end if;
  if (select count(*) from public.alerts where kind = 'delivery.not_confirmed' and proposal_id = (select v::uuid from t where k = 's_p')
       and email_state = 'pending') <> 2 then
    raise exception 'FAIL: stuck send should alert the owner and the admin';
  end if;
  v_res := public.run_scheduled_checks();
  if (v_res ->> 'stuck_sends')::integer <> 0 then raise exception 'FAIL: a stuck send was handled twice'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  select * into r from public.start_delivery((select v::uuid from t where k = 's'), repeat('cd', 32), 'invented.example');
  if not r.already then raise exception 'FAIL: an unconfirmed stuck send could be started again'; end if;
  raise notice 'PASS: sends stuck for 10 minutes become not confirmed, are logged and alerted once, and are never resent';
end $$;
reset role;

-- 3. Approved but unsent past validity: expired, logged, alerted; can't be sent; the owner can reopen it.
select pg_temp.make_approved('e', (now() at time zone 'Africa/Lagos')::date - 1);
reset role;
do $$
declare r record;
begin
  perform pg_temp.as_system();
  perform public.run_scheduled_checks();
  if (select status from public.proposals where id = (select v::uuid from t where k = 'e_p')) <> 'expired' then
    raise exception 'FAIL: proposal not expired';
  end if;
  if not exists (select 1 from public.events where event_type = 'proposal.expired' and proposal_id = (select v::uuid from t where k = 'e_p'))
     or not exists (select 1 from public.alerts where kind = 'proposal.expired' and proposal_id = (select v::uuid from t where k = 'e_p')
                     and user_id = '00000000-0000-4000-8000-0000000c1401') then
    raise exception 'FAIL: expiry not logged or alerted';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1401');
  select * into r from public.start_delivery((select v::uuid from t where k = 'e'), repeat('cd', 32), 'invented.example');
  if r.ok then raise exception 'FAIL: an expired proposal could be sent'; end if;
  if public.withdraw_version((select v::uuid from t where k = 'e')) <> 'superseded' then raise exception 'FAIL: expired version not reopened'; end if;
  reset role;
  if (select status from public.proposals where id = (select v::uuid from t where k = 'e_p')) <> 'draft' then
    raise exception 'FAIL: reopened expired proposal is not a draft';
  end if;
  raise notice 'PASS: approved proposals past validity expire, are logged and alerted, can''t be sent, and can be reopened';
end $$;
reset role;

-- 4. Approval reminders: after N hours, not again within the repeat window, never to the preparer;
--    a named approver gets them, the backup joins after the set days.
select pg_temp.make_approved('r', null, false);
select pg_temp.make_approved('r2', null, false);
reset role;
do $$
declare v_res jsonb; v_people uuid[];
begin
  perform pg_temp.as_system();
  perform pg_temp.backdate_version((select v::uuid from t where k = 'r'), 20);
  v_res := public.run_scheduled_checks();
  if exists (select 1 from public.alerts where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p')) then
    raise exception 'FAIL: reminded before the first reminder was due';
  end if;
  perform pg_temp.backdate_version((select v::uuid from t where k = 'r'), 25);
  v_res := public.run_scheduled_checks();
  select array_agg(user_id order by user_id) into v_people from public.alerts
   where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p');
  if v_people <> array['00000000-0000-4000-8000-0000000c1403', '00000000-0000-4000-8000-0000000c1404',
                        '00000000-0000-4000-8000-0000000c1405']::uuid[] then
    raise exception 'FAIL: reminder recipients %', v_people;
  end if;
  if not exists (select 1 from public.events where event_type = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p')) then
    raise exception 'FAIL: reminder not logged';
  end if;
  v_res := public.run_scheduled_checks();
  if (select count(*) from public.alerts where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p')) <> 3 then
    raise exception 'FAIL: reminded again inside the repeat window';
  end if;

  -- Named approver and backup.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1404');
  begin
    perform public.admin_update_setting('approval_reminders',
      '{"approver_id": "00000000-0000-4000-8000-0000000c1403", "backup_approver_id": "00000000-0000-4000-8000-0000000c1403"}');
    raise exception 'FAIL: the same person as approver and backup was accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_update_setting('approval_reminders', '{"approver_id": "00000000-0000-4000-8000-0000000c1401"}');
    raise exception 'FAIL: a salesperson was accepted as approver';
  exception when sqlstate '22023' then null;
  end;
  perform public.admin_update_setting('approval_reminders',
    '{"approver_id": "00000000-0000-4000-8000-0000000c1403", "backup_approver_id": "00000000-0000-4000-8000-0000000c1405"}');
  perform pg_temp.as_system();
  perform pg_temp.backdate_version((select v::uuid from t where k = 'r2'), 25);
  perform public.run_scheduled_checks();
  select array_agg(user_id order by user_id) into v_people from public.alerts
   where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r2_p');
  if v_people <> array['00000000-0000-4000-8000-0000000c1403']::uuid[] then raise exception 'FAIL: named approver only, got %', v_people; end if;
  -- Three days later (and past the repeat window) the backup is added.
  perform pg_temp.backdate_version((select v::uuid from t where k = 'r2'), 72);
  alter table public.alerts disable trigger alerts_protect;
  update public.alerts set created_at = created_at - interval '48 hours'
   where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r2_p');
  alter table public.alerts enable trigger alerts_protect;
  perform public.run_scheduled_checks();
  if not exists (select 1 from public.alerts where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r2_p')
                  and user_id = '00000000-0000-4000-8000-0000000c1405') then
    raise exception 'FAIL: backup approver not added after the set days';
  end if;
  raise notice 'PASS: approval reminders follow the timing, skip the preparer, go to the named approver, and add the backup later';
end $$;
reset role;

-- 5. Alert emails: claimed once, finished once; a claim with no outcome is marked failed and not retried.
do $$
declare v_ids uuid[]; v_again uuid[]; v_n integer;
begin
  perform pg_temp.as_system();
  perform set_config('role', 'service_role', true);
  select array_agg(id) into v_ids from public.claim_alert_emails(50);
  if coalesce(cardinality(v_ids), 0) = 0 then raise exception 'FAIL: no alert emails to claim'; end if;
  select array_agg(id) into v_again from public.claim_alert_emails(50);
  if v_again && v_ids then raise exception 'FAIL: an alert email was claimed twice'; end if;
  perform public.finish_alert_email(v_ids[1], 'sent', '');
  begin
    perform public.finish_alert_email(v_ids[1], 'failed', 'late');
    raise exception 'FAIL: a sent alert email was changed';
  exception when sqlstate 'PX409' then null;
  end;
  perform set_config('role', 'postgres', true);
  alter table public.alerts disable trigger alerts_protect;
  update public.alerts set email_claimed_at = now() - interval '11 minutes' where id = v_ids[2];
  alter table public.alerts enable trigger alerts_protect;
  perform public.run_scheduled_checks();
  if (select email_state from public.alerts where id = v_ids[2]) <> 'failed' then raise exception 'FAIL: stale alert email not marked failed'; end if;
  begin
    update public.alerts set email_state = 'pending' where id = v_ids[2];
    raise exception 'FAIL: a failed alert email went back to pending';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: alert emails are claimed once, finished once, and an unclear one is never retried';
end $$;
reset role;

\echo 0014 TESTS PASSED (rolling back test data)
rollback;
