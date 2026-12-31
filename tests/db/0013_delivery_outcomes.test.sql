-- Delivery outcomes (0013). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1301', 'test.sales13a@example.test', '{"full_name":"Test Sales Thirteen A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1302', 'test.sales13b@example.test', '{"full_name":"Test Sales Thirteen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1303', 'test.manager13@example.test', '{"full_name":"Test Manager Thirteen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1304', 'test.admin13@example.test', '{"full_name":"Test Admin Thirteen"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1301', '00000000-0000-4000-8000-0000000c1302');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c1303';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1304';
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
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1301' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags)
  values (v_p, '00000000-0000-4000-8000-0000000c1301', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]')
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  v_v := public.submit_version(v_b, true);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1303');
  perform public.decide_version(v_v, 'approved', '', false);
  if p_valid_until is not null then
    perform set_config('role', 'postgres', true);
    alter table public.proposal_versions disable trigger proposal_versions_protect;
    update public.proposal_versions set valid_until = p_valid_until where id = v_v;
    alter table public.proposal_versions enable trigger proposal_versions_protect;
  end if;
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text);
end $$;


-- Helper: start a send and record an outcome as the server.
create or replace function pg_temp.send(p_key text, p_outcome text) returns uuid language plpgsql as $$
declare r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  -- The server records outcomes as the service role with no signed-in user.
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
  perform public.finish_delivery(r.delivery_id, p_outcome, case when p_outcome = 'accepted' then '250 OK' else '' end,
                                 case when p_outcome = 'accepted' then '' else 'test' end);
  perform set_config('role', 'postgres', true);
  insert into t values (p_key || '_d', r.delivery_id::text);
  return r.delivery_id;
end $$;

select pg_temp.make_approved('b');
select pg_temp.make_approved('u');
select pg_temp.make_approved('w');
reset role;
select pg_temp.send('b', 'accepted');
select pg_temp.send('u', 'not_confirmed');
select pg_temp.send('w', 'accepted');
reset role;

-- 1. Bounce: another salesperson can't; a note is required; then bounced + logged + alert to owner and admins.
do $$
declare v_status text; v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1302');
  begin
    perform public.record_bounce((select v::uuid from t where k = 'b_d'), 'Address not found');
    raise exception 'FAIL: another salesperson recorded a bounce';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  begin
    perform public.record_bounce((select v::uuid from t where k = 'b_d'), ' ');
    raise exception 'FAIL: a bounce without a note was recorded';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.record_bounce((select v::uuid from t where k = 'u_d'), 'Address not found');
    raise exception 'FAIL: an unconfirmed send was marked bounced';
  exception when sqlstate 'PX409' then null;
  end;
  perform public.record_bounce((select v::uuid from t where k = 'b_d'), '550 5.1.1 The email account does not exist');
  reset role;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'b_p');
  if v_status <> 'bounced' then raise exception 'FAIL: proposal status after bounce is %', v_status; end if;
  if (select state from public.deliveries where id = (select v::uuid from t where k = 'b_d')) <> 'bounced' then
    raise exception 'FAIL: delivery not bounced';
  end if;
  if not exists (select 1 from public.events where event_type = 'delivery.bounced' and proposal_id = (select v::uuid from t where k = 'b_p')
                  and actor_id = '00000000-0000-4000-8000-0000000c1301') then
    raise exception 'FAIL: bounce not logged';
  end if;
  -- The salesperson recorded it, so only the admin is alerted (never the person who did it).
  select count(*) into v_n from public.alerts where kind = 'delivery.bounced' and proposal_id = (select v::uuid from t where k = 'b_p');
  if not exists (select 1 from public.alerts where kind = 'delivery.bounced' and user_id = '00000000-0000-4000-8000-0000000c1304'
                  and proposal_id = (select v::uuid from t where k = 'b_p'))
     or exists (select 1 from public.alerts where kind = 'delivery.bounced' and user_id = '00000000-0000-4000-8000-0000000c1301'
                  and proposal_id = (select v::uuid from t where k = 'b_p')) then
    raise exception 'FAIL: bounce alert recipients are wrong';
  end if;
  begin
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1303');
    perform public.record_bounce((select v::uuid from t where k = 'b_d'), 'again');
    raise exception 'FAIL: a bounce was recorded twice';
  exception when sqlstate 'PX409' then null;
  end;
  raise notice 'PASS: bounces are recorded by the owner or a manager with a note, logged, and alert the admins';
end $$;
reset role;

-- 2. Unconfirmed send: raised an alert to owner + admin; only a manager resolves it, with a note; "not sent" allows a new attempt.
do $$
declare r record; v_status text;
begin
  if not exists (select 1 from public.alerts where kind = 'delivery.not_confirmed' and user_id = '00000000-0000-4000-8000-0000000c1301'
                  and proposal_id = (select v::uuid from t where k = 'u_p'))
     or not exists (select 1 from public.alerts where kind = 'delivery.not_confirmed' and user_id = '00000000-0000-4000-8000-0000000c1304'
                  and proposal_id = (select v::uuid from t where k = 'u_p')) then
    raise exception 'FAIL: unconfirmed send did not alert the owner and the admin';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  begin
    perform public.resolve_delivery((select v::uuid from t where k = 'u_d'), false, 'Not in Sent folder');
    raise exception 'FAIL: a salesperson resolved an unconfirmed send';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1303');
  begin
    perform public.resolve_delivery((select v::uuid from t where k = 'u_d'), false, '');
    raise exception 'FAIL: resolved without a note';
  exception when sqlstate '22023' then null;
  end;
  perform public.resolve_delivery((select v::uuid from t where k = 'u_d'), false, 'Not in the Sent folder at 10:05');
  begin
    perform public.resolve_delivery((select v::uuid from t where k = 'u_d'), true, 'changed my mind');
    raise exception 'FAIL: a resolved send was resolved again';
  exception when sqlstate 'PX409' then null;
  end;
  reset role;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'u_p');
  if v_status <> 'approved' then raise exception 'FAIL: after "not sent" the proposal is %', v_status; end if;
  if not exists (select 1 from public.events where event_type = 'delivery.resolved' and proposal_id = (select v::uuid from t where k = 'u_p')
                  and (details ->> 'was_sent')::boolean = false) then
    raise exception 'FAIL: resolution not logged';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  select * into r from public.start_delivery((select v::uuid from t where k = 'u'), repeat('cd', 32), 'invented.example');
  if not r.ok or r.already or r.attempt <> 2 then raise exception 'FAIL: "not sent" did not allow attempt 2'; end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
  perform public.finish_delivery(r.delivery_id, 'not_confirmed', '', 'again');
  reset role;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1304');
  perform public.resolve_delivery(r.delivery_id, true, 'Found it in the Sent folder');
  reset role;
  select status into v_status from public.proposals where id = (select v::uuid from t where k = 'u_p');
  if v_status <> 'accepted_by_provider' or (select state from public.deliveries where id = r.delivery_id) <> 'accepted_by_provider' then
    raise exception 'FAIL: "was sent" did not mark it sent (%)', v_status;
  end if;
  raise notice 'PASS: unconfirmed sends alert people, are resolved only by a manager with a note, and are logged';
end $$;
reset role;

-- 3. Correct a bounced address: owner only; new version, same PDF and hash, in review; old version replaced; send needs approval.
do $$
declare v_new uuid; nv public.proposal_versions; ov public.proposal_versions; r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1303');
  begin
    perform public.readdress_version((select v::uuid from t where k = 'b'), 'fixed@invented.example', 'fixed@invented.example');
    raise exception 'FAIL: a manager readdressed someone else''s version';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  begin
    perform public.readdress_version((select v::uuid from t where k = 'b'), 'fixed@invented.example', 'other@invented.example');
    raise exception 'FAIL: mismatched confirmation accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.readdress_version((select v::uuid from t where k = 'b'), 'Client@Invented.example', 'client@invented.example');
    raise exception 'FAIL: the bounced address was accepted again';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.readdress_version((select v::uuid from t where k = 'w'), 'fixed@invented.example', 'fixed@invented.example');
    raise exception 'FAIL: a version that did not bounce was readdressed';
  exception when sqlstate 'PX409' then null;
  end;
  -- Same strict rule as the intake (0016): no list separators, quotes or angle brackets.
  declare v_bad text;
  begin
    foreach v_bad in array array['a,b@invented.example', 'a;b@invented.example', '"a"@invented.example', 'a<b>@invented.example', 'a@invented'] loop
      begin
        perform public.readdress_version((select v::uuid from t where k = 'b'), v_bad, v_bad);
        raise exception 'FAIL: loose corrected address accepted: %', v_bad;
      exception when sqlstate '22023' then null;
      end;
    end loop;
  end;
  v_new := public.readdress_version((select v::uuid from t where k = 'b'), ' Fixed@Invented.example', 'fixed@invented.example ');
  reset role;
  select * into nv from public.proposal_versions where id = v_new;
  select * into ov from public.proposal_versions where id = (select v::uuid from t where k = 'b');
  if ov.state <> 'superseded' then raise exception 'FAIL: old version is %', ov.state; end if;
  if nv.state <> 'in_review' or nv.number <> 2 or nv.readdressed_from <> ov.id then raise exception 'FAIL: new version wrong'; end if;
  if nv.pdf_path <> ov.pdf_path or nv.pdf_sha256 <> ov.pdf_sha256 or nv.email_body <> ov.email_body or nv.email_subject <> ov.email_subject then
    raise exception 'FAIL: the PDF or email changed';
  end if;
  if nv.recipient_email <> 'fixed@invented.example' then raise exception 'FAIL: recipient %', nv.recipient_email; end if;
  if (select client_email from public.proposal_intakes where proposal_id = nv.proposal_id) <> 'fixed@invented.example' then
    raise exception 'FAIL: intake email not updated';
  end if;
  if (select status from public.proposals where id = nv.proposal_id) <> 'awaiting_approval' then raise exception 'FAIL: proposal not in review'; end if;
  if not exists (select 1 from public.events where event_type = 'version.readdressed' and proposal_id = nv.proposal_id) then
    raise exception 'FAIL: readdress not logged';
  end if;

  update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example", "fixed@invented.example"]}' where key = 'test_mode';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  select * into r from public.start_delivery(v_new, repeat('cd', 32), 'invented.example');
  if r.ok or r.reason <> 'not_approved' then raise exception 'FAIL: corrected address sent without approval (%)', r.reason; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1303');
  perform public.decide_version(v_new, 'approved', '', false);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  select * into r from public.start_delivery(v_new, repeat('cd', 32), 'invented.example');
  if not r.ok or r.already then raise exception 'FAIL: approved corrected version not sent (%)', r.reason; end if;
  -- Ordinary versions still can't share a stored file.
  reset role;
  begin
    insert into public.proposal_versions (proposal_id, number, state, created_by, intake_revision, draft_state, snapshot, pdf_path, pdf_sha256,
      pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until, totals, warnings, review_flags)
    select proposal_id, 99, 'withdrawn', created_by, intake_revision, draft_state, snapshot, pdf_path, pdf_sha256, pdf_bytes, recipient_email,
      recipient_name, reply_to, email_subject, email_body, issue_date, valid_until, totals, warnings, review_flags
      from public.proposal_versions where id = (select v::uuid from t where k = 'w');
    raise exception 'FAIL: two ordinary versions share one PDF file';
  exception when unique_violation then null;
  end;
  raise notice 'PASS: a bounced address is corrected by a new version with the same PDF that needs approval before sending';
end $$;
reset role;

-- 4. Reopen after send: allowed for the owner, logged as a correction; not while a send is unconfirmed.
do $$
declare v_state text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  v_state := public.withdraw_version((select v::uuid from t where k = 'w'));
  if v_state <> 'superseded' then raise exception 'FAIL: reopen after send returned %', v_state; end if;
  reset role;
  if (select status from public.proposals where id = (select v::uuid from t where k = 'w_p')) <> 'draft' then
    raise exception 'FAIL: proposal not back to draft';
  end if;
  if not exists (select 1 from public.events where event_type = 'version.reopened_after_send' and proposal_id = (select v::uuid from t where k = 'w_p')) then
    raise exception 'FAIL: reopen after send not logged';
  end if;
  perform pg_temp.make_approved('x');
  reset role;
  perform pg_temp.send('x', 'not_confirmed');
  reset role;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  begin
    perform public.withdraw_version((select v::uuid from t where k = 'x'));
    raise exception 'FAIL: reopened while a send is unconfirmed';
  exception when sqlstate 'PX409' then null;
  end;
  raise notice 'PASS: a sent version can be reopened for a correction, but not while its send is unconfirmed';
end $$;
reset role;

-- 5. Alerts: each person sees only their own, can mark them read, and can't change or delete them.
do $$
declare v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1301');
  if exists (select 1 from public.alerts where user_id <> auth.uid()) then raise exception 'FAIL: saw another person''s alerts'; end if;
  select count(*) into v_n from public.alerts where read_at is null;
  if v_n = 0 then raise exception 'FAIL: the owner has no alerts'; end if;
  begin
    update public.alerts set title = 'x';
    raise exception 'FAIL: a user changed an alert';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.alerts (user_id, kind, title) values (auth.uid(), 'x.y', 'fake');
    raise exception 'FAIL: a user created an alert';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.add_proposal_alert('x.y', (select v::uuid from t where k = 'w_p'), 't', 'b');
    raise exception 'FAIL: a user raised an alert directly';
  exception when insufficient_privilege then null;
  end;
  if public.mark_alerts_read(null) <> v_n then raise exception 'FAIL: mark read count'; end if;
  if exists (select 1 from public.alerts where read_at is null) then raise exception 'FAIL: alerts still unread'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1304');
  if not exists (select 1 from public.alerts where read_at is null) then raise exception 'FAIL: marking read touched the admin''s alerts'; end if;
  raise notice 'PASS: alerts are private to each person, read-only apart from marking read';
end $$;
reset role;

\echo 0013 TESTS PASSED (rolling back test data)
rollback;
