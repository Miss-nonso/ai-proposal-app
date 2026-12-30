-- Versions, submission, approval, withdrawal and downloads (0009). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000f001', 'test.sales9a@example.test', '{"full_name":"Test Sales Nine A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000f002', 'test.sales9b@example.test', '{"full_name":"Test Sales Nine B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000f003', 'test.manager9@example.test', '{"full_name":"Test Manager Nine"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000f004', 'test.both9@example.test', '{"full_name":"Test Sales Manager Nine"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000f002');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-00000000f003';
update public.profiles set roles = '{salesperson,manager}' where id = '00000000-0000-4000-8000-00000000f004';
update public.app_settings set value = '{"enabled": false}' where key = 'self_approval';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 100000000}'::jsonb where key = 'ai_settings';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated;

-- A proposal with a code-only analysis and a saved draft, owned by p_owner.
create or replace function pg_temp.make_proposal(p_owner uuid, p_key text) returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid;
begin
  perform pg_temp.act_as(p_owner);
  select id into v_p from public.create_proposal(true);
  -- A real (finished) intake-check run, as the app does it.
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  perform set_config('role', 'authenticated', true);
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
  perform pg_temp.act_as(p_owner);
  perform public.save_draft(v_p, v_run, v_a,
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}],"basis":{"scope":"aaa"}}]'::jsonb);
  insert into t values (p_key, v_p::text);
end $$;

-- What the server writes (service role) after building the PDF.
create or replace function pg_temp.make_build(
  p_proposal uuid, p_for uuid, p_number integer, p_draft_state text default null,
  p_flags jsonb default '[]', p_warnings jsonb default '[]', p_valid_until date default null
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags)
  values (p_proposal, p_for, p_number,
    (select revision from public.proposal_intakes where proposal_id = p_proposal),
    coalesce(p_draft_state, public.draft_state(p_proposal)), '{}'::jsonb,
    p_proposal || '/' || gen_random_uuid() || '.pdf', repeat('ab', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), coalesce(p_valid_until, public.business_today() + 30),
    '[{"billing":"one_off","total_cents":100000}]', p_warnings, p_flags)
  returning id into v_id;
  return v_id;
end $$;

select pg_temp.make_proposal('00000000-0000-4000-8000-00000000f001', 'p1');
select pg_temp.make_proposal('00000000-0000-4000-8000-00000000f004', 'p2');
reset role;

-- 1. Users can't write builds or versions directly.
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
begin
  begin
    insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot, pdf_path,
      pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until, totals)
    values ((select v::uuid from t where k = 'p1'), auth.uid(), 1, 1, 'x', '{}', 'fake.pdf', repeat('0', 64), 1,
      'a@b.cd', 'A', 'a@b.cd', 'S', 'B', current_date, current_date + 1, '[]');
    raise exception 'FAIL: a salesperson wrote a build row';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.proposal_versions (proposal_id, number, created_by, intake_revision, draft_state, snapshot, pdf_path,
      pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until,
      totals, warnings, review_flags)
    values ((select v::uuid from t where k = 'p1'), 1, auth.uid(), 1, 'x', '{}', 'fake.pdf', repeat('0', 64), 1,
      'a@b.cd', 'A', 'a@b.cd', 'S', 'B', current_date, current_date + 1, '[]', '[]', '[]');
    raise exception 'FAIL: a salesperson wrote a version row';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.version_builds;
    raise exception 'FAIL: builds are readable by users';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: users cannot write builds or versions, or read builds';
end $$;
reset role;

-- 2. Submission: only the owner's own, fresh, unchanged build; review flags must be acknowledged.
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
select set_config('role', 'postgres', true) \gset ignored_
insert into t values
  ('b_other', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f002', 1)),
  ('b_stale', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 1, 'old-state')),
  ('b_flags', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 1, null,
     '[{"severity":"review","kind":"number","text":"7"}]', '[{"kind":"discount","message":"Discount above limit"}]')),
  ('b_expired', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 1, null,
     '[]', '[]', (now() at time zone 'Africa/Lagos')::date - 400));
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
declare v_id uuid;
begin
  begin
    perform public.submit_version((select v::uuid from t where k = 'b_other'), true);
    raise exception 'FAIL: submitted a build prepared for someone else';
  exception when sqlstate 'PX409' then null;
  end;
  begin
    perform public.submit_version((select v::uuid from t where k = 'b_stale'), true);
    raise exception 'FAIL: submitted a build whose draft changed';
  exception when sqlstate 'PX409' then null;
  end;
  begin
    perform public.submit_version((select v::uuid from t where k = 'b_expired'), true);
    raise exception 'FAIL: submitted with expired validity';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.submit_version((select v::uuid from t where k = 'b_flags'), false);
    raise exception 'FAIL: submitted without acknowledging review flags';
  exception when sqlstate '22023' then null;
  end;
  v_id := public.submit_version((select v::uuid from t where k = 'b_flags'), true);
  insert into t values ('v1', v_id::text);
  if (select status from public.proposals where id = (select v::uuid from t where k = 'p1')) <> 'awaiting_approval'
     or (select state from public.proposal_versions where id = v_id) <> 'in_review'
     or not (select flags_acknowledged from public.proposal_versions where id = v_id) then
    raise exception 'FAIL: submission not recorded correctly';
  end if;
  if not exists (select 1 from public.events where event_type = 'version.submitted' and details ->> 'version_id' = v_id::text
                   and details ->> 'pdf_sha256' = repeat('ab', 32)) then
    raise exception 'FAIL: submission not logged with the hash';
  end if;
  raise notice 'PASS: only a fresh, unchanged build of the owner can be submitted; flags acknowledged; logged with the hash';
end $$;

-- 3. While in review nothing can be edited or submitted again; versions are frozen even for the database owner.
do $$
declare v_d uuid := (select d.id from public.drafts d where d.proposal_id = (select v::uuid from t where k = 'p1') order by d.number desc limit 1);
begin
  begin
    perform public.edit_draft_section(v_d, 'introduction', 1, 'Introduction', '[{"type":"paragraph","text":"Sneaky"}]', '[]', '{}');
    raise exception 'FAIL: edited a section while in review';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: sections cannot be edited while in review';
end $$;
reset role;
do $$
declare v_id uuid := (select v::uuid from t where k = 'v1');
begin
  begin
    update public.proposal_versions set pdf_sha256 = repeat('cd', 32) where id = v_id;
    raise exception 'FAIL: a version hash was changed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.proposal_versions set state = 'superseded' where id = v_id;
    raise exception 'FAIL: in review went straight to superseded';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.proposal_versions where id = v_id;
    raise exception 'FAIL: a version was deleted';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: versions are immutable (content, state path, deletion)';
end $$;

-- 4. Approval: managers only; changes need a comment; warnings must be acknowledged; old screens can't approve.
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
begin
  begin
    perform public.decide_version((select v::uuid from t where k = 'v1'), 'approved', '', true);
    raise exception 'FAIL: a salesperson approved';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a salesperson cannot approve';
end $$;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f003') \gset ignored_
do $$
declare v_id uuid := (select v::uuid from t where k = 'v1');
begin
  begin
    perform public.decide_version(v_id, 'changes_requested', ' ', false);
    raise exception 'FAIL: changes requested without a comment';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.decide_version(v_id, 'approved', '', false);
    raise exception 'FAIL: approved without acknowledging the price warning';
  exception when sqlstate '22023' then null;
  end;
  perform public.decide_version(v_id, 'approved', '', true);
  begin
    perform public.decide_version(v_id, 'changes_requested', 'Too late', false);
    raise exception 'FAIL: decided twice (old screen)';
  exception when sqlstate 'PX409' then null;
  end;
  if (select status from public.proposals where id = (select v::uuid from t where k = 'p1')) <> 'approved'
     or (select count(*) from public.approvals where version_id = v_id and decision = 'approved'
           and warnings_acknowledged and not self_approval and pdf_sha256 = repeat('ab', 32)) <> 1 then
    raise exception 'FAIL: approval not recorded correctly';
  end if;
  if not exists (select 1 from public.events where event_type = 'version.approved' and details ->> 'version_id' = v_id::text) then
    raise exception 'FAIL: approval not logged';
  end if;
  raise notice 'PASS: approval records the version and hash; comment, warnings and stale screens enforced; logged';
end $$;
reset role;
do $$
begin
  begin
    update public.approvals set comment = 'edited' where version_id = (select v::uuid from t where k = 'v1');
    raise exception 'FAIL: an approval was changed';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: approvals are append-only';
end $$;

-- 5. Downloads: final copy only when approved; refusals and downloads are logged; other salespeople see nothing.
select pg_temp.act_as('00000000-0000-4000-8000-00000000f002') \gset ignored_
do $$
declare r record;
begin
  select * into r from public.record_version_download((select v::uuid from t where k = 'v1'), true);
  if r.allowed or r.pdf_path is not null then raise exception 'FAIL: another salesperson could download'; end if;
  if (select count(*) from public.proposal_versions) <> 0 then raise exception 'FAIL: another salesperson can see versions'; end if;
  raise notice 'PASS: another salesperson cannot see or download the version';
end $$;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
declare r record;
begin
  select * into r from public.record_version_download((select v::uuid from t where k = 'v1'), true);
  if not r.allowed or r.pdf_sha256 <> repeat('ab', 32) then raise exception 'FAIL: approved download refused'; end if;
  if not exists (select 1 from public.events where event_type = 'version.downloaded') then
    raise exception 'FAIL: download not logged';
  end if;
  raise notice 'PASS: the approved version downloads and the download is logged';
end $$;

-- 6. Reopen after approval supersedes it; request changes needs resubmission with a new number.
do $$
declare v_p uuid := (select v::uuid from t where k = 'p1'); v_out text;
begin
  v_out := public.withdraw_version((select v::uuid from t where k = 'v1'));
  if v_out <> 'superseded' or (select status from public.proposals where id = v_p) <> 'draft' then
    raise exception 'FAIL: reopen did not supersede the approval';
  end if;
  raise notice 'PASS: reopening an approved version supersedes it and returns to draft';
end $$;
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
select set_config('role', 'postgres', true) \gset ignored_
insert into t values
  ('b_dup', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 1)),
  ('b2', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 2));
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
declare v_id uuid; r record;
begin
  begin
    perform public.submit_version((select v::uuid from t where k = 'b_dup'), false);
    raise exception 'FAIL: reused version number 1';
  exception when sqlstate 'PX409' then null;
  end;
  v_id := public.submit_version((select v::uuid from t where k = 'b2'), false);
  insert into t values ('v2', v_id::text);
  select * into r from public.record_version_download(v_id, true);
  if r.allowed or r.reason <> 'not_approved' then raise exception 'FAIL: final download of an unapproved version'; end if;
  if not exists (select 1 from public.events where event_type = 'version.download_refused' and details ->> 'version_id' = v_id::text) then
    raise exception 'FAIL: refused download not logged';
  end if;
  raise notice 'PASS: version numbers never repeat; unapproved final downloads are refused and logged';
end $$;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f003') \gset ignored_
do $$
begin
  perform public.decide_version((select v::uuid from t where k = 'v2'), 'changes_requested', 'Fix the timeline', false);
  if (select status from public.proposals where id = (select v::uuid from t where k = 'p1')) <> 'changes_requested' then
    raise exception 'FAIL: changes requested not applied';
  end if;
  raise notice 'PASS: request changes returns the proposal to the salesperson';
end $$;

-- 7. Withdrawing from review returns to draft and cancels the review.
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
select set_config('role', 'postgres', true) \gset ignored_
insert into t values ('b3', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 3));
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
do $$
declare v_id uuid := public.submit_version((select v::uuid from t where k = 'b3'), false);
begin
  insert into t values ('v3', v_id::text);
  if public.withdraw_version(v_id) <> 'withdrawn' then raise exception 'FAIL: withdraw'; end if;
  perform public.edit_draft_section((select d.id from public.drafts d where d.proposal_id = (select v::uuid from t where k = 'p1') order by d.number desc limit 1), 'introduction', 1,
    'Introduction', '[{"type":"paragraph","text":"Edited after withdrawing"}]', '[]', '{}');
end $$;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f003') \gset ignored_
do $$
begin
  begin
    perform public.decide_version((select v::uuid from t where k = 'v3'), 'approved', '', false);
    raise exception 'FAIL: approved a withdrawn version (old screen)';
  exception when sqlstate 'PX409' then null;
  end;
  raise notice 'PASS: withdrawing cancels the review, allows edits, and an old screen cannot approve';
end $$;

-- 8. Self-approval refused unless enabled, then labelled; expired validity blocks approval.
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f004') \gset ignored_
select set_config('role', 'postgres', true) \gset ignored_
insert into t values ('b4', pg_temp.make_build((select v::uuid from t where k = 'p2'), '00000000-0000-4000-8000-00000000f004', 1));
select pg_temp.act_as('00000000-0000-4000-8000-00000000f004') \gset ignored_
do $$
declare v_id uuid := public.submit_version((select v::uuid from t where k = 'b4'), false);
begin
  insert into t values ('v4', v_id::text);
  begin
    perform public.decide_version(v_id, 'approved', '', false);
    raise exception 'FAIL: self-approval allowed while switched off';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
update public.app_settings set value = '{"enabled": true}' where key = 'self_approval';
alter table public.proposal_versions disable trigger proposal_versions_protect;
update public.proposal_versions set valid_until = public.business_today() - 1 where id = (select v::uuid from t where k = 'v4');
alter table public.proposal_versions enable trigger proposal_versions_protect;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f004') \gset ignored_
do $$
declare v_id uuid := (select v::uuid from t where k = 'v4');
begin
  begin
    perform public.decide_version(v_id, 'approved', '', false);
    raise exception 'FAIL: approved after the price validity ended';
  exception when sqlstate '22023' then null;
  end;
end $$;
reset role;
alter table public.proposal_versions disable trigger proposal_versions_protect;
update public.proposal_versions set valid_until = public.business_today() + 10 where id = (select v::uuid from t where k = 'v4');
alter table public.proposal_versions enable trigger proposal_versions_protect;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f004') \gset ignored_
do $$
declare v_id uuid := (select v::uuid from t where k = 'v4');
begin
  perform public.decide_version(v_id, 'approved', '', false);
  if not (select self_approval from public.approvals where version_id = v_id)
     or not exists (select 1 from public.events where event_type = 'version.approved'
                      and details ->> 'version_id' = v_id::text and summary like '%(self-approval)%') then
    raise exception 'FAIL: self-approval not labelled';
  end if;
  raise notice 'PASS: self-approval refused when off, labelled and logged when on; expired validity blocks approval';
end $$;

-- 9. If the event log fails, the approval does not happen.
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
select set_config('role', 'postgres', true) \gset ignored_
insert into t values ('b5', pg_temp.make_build((select v::uuid from t where k = 'p1'), '00000000-0000-4000-8000-00000000f001', 4));
select pg_temp.act_as('00000000-0000-4000-8000-00000000f001') \gset ignored_
insert into t select 'v5', public.submit_version((select v::uuid from t where k = 'b5'), false)::text;
reset role;
update public.app_settings set value = jsonb_build_object('targets', '["logging"]'::jsonb, 'expires_at', now() + interval '5 minutes')
 where key = 'failure_switch';
select pg_temp.act_as('00000000-0000-4000-8000-00000000f003') \gset ignored_
do $$
begin
  begin
    perform public.decide_version((select v::uuid from t where k = 'v5'), 'approved', '', false);
    raise exception 'FAIL: approved while logging was failing';
  exception when sqlstate 'P0001' then null;
  end;
  if (select state from public.proposal_versions where id = (select v::uuid from t where k = 'v5')) <> 'in_review'
     or exists (select 1 from public.approvals where version_id = (select v::uuid from t where k = 'v5')) then
    raise exception 'FAIL: approval saved without its log entry';
  end if;
  raise notice 'PASS: a logging failure aborts the approval';
end $$;

rollback;
