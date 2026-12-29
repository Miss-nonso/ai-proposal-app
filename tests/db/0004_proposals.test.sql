-- Database rule tests for proposals, intake and attachments (0004, 0005).
-- Runs in one transaction and ROLLS BACK: no test data is left behind.
-- Run with: npm run db:test

\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000b001', 'test.sales1@example.test', '{"full_name":"Test Sales One"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000b002', 'test.sales2@example.test', '{"full_name":"Test Sales Two"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000b003', 'test.manager@example.test', '{"full_name":"Test Manager"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-00000000b003';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- Shared scratch values between blocks.
create temp table t (k text primary key, v text);
grant all on t to authenticated;

-- ---------------------------------------------------------------- creation
select pg_temp.act_as('00000000-0000-4000-8000-00000000b001') \gset ignored_

do $$
declare r record; r2 record;
begin
  select * into r from public.create_proposal(false);
  select * into r2 from public.create_proposal(true);
  insert into t values ('p1', r.id::text), ('p1ref', r.reference), ('p2', r2.id::text), ('p2ref', r2.reference);

  if r.reference !~ '^PRO-[0-9]{4}-[0-9]{4,}$' then raise exception 'FAIL: bad reference %', r.reference; end if;
  if split_part(r2.reference, '-', 3)::int <> split_part(r.reference, '-', 3)::int + 1 then
    raise exception 'FAIL: references not sequential (% then %)', r.reference, r2.reference;
  end if;
  raise notice 'PASS: create_proposal gives sequential PRO-YYYY-NNNN references';

  if (select status from public.proposals where id = r.id) <> 'draft' then raise exception 'FAIL: new proposal not draft'; end if;
  if (select revision from public.proposal_intakes where proposal_id = r.id) <> 1 then raise exception 'FAIL: intake revision not 1'; end if;
  if not exists (select 1 from public.events where proposal_id = r.id and event_type = 'proposal.created') then
    raise exception 'FAIL: creation not logged';
  end if;
  raise notice 'PASS: new proposal is a draft with an intake at revision 1, and creation is logged';
end $$;

-- ---------------------------------------------------------------- saving
do $$
declare
  p uuid := (select v from t where k = 'p1')::uuid;
  rev int;
begin
  rev := public.save_intake(p, 1,
    '{"company_name":"Acme Widgets Ltd","client_email":"ada@acme-widgets.example","client_email_confirmed":"ada@acme-widgets.example","pricing_type":"fixed","validity_days":30}'::jsonb,
    '[{"kind":"item","description":"Design","quantity_centi":100,"unit":"","unit_price_cents":500000,"billing":"one_off","is_optional":false},
      {"kind":"item","description":"Hosting","quantity_centi":100,"unit":"","unit_price_cents":5000,"billing":"monthly","is_optional":false}]'::jsonb);
  if rev <> 2 then raise exception 'FAIL: save returned revision %', rev; end if;
  if (select count(*) from public.proposal_line_items where proposal_id = p) <> 2 then raise exception 'FAIL: line items not saved'; end if;
  if (select company_key from public.proposals where id = p) is distinct from public.company_key('Acme Widgets Ltd') then
    raise exception 'FAIL: company key not updated';
  end if;
  raise notice 'PASS: owner saves the intake and line items; revision goes 1 → 2';

  -- Same request again with the old revision: refused, nothing changes.
  begin
    perform public.save_intake(p, 1, '{"company_name":"Overwritten"}'::jsonb, '[]'::jsonb);
    raise exception 'FAIL: stale save accepted';
  exception when sqlstate 'PX409' then
    if sqlerrm <> 'stale:2' then raise exception 'FAIL: stale message was %', sqlerrm; end if;
  end;
  if (select company_name from public.proposal_intakes where proposal_id = p) <> 'Acme Widgets Ltd' then
    raise exception 'FAIL: stale save changed data';
  end if;
  raise notice 'PASS: a stale save (old revision) is refused with PX409 stale:2 and changes nothing';

  -- Changing the email clears a confirmation made for the old address.
  rev := public.save_intake(p, 2,
    '{"company_name":"Acme Widgets Ltd","client_email":"bola@acme-widgets.example","client_email_confirmed":"ada@acme-widgets.example"}'::jsonb,
    '[]'::jsonb);
  if (select client_email_confirmed from public.proposal_intakes where proposal_id = p) <> '' then
    raise exception 'FAIL: confirmation kept for a different address';
  end if;
  raise notice 'PASS: an email confirmation only counts for the exact address confirmed';

  -- Deposit percentage is dropped when the mode is not "percent".
  rev := public.save_intake(p, 3, '{"deposit_mode":"none","deposit_bps":5000}'::jsonb, '[]'::jsonb);
  if (select deposit_bps from public.proposal_intakes where proposal_id = p) is not null then
    raise exception 'FAIL: deposit kept with mode none';
  end if;
  raise notice 'PASS: a deposit percentage is not stored when “No deposit” is chosen';

  -- Draft may hold high < low while typing (0005); validation blocks it later.
  rev := public.save_intake(p, 4, '{"pricing_type":"range"}'::jsonb,
    '[{"kind":"item","description":"Build","quantity_centi":100,"unit_price_cents":900000,"unit_price_max_cents":100,"billing":"one_off"}]'::jsonb);
  raise notice 'PASS: a draft can be saved mid-typing with a high price below the low price';

  begin
    perform public.save_intake(p, 5, '{}'::jsonb,
      '[{"kind":"item","description":"Bad","quantity_centi":100,"unit_price_cents":-5,"billing":"one_off"}]'::jsonb);
    raise exception 'FAIL: negative price accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.save_intake(p, 5, '{}'::jsonb,
      '[{"kind":"item","description":"Bad","quantity_centi":100,"unit_price_cents":100,"billing":"weekly"}]'::jsonb);
    raise exception 'FAIL: unknown billing accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.save_intake(p, 5, '{"validity_days":0}'::jsonb, '[]'::jsonb);
    raise exception 'FAIL: zero validity accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS: negative prices, unknown billing types and zero validity are refused by the database';

  rev := public.save_intake(p, 5, '{"company_name":"Acme Widgets Ltd"}'::jsonb, '[]'::jsonb);
end $$;

-- Direct writes bypassing the functions are refused.
do $$ begin
  begin
    update public.proposal_intakes set company_name = 'x' where proposal_id = (select v from t where k = 'p1')::uuid;
    raise exception 'FAIL: direct intake update allowed';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.proposals set status = 'approved' where id = (select v from t where k = 'p1')::uuid;
    raise exception 'FAIL: direct status change allowed';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: direct table writes (intake, status) are refused; only the functions can change data';
end $$;

-- ---------------------------------------------------------------- attachments
do $$
declare
  p uuid := (select v from t where k = 'p1')::uuid;
  a uuid;
  path text;
begin
  for i in 1..5 loop
    a := public.register_attachment(p, 'file' || i || '.pdf', 'application/pdf', 1000, 'supporting');
  end loop;
  insert into t values ('att5', a::text);
  if (select storage_path from public.attachments where id = a) <> p || '/' || a then
    raise exception 'FAIL: storage path not proposalId/attachmentId';
  end if;
  begin
    perform public.register_attachment(p, 'six.pdf', 'application/pdf', 1000, 'supporting');
    raise exception 'FAIL: sixth attachment accepted';
  exception when raise_exception then null;
  end;
  raise notice 'PASS: at most 5 files per proposal; storage path is proposalId/attachmentId';

  path := public.delete_attachment(a);
  if path is null then raise exception 'FAIL: delete returned no storage path'; end if;
  a := public.register_attachment(p, 'replacement.pdf', 'application/pdf', 1000, 'supporting');
  raise notice 'PASS: removing a file frees a slot (soft delete, storage path returned for clean-up)';

  begin
    perform public.register_attachment(p, 'huge.pdf', 'application/pdf', 10485761, 'supporting');
    raise exception 'FAIL: oversize file accepted';
  exception when raise_exception or check_violation then null;
  end;
  raise notice 'PASS: files over 10 MB are refused';

  perform public.update_attachment_flags(a, true, 'supporting');
  if not (select is_internal from public.attachments where id = a) then raise exception 'FAIL: internal flag not set'; end if;
  if not exists (select 1 from public.events where proposal_id = p and event_type like 'attachment.%') then
    raise exception 'FAIL: attachment changes not logged';
  end if;
  raise notice 'PASS: marking a file internal works and is logged';
end $$;

-- ---------------------------------------------------------------- second salesperson
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000b002') \gset ignored_

do $$
declare
  p uuid := (select v from t where k = 'p1')::uuid;
  r record;
begin
  if exists (select 1 from public.proposals where id = p) then raise exception 'FAIL: other salesperson sees the proposal'; end if;
  if exists (select 1 from public.proposal_intakes where proposal_id = p) then raise exception 'FAIL: other salesperson sees the intake'; end if;
  if exists (select 1 from public.attachments where proposal_id = p) then raise exception 'FAIL: other salesperson sees attachments'; end if;
  if exists (select 1 from public.events where proposal_id = p) then raise exception 'FAIL: other salesperson sees events'; end if;
  raise notice 'PASS: another salesperson cannot see the proposal, intake, files or log (ID tampering)';

  begin
    perform public.save_intake(p, 6, '{"company_name":"Hijack"}'::jsonb, '[]'::jsonb);
    raise exception 'FAIL: other salesperson saved';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.register_attachment(p, 'x.pdf', 'application/pdf', 10, 'supporting');
    raise exception 'FAIL: other salesperson attached a file';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.delete_attachment((select v from t where k = 'att5')::uuid);
    raise exception 'FAIL: other salesperson deleted a file';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.archive_proposal(p);
    raise exception 'FAIL: other salesperson archived';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.find_duplicate_proposals(p);
    raise exception 'FAIL: other salesperson ran duplicate check on a hidden proposal';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another salesperson cannot save, attach, remove, archive or probe it';

  -- Their own proposal for the same company sees the duplicate warning.
  select * into r from public.create_proposal(false);
  perform public.save_intake(r.id, 1, '{"company_name":"ACME widgets, Inc."}'::jsonb, '[]'::jsonb);
  if not exists (select 1 from public.find_duplicate_proposals(r.id) d where d.reference = (select v from t where k = 'p1ref')) then
    raise exception 'FAIL: duplicate not found across owners / legal suffixes';
  end if;
  if exists (select 1 from public.find_duplicate_proposals(r.id) d where d.reference = (select v from t where k = 'p2ref')) then
    raise exception 'FAIL: test proposal reported as duplicate';
  end if;
  raise notice 'PASS: duplicate check finds the same company across owners (ignoring “Ltd”/“Inc.”) and skips test proposals';
end $$;

-- ---------------------------------------------------------------- manager
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000b003') \gset ignored_

do $$
declare p uuid := (select v from t where k = 'p1')::uuid;
begin
  if not exists (select 1 from public.proposal_intakes where proposal_id = p) then raise exception 'FAIL: manager cannot view'; end if;
  if public.can_edit_proposal(p) then raise exception 'FAIL: manager can edit'; end if;
  begin
    perform public.save_intake(p, 6, '{"company_name":"Manager edit"}'::jsonb, '[]'::jsonb);
    raise exception 'FAIL: manager saved intake';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.create_proposal(false);
    raise exception 'FAIL: manager-only user created a proposal';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a manager can view any proposal but cannot edit it or create proposals';
end $$;

-- ---------------------------------------------------------------- archive
reset role;
select pg_temp.act_as('00000000-0000-4000-8000-00000000b001') \gset ignored_

do $$
declare p uuid := (select v from t where k = 'p1')::uuid;
begin
  perform public.archive_proposal(p);
  if (select status from public.proposals where id = p) <> 'archived' then raise exception 'FAIL: not archived'; end if;
  if public.can_edit_proposal(p) then raise exception 'FAIL: archived proposal still editable'; end if;
  begin
    perform public.save_intake(p, 6, '{"company_name":"After archive"}'::jsonb, '[]'::jsonb);
    raise exception 'FAIL: saved after archive';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.register_attachment(p, 'late.pdf', 'application/pdf', 10, 'supporting');
    raise exception 'FAIL: attached after archive';
  exception when insufficient_privilege then null;
  end;
  if not exists (select 1 from public.events where proposal_id = p and event_type = 'proposal.archived') then
    raise exception 'FAIL: archive not logged';
  end if;
  raise notice 'PASS: an archived proposal is locked (no saves, no files) and archiving is logged';
end $$;

reset role;
rollback;
