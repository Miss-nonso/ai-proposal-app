-- Content library and exports (0022). Invented data only. Rolls back.
\set ON_ERROR_STOP on
begin;

-- c2201 admin, c2202 salesperson (owner), c2203 another salesperson, c2204 manager.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2201', 'test.admin22@example.test', '{"full_name":"Test Admin TwentyTwo"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2202', 'test.sales22a@example.test', '{"full_name":"Test Sales TwentyTwo A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2203', 'test.sales22b@example.test', '{"full_name":"Test Sales TwentyTwo B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2204', 'test.manager22@example.test', '{"full_name":"Test Manager TwentyTwo"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c2201';
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c2202', '00000000-0000-4000-8000-0000000c2203');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c2204';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;
grant execute on function pg_temp.err(text) to authenticated, service_role;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- 1. Settings changes are kept in the history, readable by admins only, and can't be altered.
do $$
declare v_n integer; v_row public.content_revisions; v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2201');
  perform public.admin_update_setting('proposal_terms', '{"revision_rounds": 7}'::jsonb);
  select * into v_row from public.content_revisions
   where content_type = 'setting' and content_key = 'proposal_terms' order by id desc limit 1;
  if v_row.changed_fields <> array['revision_rounds'] or (v_row.value ->> 'revision_rounds')::int <> 7
     or v_row.changed_by <> '00000000-0000-4000-8000-0000000c2201' or v_row.is_baseline then
    raise exception 'FAIL: settings change not recorded correctly (%)', row_to_json(v_row);
  end if;
  -- Saving the same value again records nothing.
  select count(*) into v_n from public.content_revisions where content_key = 'proposal_terms';
  perform public.admin_update_setting('proposal_terms', '{"revision_rounds": 7}'::jsonb);
  if (select count(*) from public.content_revisions where content_key = 'proposal_terms') <> v_n then
    raise exception 'FAIL: an unchanged save added a history row';
  end if;
  if not exists (select 1 from public.content_revisions where content_key = 'rate_card' and is_baseline) then
    raise exception 'FAIL: no baseline for the rate card';
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  if (select count(*) from public.content_revisions) <> 0 then raise exception 'FAIL: a salesperson can read content history'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2204');
  if (select count(*) from public.content_revisions) <> 0 then raise exception 'FAIL: a manager can read content history'; end if;
  v_e := pg_temp.err($q$insert into public.content_revisions (content_type, content_key, value) values ('setting', 'x', '{}')$q$);
  if v_e <> '42501' then raise exception 'FAIL: direct insert into history allowed (%)', v_e; end if;

  perform set_config('role', 'postgres', true);
  v_e := pg_temp.err(format('update public.content_revisions set value = %L where id = %s', '{}', v_row.id));
  if v_e <> '42501' then raise exception 'FAIL: history row was changed (%)', v_e; end if;
  raise notice 'PASS: settings changes are recorded with who and which fields; only admins read history; history is append-only';
end $$;

-- 2. Case studies: admin-only writes with validation, revision checks, history and logging.
do $$
declare v_cs uuid; v_draft uuid; v_e text; v_rev integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  v_e := pg_temp.err($q$select public.admin_save_case_study(null, null, '{"title":"X","summary":"Y","body":"Z","cleared":true}')$q$);
  if v_e <> '42501' then raise exception 'FAIL: a salesperson created a case study (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2201');
  v_cs := public.admin_save_case_study(null, null,
    '{"title":"Booking system for a dental group","client_label":"Lakeside Dental (invented)","summary":"Online booking and reminders for four clinics.","body":"We built online booking with text reminders for four clinics.","cleared":true}');
  v_draft := public.admin_save_case_study(null, null,
    '{"title":"Warehouse app (not cleared)","client_label":"","summary":"Stock app.","body":"A stock tracking app.","cleared":false}');
  insert into t values ('cs', v_cs::text), ('cs_draft', v_draft::text);

  v_e := pg_temp.err(format($q$select public.admin_save_case_study(%L, 1, '{"title":"","summary":"Y","body":"Z","cleared":true}')$q$, v_cs));
  if v_e <> '22023' then raise exception 'FAIL: an empty title was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.admin_save_case_study(%L, 1, '{"title":"T","summary":"Y","body":"Z"}')$q$, v_cs));
  if v_e <> '22023' then raise exception 'FAIL: a missing cleared flag was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.admin_save_case_study(%L, 5, '{"title":"T","summary":"Y","body":"Z","cleared":true}')$q$, v_cs));
  if v_e <> 'PX409' then raise exception 'FAIL: a stale case study save was accepted (%)', v_e; end if;

  perform public.admin_save_case_study(v_cs, 1,
    '{"title":"Booking system for a dental group","client_label":"Lakeside Dental (invented)","summary":"Online booking and reminders for four clinics.","body":"We built online booking with text reminders for four clinics, in six weeks.","cleared":true}');
  select revision into v_rev from public.case_studies where id = v_cs;
  if v_rev <> 2 then raise exception 'FAIL: revision not raised (%)', v_rev; end if;
  if (select changed_fields from public.content_revisions where content_key = v_cs::text order by id desc limit 1) <> array['body'] then
    raise exception 'FAIL: changed fields not recorded';
  end if;
  if (select count(*) from public.events where event_type in ('content.case_study_created', 'content.case_study_changed')
       and details ->> 'case_study_id' in (v_cs::text, v_draft::text)) <> 3 then
    raise exception 'FAIL: case study changes not logged';
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  if (select count(*) from public.case_studies where id in (v_cs, v_draft)) <> 1 then
    raise exception 'FAIL: a salesperson sees an uncleared case study, or not the cleared one';
  end if;
  v_e := pg_temp.err(format($q$update public.case_studies set title = 'x' where id = %L$q$, v_cs));
  if v_e <> '42501' then raise exception 'FAIL: direct update of a case study allowed (%)', v_e; end if;
  raise notice 'PASS: only admins write case studies; bad, stale and partial saves are refused; changes are recorded and logged; uncleared ones are hidden from staff';
end $$;

-- 3. Choosing case studies for a proposal.
do $$
declare
  v_cs uuid := (select v::uuid from t where k = 'cs');
  v_draft uuid := (select v::uuid from t where k = 'cs_draft');
  v_p uuid; v_rev integer; v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  select id into v_p from public.create_proposal(true);
  insert into t values ('p', v_p::text);

  v_rev := public.set_proposal_case_studies(v_p, 1, array[v_cs, v_cs]);
  if v_rev <> 2 then raise exception 'FAIL: revision not raised (%)', v_rev; end if;
  if (select case_study_ids from public.proposal_intakes where proposal_id = v_p) <> array[v_cs] then
    raise exception 'FAIL: repeats not removed';
  end if;
  if not exists (select 1 from public.events where proposal_id = v_p and event_type = 'intake.case_studies_set'
                  and summary like 'Case studies chosen: Booking system for a dental group%') then
    raise exception 'FAIL: choice not logged';
  end if;
  -- The same choice again changes nothing.
  if public.set_proposal_case_studies(v_p, 2, array[v_cs]) <> 2 then raise exception 'FAIL: no-op raised the revision'; end if;

  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, 2, array[%L, %L]::uuid[])', v_p, v_cs, v_draft));
  if v_e <> '22023' then raise exception 'FAIL: an uncleared case study was chosen (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, 2, array[%L]::uuid[])', v_p, gen_random_uuid()));
  if v_e <> '22023' then raise exception 'FAIL: an unknown case study was chosen (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, 2, array[%L,%L,%L,%L]::uuid[])', v_p, v_cs, gen_random_uuid(), gen_random_uuid(), gen_random_uuid()));
  if v_e <> '22023' then raise exception 'FAIL: four case studies were accepted (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, 1, array[]::uuid[])', v_p));
  if v_e <> 'PX409' then raise exception 'FAIL: a stale choice was accepted (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2203');
  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, 2, array[]::uuid[])', v_p));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson changed the choice (%)', v_e; end if;
  v_e := pg_temp.err(format('select public.admin_set_case_study_archived(%L, true)', v_cs));
  if v_e <> '42501' then raise exception 'FAIL: a salesperson retired a case study (%)', v_e; end if;

  -- Retiring hides it from staff and blocks adding it again, but it can still be removed.
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2201');
  perform public.admin_set_case_study_archived(v_cs, true);
  if not exists (select 1 from public.events where event_type = 'content.case_study_retired' and details ->> 'case_study_id' = v_cs::text) then
    raise exception 'FAIL: retiring not logged';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  if exists (select 1 from public.case_studies where id = v_cs) then raise exception 'FAIL: a retired case study is visible to staff'; end if;
  if public.set_proposal_case_studies(v_p, 2, array[v_cs]) <> 2 then raise exception 'FAIL: keeping a retired choice raised the revision'; end if;
  v_rev := public.set_proposal_case_studies(v_p, 2, array[]::uuid[]);
  v_e := pg_temp.err(format('select public.set_proposal_case_studies(%L, %s, array[%L]::uuid[])', v_p, v_rev, v_cs));
  if v_e <> '22023' then raise exception 'FAIL: a retired case study was added again (%)', v_e; end if;
  raise notice 'PASS: owners choose up to 3 cleared case studies (logged, revision raised); uncleared, unknown, retired, stale and other users are refused';
end $$;

-- 4. Exports are logged for managers and admins only.
do $$
declare v_e text; v_id bigint;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2202');
  v_e := pg_temp.err($q$select public.log_export('register', 3)$q$);
  if v_e <> '42501' then raise exception 'FAIL: a salesperson logged an export (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2204');
  v_id := public.log_export('events', 12, '{"days": 30}');
  if not exists (select 1 from public.events where id = v_id and event_type = 'export.events'
                  and summary = 'Event log exported as CSV (12 rows)' and actor_id = '00000000-0000-4000-8000-0000000c2204') then
    raise exception 'FAIL: export not logged correctly';
  end if;
  v_e := pg_temp.err($q$select public.log_export('profiles', 1)$q$);
  if v_e <> '22023' then raise exception 'FAIL: an unknown export kind was logged (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2201');
  perform public.log_export('register', 0);
  raise notice 'PASS: exports are logged for managers and admins; others and unknown kinds are refused';
end $$;

-- 5. If logging fails, content changes fail and nothing is saved.
do $$
declare v_before integer; v_hist integer; v_terms jsonb;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2201');
  perform public.admin_set_failure_switch('{logging}', 5);
  select count(*) into v_before from public.case_studies;
  select count(*) into v_hist from public.content_revisions;
  select value into v_terms from public.app_settings where key = 'proposal_terms';
  begin
    perform public.admin_save_case_study(null, null, '{"title":"T","summary":"S","body":"B","cleared":true}');
    raise exception 'FAIL: a case study was saved while logging was forced to fail';
  exception when others then
    if sqlerrm not like 'Simulated failure: event logging%' then raise; end if;
  end;
  begin
    perform public.admin_update_setting('proposal_terms', '{"revision_rounds": 3}'::jsonb);
    raise exception 'FAIL: a setting was saved while logging was forced to fail';
  exception when others then
    if sqlerrm not like 'Simulated failure: event logging%' then raise; end if;
  end;
  if (select count(*) from public.case_studies) <> v_before or (select count(*) from public.content_revisions) <> v_hist
     or (select value from public.app_settings where key = 'proposal_terms') <> v_terms then
    raise exception 'FAIL: something was saved although logging failed';
  end if;
  raise notice 'PASS: with logging failing, case study and settings saves fail and leave nothing behind';
end $$;

rollback;
