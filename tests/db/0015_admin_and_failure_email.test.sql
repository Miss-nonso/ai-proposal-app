-- Admin page and failure switch for email after hand-over (0015). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1501', 'test.sales15a@example.test', '{"full_name":"Test Sales Fifteen A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1502', 'test.sales15b@example.test', '{"full_name":"Test Sales Fifteen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1503', 'test.manager15@example.test', '{"full_name":"Test Manager Fifteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1504', 'test.admin15@example.test', '{"full_name":"Test Admin Fifteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1505', 'test.manager15b@example.test', '{"full_name":"Test Manager Fifteen B"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1501', '00000000-0000-4000-8000-0000000c1502');
update public.profiles set roles = '{manager}' where id in ('00000000-0000-4000-8000-0000000c1503', '00000000-0000-4000-8000-0000000c1505');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1504';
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
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1501' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags)
  values (v_p, '00000000-0000-4000-8000-0000000c1501', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]')
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1503');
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

-- 1. The new failure target: only admins, and not together with "email".
do $$
declare v jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  begin
    perform public.admin_set_failure_switch(array['email_unconfirmed'], 5);
    raise exception 'FAIL: a salesperson changed the failure switch';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1504');
  begin
    perform public.admin_set_failure_switch(array['email', 'email_unconfirmed'], 5);
    raise exception 'FAIL: both email targets accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_set_failure_switch(array['email_lost'], 5);
    raise exception 'FAIL: unknown target accepted';
  exception when raise_exception then null;
  end;
  v := public.admin_set_failure_switch(array['email_unconfirmed'], 5);
  if not public.failure_active('email_unconfirmed') then raise exception 'FAIL: target not active %', v; end if;
  if not exists (select 1 from public.events where event_type = 'admin.failure_switch'
                  and actor_id = '00000000-0000-4000-8000-0000000c1504' and details -> 'targets' ? 'email_unconfirmed') then
    raise exception 'FAIL: switch change not logged';
  end if;
  perform public.admin_set_failure_switch(array[]::text[], 15);
  if public.failure_active('email_unconfirmed') then raise exception 'FAIL: switch did not turn off'; end if;
  raise notice 'PASS: "email fails after hand-over" can be switched on by an admin only, alone, and is logged';
end $$;
reset role;

-- 2. An unrecorded send (the switch's effect) becomes "not confirmed"; a manager resolves it; it is never resent.
select pg_temp.make_approved('u');
reset role;
do $$
declare r record; v_res jsonb; v_count integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  select * into r from public.start_delivery((select v::uuid from t where k = 'u'), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'FAIL: could not start the send'; end if;
  -- The app hands the email over and records nothing.
  perform pg_temp.as_system();
  alter table public.deliveries disable trigger deliveries_protect;
  update public.deliveries set updated_at = now() - interval '11 minutes' where id = r.delivery_id;
  alter table public.deliveries enable trigger deliveries_protect;
  v_res := public.run_scheduled_checks();
  if (select state from public.deliveries where id = r.delivery_id) <> 'delivery_not_confirmed' then
    raise exception 'FAIL: unrecorded send not marked not confirmed';
  end if;
  if not exists (select 1 from public.alerts where proposal_id = (select v::uuid from t where k = 'u_p')
                  and user_id = '00000000-0000-4000-8000-0000000c1504') then
    raise exception 'FAIL: admin not alerted';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1501');
  select * into r from public.start_delivery((select v::uuid from t where k = 'u'), repeat('cd', 32), 'invented.example');
  -- Asking again returns the same unconfirmed send; the app never hands it over a second time.
  if r.ok and not r.already then raise exception 'FAIL: an unconfirmed send could be sent again'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1503');
  perform public.resolve_delivery((select id from public.deliveries where version_id = (select v::uuid from t where k = 'u')),
                                  true, 'Found in the Sent folder');
  select count(*) into v_count from public.deliveries where version_id = (select v::uuid from t where k = 'u');
  if v_count <> 1 or (select state from public.deliveries where version_id = (select v::uuid from t where k = 'u')) <> 'accepted_by_provider' then
    raise exception 'FAIL: resolved send state wrong';
  end if;
  raise notice 'PASS: a send whose outcome was never recorded becomes not confirmed, alerts, is resolved by a manager, and is never resent';
end $$;
reset role;

-- 3. Errors: only an admin marks one resolved, once, and it is logged.
do $$
begin
  perform pg_temp.as_system();
  insert into public.errors (reference, area, message) values ('ERR-TEST15A', 'test', 'Invented test error');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1503');
  begin
    perform public.admin_resolve_error('ERR-TEST15A');
    raise exception 'FAIL: a manager resolved an error';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1504');
  perform public.admin_resolve_error('ERR-TEST15A');
  begin
    perform public.admin_resolve_error('ERR-TEST15A');
    raise exception 'FAIL: resolved twice';
  exception when sqlstate 'PX409' then null;
  end;
  begin
    perform public.admin_resolve_error('ERR-NOSUCH1');
    raise exception 'FAIL: unknown error resolved';
  exception when sqlstate '22023' then null;
  end;
  perform pg_temp.as_system();
  if (select resolved_by from public.errors where reference = 'ERR-TEST15A') <> '00000000-0000-4000-8000-0000000c1504'
     or not exists (select 1 from public.events where event_type = 'admin.error_resolved' and details ->> 'reference' = 'ERR-TEST15A') then
    raise exception 'FAIL: resolution not recorded or not logged';
  end if;
  raise notice 'PASS: only an admin marks an error resolved, once, and it is logged';
end $$;
reset role;

-- 4. Failed alert emails: only an admin lists them and sends one again; nobody else can reset them.
do $$
declare v_id uuid; v_n integer;
begin
  perform pg_temp.as_system();
  select id into v_id from public.alerts where user_id = '00000000-0000-4000-8000-0000000c1504' order by created_at desc limit 1;
  alter table public.alerts disable trigger alerts_protect;
  update public.alerts set email_state = 'pending', email_claimed_at = null where id = v_id;
  alter table public.alerts enable trigger alerts_protect;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform count(*) from public.claim_alert_emails(50);
  perform public.finish_alert_email(v_id, 'failed', 'Invented SMTP failure');
  if (select email_state from public.alerts where id = v_id) <> 'failed' then raise exception 'FAIL: setup'; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1504');
  begin
    update public.alerts set email_state = 'pending' where id = v_id;
    get diagnostics v_n = row_count;
    if v_n > 0 then raise exception 'FAIL: a failed alert email was reset directly'; end if;
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1503');
  begin
    perform public.admin_failed_alert_emails(50);
    raise exception 'FAIL: a manager listed failed alert emails';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.admin_retry_alert_email(v_id);
    raise exception 'FAIL: a manager retried an alert email';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1504');
  if not exists (select 1 from public.admin_failed_alert_emails(50) where id = v_id and email_error = 'Invented SMTP failure') then
    raise exception 'FAIL: failed alert email not listed';
  end if;
  perform public.admin_retry_alert_email(v_id);
  begin
    perform public.admin_retry_alert_email(v_id);
    raise exception 'FAIL: retried twice';
  exception when sqlstate 'PX409' then null;
  end;
  perform pg_temp.as_system();
  if (select email_state from public.alerts where id = v_id) <> 'pending'
     or not exists (select 1 from public.events where event_type = 'admin.alert_email_retry' and details ->> 'alert_id' = v_id::text) then
    raise exception 'FAIL: retry not recorded or not logged';
  end if;
  begin
    alter table public.alerts disable trigger alerts_protect;
    update public.alerts set email_state = 'sending' where id = v_id;
    update public.alerts set email_state = 'failed' where id = v_id;
    alter table public.alerts enable trigger alerts_protect;
    update public.alerts set email_state = 'pending' where id = v_id;
    raise exception 'FAIL: the retry flag leaked outside the function';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: only an admin lists failed alert emails and sends one again, once, and it is logged';
end $$;
reset role;

-- 5. Reminder wording: "1 hour", not "1 hours".
select pg_temp.make_approved('r', null, false);
reset role;
do $$
begin
  perform pg_temp.as_system();
  update public.app_settings set value = value || '{"first_after_hours": 1}'::jsonb where key = 'approval_reminders';
  perform pg_temp.backdate_version((select v::uuid from t where k = 'r'), 1);
  perform public.run_scheduled_checks();
  if not exists (select 1 from public.alerts where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p')
                  and title like '%has waited 1 hour for approval') then
    raise exception 'FAIL: reminder wording %', (select string_agg(title, ' | ') from public.alerts
      where kind = 'approval.reminder' and proposal_id = (select v::uuid from t where k = 'r_p'));
  end if;
  raise notice 'PASS: reminder says "1 hour"';
end $$;
reset role;

\echo 0015 TESTS PASSED (rolling back test data)
rollback;
