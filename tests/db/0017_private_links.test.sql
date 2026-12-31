-- Private proposal links (0017). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c1701', 'test.sales17a@example.test', '{"full_name":"Test Sales Seventeen A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1702', 'test.sales17b@example.test', '{"full_name":"Test Sales Seventeen B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1703', 'test.manager17@example.test', '{"full_name":"Test Manager Seventeen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1704', 'test.admin17@example.test', '{"full_name":"Test Admin Seventeen"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c1705', 'test.manager17b@example.test', '{"full_name":"Test Manager Seventeen B"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c1701', '00000000-0000-4000-8000-0000000c1702');
update public.profiles set roles = '{manager}' where id in ('00000000-0000-4000-8000-0000000c1703', '00000000-0000-4000-8000-0000000c1705');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c1704';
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
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example' where proposal_id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c1701' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags, link_token_hash)
  values (v_p, '00000000-0000-4000-8000-0000000c1701', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || gen_random_uuid() || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]',
    encode(sha256(convert_to('tok-' || p_key, 'UTF8')), 'hex'))
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1703');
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
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  perform pg_temp.as_server();
  perform public.finish_delivery(r.delivery_id, p_outcome, case when p_outcome = 'accepted' then '250 OK' else '' end,
                                 case when p_outcome = 'accepted' then '' else 'test' end);
  perform set_config('role', 'postgres', true);
  insert into t values (p_key || '_d', r.delivery_id::text) on conflict (k) do update set v = excluded.v;
  return r.delivery_id;
end $$;

select pg_temp.make_approved('a');
reset role;

-- 1. Submission creates the link, inactive until the email is accepted; only the server opens links.
do $$
declare l public.proposal_links; r jsonb; v_n integer;
begin
  perform pg_temp.as_system();
  select * into l from public.proposal_links where version_id = (select v::uuid from t where k = 'a');
  if not found or l.token_hash <> pg_temp.h('a') then raise exception 'FAIL: no link created at submission'; end if;
  if l.expires_at <> public.business_day_end((select valid_until from public.proposal_versions where id = l.version_id)) then
    raise exception 'FAIL: link expiry is not the end of the validity date';
  end if;
  if not exists (select 1 from public.events where event_type = 'version.submitted' and details ->> 'private_link' = 'true'
                  and proposal_id = l.proposal_id) then
    raise exception 'FAIL: submission event does not mention the link';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  begin
    perform public.open_link(pg_temp.h('a'), 'page', 'Test');
    raise exception 'FAIL: a signed-in user opened a link directly';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('a'), 'page', 'Chrome 140');
  if r ->> 'status' <> 'not_available' or r ? 'pdf_path' then raise exception 'FAIL: link usable before the send %', r; end if;
  r := public.open_link(pg_temp.h('nope'), 'page', 'x');
  if r ->> 'status' <> 'not_found' then raise exception 'FAIL: unknown token %', r; end if;
  r := public.open_link('not-a-hash', 'page', 'x');
  if r ->> 'status' <> 'not_found' then raise exception 'FAIL: malformed token %', r; end if;
  perform pg_temp.as_system();
  select count(*) into v_n from public.link_visits where link_id = l.id;
  if v_n <> 1 then raise exception 'FAIL: expected one logged visit, got %', v_n; end if;
  raise notice 'PASS: submission creates the link; it shows nothing before the send; unknown tokens are not found; only the server opens links';
end $$;
reset role;

-- 2. After the mail server accepts the email the link shows the file; visits are logged without addresses.
select pg_temp.send('a', 'accepted');
reset role;
do $$
declare r jsonb; vis record;
begin
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('a'), 'page', 'Firefox 130 <script>');
  if r ->> 'status' <> 'ok' or r ->> 'pdf_path' is null or (r ->> 'version_id')::uuid <> (select v::uuid from t where k = 'a') then
    raise exception 'FAIL: link not usable after the send %', r;
  end if;
  perform pg_temp.as_system();
  -- Visits in one transaction share now(), so pick the post-send visit by its outcome, not by time.
  select * into vis from public.link_visits
   where link_id = (select id from public.proposal_links where version_id = (select v::uuid from t where k = 'a'))
     and outcome = 'ok';
  if (select count(*) from public.link_visits
       where link_id = (select id from public.proposal_links where version_id = (select v::uuid from t where k = 'a'))
         and outcome = 'ok') <> 1 then
    raise exception 'FAIL: expected exactly one ok visit';
  end if;
  if vis.browser <> 'Firefox 130 script' or vis.outcome <> 'ok' then raise exception 'FAIL: visit not logged or not cleaned: %', vis.browser; end if;
  if exists (select 1 from information_schema.columns where table_name = 'link_visits' and column_name ~ 'ip|addr') then
    raise exception 'FAIL: visits store an address';
  end if;
  -- Owner sees the link and its visits; another salesperson does not; nobody writes directly.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  if (select count(*) from public.link_visits) < 2 then raise exception 'FAIL: owner cannot see visits'; end if;
  begin
    update public.proposal_links set revoked_at = now(), revoke_reason = 'manual';
    raise exception 'FAIL: owner updated a link directly';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1702');
  if exists (select 1 from public.proposal_links) or exists (select 1 from public.link_visits) then
    raise exception 'FAIL: another salesperson sees the link';
  end if;
  raise notice 'PASS: after the send the link shows the file; visits are logged (cleaned browser type, no address); only the owner and managers see them';
end $$;
reset role;

-- 3. Expired: no file or dates; the client can ask for a new link once a day; the owner is alerted.
do $$
declare r jsonb; v_link uuid;
begin
  perform pg_temp.as_system();
  select id into v_link from public.proposal_links where token_hash = pg_temp.h('a');
  alter table public.proposal_links disable trigger proposal_links_protect;
  update public.proposal_links set expires_at = now() - interval '1 minute' where id = v_link;
  alter table public.proposal_links enable trigger proposal_links_protect;
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('a'), 'page', 'x');
  if r ->> 'status' <> 'expired' or r ? 'pdf_path' or r ? 'valid_until' or not (r ->> 'can_request')::boolean then
    raise exception 'FAIL: expired link %', r;
  end if;
  if public.request_new_link(pg_temp.h('a'), 'x') <> 'requested' then raise exception 'FAIL: request not accepted'; end if;
  if public.request_new_link(pg_temp.h('a'), 'x') <> 'already' then raise exception 'FAIL: second request same day accepted'; end if;
  r := public.open_link(pg_temp.h('a'), 'page', 'x');
  if (r ->> 'can_request')::boolean then raise exception 'FAIL: request still offered'; end if;
  perform pg_temp.as_system();
  if not exists (select 1 from public.alerts where kind = 'link.new_requested' and user_id = '00000000-0000-4000-8000-0000000c1701')
     or not exists (select 1 from public.events where event_type = 'link.new_requested' and details ->> 'link_id' = v_link::text) then
    raise exception 'FAIL: request not alerted or logged';
  end if;
  raise notice 'PASS: an expired link shows no file or dates; a new link can be requested once a day, alerting the owner';
end $$;
reset role;

-- 4. Revoking: owner or manager only, once, logged; then the link shows "revoked".
select pg_temp.make_approved('m');
reset role;
select pg_temp.send('m', 'accepted');
reset role;
do $$
declare v_link uuid; r jsonb;
begin
  perform pg_temp.as_system();
  select id into v_link from public.proposal_links where token_hash = pg_temp.h('m');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1702');
  begin
    perform public.revoke_link(v_link);
    raise exception 'FAIL: another salesperson revoked the link';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1703');
  perform public.revoke_link(v_link);
  begin
    perform public.revoke_link(v_link);
    raise exception 'FAIL: revoked twice';
  exception when sqlstate 'PX409' then null;
  end;
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('m'), 'page', 'x');
  if r ->> 'status' <> 'revoked' or r ? 'pdf_path' then raise exception 'FAIL: revoked link %', r; end if;
  perform pg_temp.as_system();
  if not exists (select 1 from public.events where event_type = 'link.revoked' and actor_id = '00000000-0000-4000-8000-0000000c1703') then
    raise exception 'FAIL: revoke not logged';
  end if;
  begin
    update public.proposal_links set revoked_at = null, revoke_reason = null, revoked_by = null where id = v_link;
    raise exception 'FAIL: a revoked link was restored';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.proposal_links set token_hash = repeat('0', 64) where id = v_link;
    raise exception 'FAIL: token changed';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: only the owner or a manager revokes a link, once, logged; a revoked link stays revoked';
end $$;
reset role;

-- 5. Reopening a sent version (wrong price) revokes its link as "replaced" in the same step.
select pg_temp.make_approved('w');
reset role;
select pg_temp.send('w', 'accepted');
reset role;
do $$
declare r jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  perform public.withdraw_version((select v::uuid from t where k = 'w'));
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('w'), 'page', 'x');
  if r ->> 'status' <> 'replaced' or r ? 'pdf_path' then raise exception 'FAIL: reopened version link %', r; end if;
  perform pg_temp.as_system();
  if not exists (select 1 from public.events where event_type = 'version.reopened_after_send'
                  and details ->> 'version_id' = (select v from t where k = 'w') and details ->> 'private_link_revoked' = 'true') then
    raise exception 'FAIL: reopen event does not record the revoked link';
  end if;
  raise notice 'PASS: reopening a sent version revokes its link as replaced, in the same transaction';
end $$;
reset role;

-- 6. A corrected address keeps the same link, now pointing at the corrected version.
select pg_temp.make_approved('b');
reset role;
select pg_temp.send('b', 'accepted');
reset role;
do $$
declare v_new uuid; r jsonb; v_d uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1701');
  v_d := (select v::uuid from t where k = 'b_d');
  perform public.record_bounce(v_d, '550 no such user');
  v_new := public.readdress_version((select v::uuid from t where k = 'b'), 'fixed@invented.example', 'fixed@invented.example');
  perform pg_temp.as_system();
  if (select version_id from public.proposal_links where token_hash = pg_temp.h('b')) <> v_new then
    raise exception 'FAIL: link not moved to the corrected version';
  end if;
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('b'), 'page', 'x');
  if r ->> 'status' <> 'not_available' then raise exception 'FAIL: link usable before the corrected send %', r; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c1703');
  perform public.decide_version(v_new, 'approved', '', false);
  perform pg_temp.as_system();
  update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example", "fixed@invented.example"]}' where key = 'test_mode';
  insert into t values ('b2', v_new::text);
  perform pg_temp.send('b2', 'accepted');
  perform pg_temp.as_server();
  r := public.open_link(pg_temp.h('b'), 'page', 'x');
  if r ->> 'status' <> 'ok' or (r ->> 'version_id')::uuid <> v_new then raise exception 'FAIL: corrected link %', r; end if;
  raise notice 'PASS: a corrected address keeps the same link, which works once the corrected version is sent';
end $$;
reset role;

\echo 0017 TESTS PASSED (rolling back test data)
rollback;
