-- Removal requests, restore and permanent deletion (0023). Invented data only. Rolls back.
\set ON_ERROR_STOP on
begin;

-- c2301 salesperson A (owner), c2302 salesperson B, c2303 manager, c2304 admin.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2301', 'test.sales23a@example.test', '{"full_name":"Test Sales TwentyThree A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2302', 'test.sales23b@example.test', '{"full_name":"Test Sales TwentyThree B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2303', 'test.manager23@example.test', '{"full_name":"Test Manager TwentyThree"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2304', 'test.admin23@example.test', '{"full_name":"Test Admin TwentyThree"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c2301', '00000000-0000-4000-8000-0000000c2302');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c2303';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c2304';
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
  select encode(sha256(convert_to('tok-' || p_key, 'UTF8')), 'hex')
$$;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- A version owned by salesperson A, in review (p_decide false) or approved by the manager; link created at submission.
create or replace function pg_temp.make_version(p_key text, p_decide boolean default true) returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid; v_b uuid; v_v uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  select id into v_p from public.create_proposal(true);
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  update public.proposal_intakes set client_email = 'Client@Invented.example', company_name = 'Invented Removal Co ' || p_key
   where proposal_id = v_p;
  update public.proposals set company_name = 'Invented Removal Co ' || p_key where id = v_p;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c2301' and status = 'reserved';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  perform set_config('role', 'postgres', true);
  insert into public.attachments (proposal_id, file_name, purpose, mime_type, size_bytes, storage_path, status, uploaded_by)
  values (v_p, 'brief.txt', 'supporting', 'text/plain', 10, v_p || '/brief-' || p_key || '.txt', 'read', '00000000-0000-4000-8000-0000000c2301');
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags, link_token_hash)
  values (v_p, '00000000-0000-4000-8000-0000000c2301', 1,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || p_key || '.pdf', repeat('cd', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]',
    pg_temp.h(p_key))
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
    perform public.decide_version(v_v, 'approved', '', false);
  end if;
  perform set_config('role', 'postgres', true);
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text);
end $$;

-- Sends the version (accepted by the mail server) and records one visit to its link.
create or replace function pg_temp.send(p_key text) returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  perform pg_temp.as_server();
  perform public.finish_delivery(r.delivery_id, 'accepted', '250 OK', '');
  perform public.open_link(pg_temp.h(p_key), 'page', 'Test browser');
  perform set_config('role', 'postgres', true);
end $$;

select pg_temp.make_version('rev', false);   -- in review
select pg_temp.make_version('apr');          -- approved, not sent
select pg_temp.make_version('snt');          -- sent: removed and later deleted
select pg_temp.send('snt');
select pg_temp.make_version('kep');          -- sent: must survive the purge untouched
select pg_temp.send('kep');
reset role;

-- 1. Requests: who may ask, the reason, one at a time, cancelling, refusing.
do $$
declare v_p uuid := (select v::uuid from t where k = 'rev_p'); v_e text; v_alerts integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2302');
  v_e := pg_temp.err(format('select public.request_proposal_removal(%L, %L)', v_p, 'Not mine'));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson asked to remove a proposal they can''t see (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  v_e := pg_temp.err(format('select public.request_proposal_removal(%L, %L)', v_p, ' x '));
  if v_e <> '22023' then raise exception 'FAIL: a too-short reason was accepted (%)', v_e; end if;
  v_alerts := (select count(*) from public.alerts where proposal_id = v_p);
  perform public.request_proposal_removal(v_p, 'Created by mistake (invented)');
  v_e := pg_temp.err(format('select public.request_proposal_removal(%L, %L)', v_p, 'Again please'));
  if v_e <> 'PX409' then raise exception 'FAIL: a second request was accepted (%)', v_e; end if;

  perform set_config('role', 'postgres', true);
  if (select removal_requested_by from public.proposals where id = v_p) <> '00000000-0000-4000-8000-0000000c2301'
     or not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.removal_requested')
     or not exists (select 1 from public.alerts where proposal_id = v_p and kind = 'proposal.removal_requested'
                     and user_id = '00000000-0000-4000-8000-0000000c2304') then
    raise exception 'FAIL: request not recorded, logged or sent to the admin';
  end if;

  -- The manager can see it but did not ask: can't cancel. The admin refuses only with a reason.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
  v_e := pg_temp.err(format('select public.cancel_proposal_removal_request(%L)', v_p));
  if v_e <> '42501' then raise exception 'FAIL: someone other than the requester cancelled (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.admin_decide_proposal_removal(%L, true, %L)', v_p, ''));
  if v_e <> '42501' then raise exception 'FAIL: a manager decided a removal (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.admin_decide_proposal_removal(%L, false, %L)', v_p, ''));
  if v_e <> '22023' then raise exception 'FAIL: refused without a reason (%)', v_e; end if;
  perform public.admin_decide_proposal_removal(v_p, false, 'Still needed for the invented client');
  perform set_config('role', 'postgres', true);
  if (select removal_requested_at from public.proposals where id = v_p) is not null
     or (select status from public.proposals where id = v_p) <> 'awaiting_approval'
     or not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.removal_refused')
     or not exists (select 1 from public.alerts where proposal_id = v_p and kind = 'proposal.removal_refused'
                     and user_id = '00000000-0000-4000-8000-0000000c2301') then
    raise exception 'FAIL: refusal did not clear the request, log it and tell the owner';
  end if;

  -- Ask again, then the requester cancels.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  perform public.request_proposal_removal(v_p, 'Created by mistake (invented)');
  perform public.cancel_proposal_removal_request(v_p);
  perform set_config('role', 'postgres', true);
  if (select removal_requested_at from public.proposals where id = v_p) is not null
     or not exists (select 1 from public.events where proposal_id = v_p and event_type = 'proposal.removal_request_cancelled') then
    raise exception 'FAIL: cancel did not clear and log the request';
  end if;
  raise notice 'PASS: anyone who can see a proposal asks with a reason, once at a time; only the requester cancels; only an admin decides, refusing with a reason; all logged and alerted';
end $$;

-- 2. Approving hides it from everyone, cancels the review or approval, stops the link, and blocks every action.
do $$
declare
  v_rev uuid := (select v::uuid from t where k = 'rev_p');
  v_apr uuid := (select v::uuid from t where k = 'apr_p');
  v_snt uuid := (select v::uuid from t where k = 'snt_p');
  v_e text; v_n integer; r record; v_u uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
  perform public.request_proposal_removal(v_rev, 'Duplicate of another invented proposal');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  perform public.admin_decide_proposal_removal(v_rev, true, 'Agreed');
  perform public.admin_remove_proposal(v_apr, 'Client cancelled (invented)');
  perform public.admin_remove_proposal(v_snt, 'Must be taken out (invented)');

  perform set_config('role', 'postgres', true);
  if (select string_agg(status || ':' || removed_status, ',' order by reference) from public.proposals where id in (v_rev, v_apr, v_snt))
     <> 'removed:draft,removed:draft,removed:accepted_by_provider' then
    raise exception 'FAIL: wrong status or restore status (%)',
      (select string_agg(status || ':' || coalesce(removed_status, '-'), ',' order by reference) from public.proposals where id in (v_rev, v_apr, v_snt));
  end if;
  if (select state from public.proposal_versions where proposal_id = v_rev) <> 'withdrawn'
     or (select state from public.proposal_versions where proposal_id = v_apr) <> 'superseded'
     or (select state from public.proposal_versions where proposal_id = v_snt) <> 'approved' then
    raise exception 'FAIL: the review or approval was not cancelled (or a sent version was changed)';
  end if;
  if exists (select 1 from public.proposal_links where proposal_id in (v_rev, v_apr, v_snt) and revoked_at is null) then
    raise exception 'FAIL: a private link still works';
  end if;
  if (select purge_after - removed_at from public.proposals where id = v_snt) <> interval '30 days' then
    raise exception 'FAIL: deletion date is not 30 days after removal';
  end if;
  if (select count(*) from public.events where proposal_id in (v_rev, v_apr, v_snt) and event_type = 'proposal.removed') <> 3 then
    raise exception 'FAIL: removals not logged';
  end if;

  -- Hidden from the owner, the manager and the admin; the admin sees them only in the Removed list.
  foreach v_u in array array['00000000-0000-4000-8000-0000000c2301', '00000000-0000-4000-8000-0000000c2303', '00000000-0000-4000-8000-0000000c2304']::uuid[] loop
    perform pg_temp.act_as(v_u);
    if exists (select 1 from public.proposals where id in (v_rev, v_apr, v_snt))
       or exists (select 1 from public.proposal_intakes where proposal_id in (v_rev, v_apr, v_snt))
       or exists (select 1 from public.proposal_versions where proposal_id in (v_rev, v_apr, v_snt)) then
      raise exception 'FAIL: a removed proposal is still visible to %', v_u;
    end if;
  end loop;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  if (select count(*) from public.admin_removed_proposals() where id in (v_rev, v_apr, v_snt)) <> 3 then
    raise exception 'FAIL: the admin''s Removed list is incomplete';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
  v_e := pg_temp.err('select * from public.admin_removed_proposals()');
  if v_e <> '42501' then raise exception 'FAIL: a manager read the Removed list (%)', v_e; end if;

  -- Nothing can happen to it: no edit, no request, no send.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  if public.can_edit_proposal(v_rev) then raise exception 'FAIL: a removed proposal is editable'; end if;
  v_e := pg_temp.err(format('select public.request_proposal_removal(%L, %L)', v_rev, 'Again please'));
  if v_e <> '42501' then raise exception 'FAIL: a removed proposal accepted a request (%)', v_e; end if;
  begin
    select * into r from public.start_delivery((select v::uuid from t where k = 'apr'), repeat('cd', 32), 'invented.example');
    if r.ok then raise exception 'FAIL: a removed proposal was sent'; end if;
  exception when others then
    if sqlerrm like 'FAIL:%' then raise; end if;
  end;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.admin_remove_proposal(%L, %L)', v_rev, 'Twice'));
  if v_e <> 'PX409' then raise exception 'FAIL: removed twice (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
  v_e := pg_temp.err(format('select public.admin_remove_proposal(%L, %L)', (select v from t where k = 'kep_p'), 'Not an admin'));
  if v_e <> '42501' then raise exception 'FAIL: a manager removed a proposal (%)', v_e; end if;
  raise notice 'PASS: approval hides it from everyone (admins see the Removed list only), withdraws the review or approval, stops the link and blocks edits, sends and repeat removals';
end $$;

-- 3. A send in progress blocks removal.
do $$
declare r record; v_e text;
begin
  perform pg_temp.make_version('ing');
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  select * into r from public.start_delivery((select v::uuid from t where k = 'ing'), repeat('cd', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send not started (%)', r.reason; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.admin_remove_proposal(%L, %L)', (select v from t where k = 'ing_p'), 'During a send'));
  if v_e <> 'PX409' then raise exception 'FAIL: removed during a send (%)', v_e; end if;
  raise notice 'PASS: a proposal with a send in progress or unconfirmed can''t be removed';
end $$;

-- 4. Restore within 30 days; not after; admins only.
do $$
declare v_rev uuid := (select v::uuid from t where k = 'rev_p'); v_apr uuid := (select v::uuid from t where k = 'apr_p'); v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  v_e := pg_temp.err(format('select public.admin_restore_proposal(%L)', v_rev));
  if v_e <> '42501' then raise exception 'FAIL: a salesperson restored (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  if public.admin_restore_proposal(v_rev) <> 'draft' then raise exception 'FAIL: restored to the wrong status'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  if not exists (select 1 from public.proposals where id = v_rev and status = 'draft' and removed_at is null and purge_after is null)
     or not public.can_edit_proposal(v_rev) then
    raise exception 'FAIL: the restored proposal is not back for its owner';
  end if;

  perform set_config('role', 'postgres', true);
  update public.proposals set removed_at = now() - interval '31 days', purge_after = now() - interval '1 day' where id = v_apr;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.admin_restore_proposal(%L)', v_apr));
  if v_e <> 'PX409' then raise exception 'FAIL: restored after the 30 days (%)', v_e; end if;
  perform set_config('role', 'postgres', true);
  if not exists (select 1 from public.events where proposal_id = v_rev and event_type = 'proposal.restored') then
    raise exception 'FAIL: restore not logged';
  end if;
  raise notice 'PASS: an admin restores within 30 days (back to Draft after a cancelled review); not after; others can''t';
end $$;

-- 5. Permanent deletion: server only, only when due, every row of that proposal, nothing else; the log stays.
do $$
declare
  v_snt uuid := (select v::uuid from t where k = 'snt_p');
  v_kep uuid := (select v::uuid from t where k = 'kep_p');
  v_due jsonb; v_e text; v_events integer; v_counts jsonb; v_keep text; v_after text;
begin
  -- Not yet due.
  perform pg_temp.as_server();
  v_e := pg_temp.err(format('select public.purge_removed_proposal(%L)', v_snt));
  if v_e <> 'PX409' then raise exception 'FAIL: deleted before the 30 days (%)', v_e; end if;
  if exists (select 1 from jsonb_array_elements(public.purge_due_proposals()) x where (x ->> 'id')::uuid = v_snt) then
    raise exception 'FAIL: listed as due before the 30 days';
  end if;

  perform set_config('role', 'postgres', true);
  update public.proposals set removed_at = now() - interval '31 days', purge_after = now() - interval '1 day' where id = v_snt;

  -- The guards still refuse deletes outside the purge, even with the setting pointing at a due proposal.
  v_e := pg_temp.err(format('delete from public.proposal_versions where proposal_id = %L', v_snt));
  if v_e <> '42501' then raise exception 'FAIL: a version was deleted outside the purge (%)', v_e; end if;
  perform set_config('app.purge_proposal', v_snt::text, true);
  v_e := pg_temp.err(format('delete from public.deliveries where proposal_id = %L', v_kep));
  if v_e <> '42501' then raise exception 'FAIL: another proposal''s delivery was deletable during a purge (%)', v_e; end if;
  perform set_config('app.purge_proposal', '', true);

  select string_agg(format('%s=%s', k, n), ',' order by k) into v_keep from (
    select 'versions' k, count(*) n from public.proposal_versions where proposal_id = v_kep
    union all select 'links', count(*) from public.proposal_links where proposal_id = v_kep
    union all select 'visits', count(*) from public.link_visits where link_id in (select id from public.proposal_links where proposal_id = v_kep)
    union all select 'deliveries', count(*) from public.deliveries where proposal_id = v_kep
    union all select 'approvals', count(*) from public.approvals where proposal_id = v_kep
    union all select 'drafts', count(*) from public.drafts where proposal_id = v_kep
    union all select 'files', count(*) from public.attachments where proposal_id = v_kep
    union all select 'intake', count(*) from public.proposal_intakes where proposal_id = v_kep
    union all select 'events', count(*) from public.events where proposal_id = v_kep) x;
  v_events := (select count(*) from public.events where proposal_id = v_snt);

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.purge_removed_proposal(%L)', v_snt));
  if v_e <> '42501' then raise exception 'FAIL: an admin called the purge directly (%)', v_e; end if;
  v_e := pg_temp.err('select public.purge_due_proposals()');
  if v_e <> '42501' then raise exception 'FAIL: an admin listed purge files (%)', v_e; end if;

  perform pg_temp.as_server();
  select x into v_due from jsonb_array_elements(public.purge_due_proposals()) x where (x ->> 'id')::uuid = v_snt;
  if v_due is null or jsonb_array_length(v_due -> 'files') <> 2
     or not (v_due -> 'files') @> jsonb_build_array(jsonb_build_object('bucket', 'proposal-files', 'path', v_snt || '/brief-snt.txt'))
     or not (v_due -> 'files') @> jsonb_build_array(jsonb_build_object('bucket', 'proposal-versions', 'path', v_snt || '/snt.pdf')) then
    raise exception 'FAIL: due list or its files are wrong (%)', v_due;
  end if;
  v_counts := public.purge_removed_proposal(v_snt);

  perform set_config('role', 'postgres', true);
  if (v_counts ->> 'versions')::int <> 1 or (v_counts ->> 'deliveries')::int <> 1 or (v_counts ->> 'link_visits')::int < 1 then
    raise exception 'FAIL: purge counts wrong (%)', v_counts;
  end if;
  if exists (select 1 from public.proposal_versions where proposal_id = v_snt)
     or exists (select 1 from public.version_builds where proposal_id = v_snt)
     or exists (select 1 from public.proposal_links where proposal_id = v_snt)
     or exists (select 1 from public.deliveries where proposal_id = v_snt)
     or exists (select 1 from public.approvals where proposal_id = v_snt)
     or exists (select 1 from public.alerts where proposal_id = v_snt)
     or exists (select 1 from public.drafts where proposal_id = v_snt)
     or exists (select 1 from public.ai_runs where proposal_id = v_snt)
     or exists (select 1 from public.attachments where proposal_id = v_snt)
     or exists (select 1 from public.proposal_line_items where proposal_id = v_snt)
     or exists (select 1 from public.proposal_intakes where proposal_id = v_snt) then
    raise exception 'FAIL: rows of the deleted proposal remain';
  end if;
  if not exists (select 1 from public.proposals where id = v_snt and status = 'removed' and purged_at is not null
                  and company_name = '' and reference like 'PRO-%') then
    raise exception 'FAIL: the stub is missing or still holds the client name';
  end if;
  if (select count(*) from public.events where proposal_id = v_snt) <> v_events + 1
     or not exists (select 1 from public.events where proposal_id = v_snt and event_type = 'proposal.deleted_permanently') then
    raise exception 'FAIL: the event log was changed (or the deletion not logged)';
  end if;
  select string_agg(format('%s=%s', k, n), ',' order by k) into v_after from (
    select 'versions' k, count(*) n from public.proposal_versions where proposal_id = v_kep
    union all select 'links', count(*) from public.proposal_links where proposal_id = v_kep
    union all select 'visits', count(*) from public.link_visits where link_id in (select id from public.proposal_links where proposal_id = v_kep)
    union all select 'deliveries', count(*) from public.deliveries where proposal_id = v_kep
    union all select 'approvals', count(*) from public.approvals where proposal_id = v_kep
    union all select 'drafts', count(*) from public.drafts where proposal_id = v_kep
    union all select 'files', count(*) from public.attachments where proposal_id = v_kep
    union all select 'intake', count(*) from public.proposal_intakes where proposal_id = v_kep
    union all select 'events', count(*) from public.events where proposal_id = v_kep) x;
  if v_after <> v_keep then raise exception 'FAIL: another proposal was touched (% → %)', v_keep, v_after; end if;

  perform pg_temp.as_server();
  v_e := pg_temp.err(format('select public.purge_removed_proposal(%L)', v_snt));
  if v_e <> 'PX409' then raise exception 'FAIL: purged twice (%)', v_e; end if;
  perform set_config('role', 'postgres', true);
  v_e := pg_temp.err(format('delete from public.events where proposal_id = %L', v_snt));
  if v_e <> '42501' then raise exception 'FAIL: the event log could be deleted (%)', v_e; end if;
  raise notice 'PASS: permanent deletion is server-only and only when due; removes every row of that proposal and nothing else (a sent proposal next to it is untouched); keeps a stub without the client name; the event log stays and records it';
end $$;

-- 6. With logging failing, requests and removals fail and change nothing.
do $$
declare v_kep uuid := (select v::uuid from t where k = 'kep_p'); v_e text;
begin
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = jsonb_build_object('targets', jsonb_build_array('logging'), 'expires_at', now() + interval '5 minutes')
   where key = 'failure_switch';
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2301');
  v_e := pg_temp.err(format('select public.request_proposal_removal(%L, %L)', v_kep, 'While logging fails'));
  if v_e = 'none' then raise exception 'FAIL: a request succeeded while logging failed'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2304');
  v_e := pg_temp.err(format('select public.admin_remove_proposal(%L, %L)', v_kep, 'While logging fails'));
  if v_e = 'none' then raise exception 'FAIL: a removal succeeded while logging failed'; end if;
  perform set_config('role', 'postgres', true);
  if exists (select 1 from public.proposals where id = v_kep and (status = 'removed' or removal_requested_at is not null))
     or exists (select 1 from public.proposal_links where proposal_id = v_kep and revoked_at is not null) then
    raise exception 'FAIL: a failed request or removal left changes';
  end if;
  update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
  raise notice 'PASS: with logging failing, requests and removals fail and leave nothing behind';
end $$;

-- 7. Reassigning all of someone's proposals leaves removed ones alone.
do $$
declare r jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2303');
  r := public.reassign_all_proposals('00000000-0000-4000-8000-0000000c2301', '00000000-0000-4000-8000-0000000c2302', 'Invented hand-over');
  perform set_config('role', 'postgres', true);
  if exists (select 1 from public.proposals where status = 'removed' and owner_id = '00000000-0000-4000-8000-0000000c2302') then
    raise exception 'FAIL: a removed proposal was reassigned';
  end if;
  if (select owner_id from public.proposals where id = (select v::uuid from t where k = 'kep_p')) <> '00000000-0000-4000-8000-0000000c2302' then
    raise exception 'FAIL: a visible proposal was not reassigned (%)', r;
  end if;
  raise notice 'PASS: reassigning all of someone''s proposals skips removed ones';
end $$;

rollback;
