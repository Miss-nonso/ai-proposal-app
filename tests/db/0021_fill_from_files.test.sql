-- Fill in from your files (0021). Invented data only. Rolls back.
\set ON_ERROR_STOP on
begin;

-- c2101 owner, c2102 another salesperson, c2103 manager.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2101', 'test.sales21a@example.test', '{"full_name":"Test Sales TwentyOne A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2102', 'test.sales21b@example.test', '{"full_name":"Test Sales TwentyOne B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2103', 'test.manager21@example.test', '{"full_name":"Test Manager TwentyOne"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c2101', '00000000-0000-4000-8000-0000000c2102');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c2103';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 1000000000}'::jsonb where key = 'ai_settings';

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

-- 1. A fill run is reserved under its own purpose and cap; others can't reserve on this proposal.
do $$
declare v_p uuid; v_run uuid; v_reserved bigint; v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  select id into v_p from public.create_proposal(true);
  insert into t values ('p', v_p::text);
  -- Draft rules don't apply: no intake check is needed before filling.
  v_run := public.ai_reserve_run(v_p, 'fill', 'claude-sonnet-5-5', 99999999, 1);
  insert into t values ('run1', v_run::text);
  select reserved_micro_usd into v_reserved from public.ai_runs where id = v_run;
  if v_reserved <> 150000 then raise exception 'FAIL: fill reservation not capped at 150000 (%)', v_reserved; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2102');
  v_e := pg_temp.err(format($q$select public.ai_reserve_run(%L, 'fill', 'claude-sonnet-5-5', 1000, 1)$q$, v_p));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson reserved a fill (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  v_e := pg_temp.err(format($q$select public.ai_reserve_run(%L, 'fill', 'claude-sonnet-5-5', 1000, 99)$q$, v_p));
  if v_e <> 'PX409' then raise exception 'FAIL: a stale fill was reserved (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.ai_reserve_run(%L, 'guess', 'claude-sonnet-5-5', 1000, 1)$q$, v_p));
  if v_e <> '22023' then raise exception 'FAIL: an unknown purpose was reserved (%)', v_e; end if;
  raise notice 'PASS: fill runs reserve under their own capped purpose; strangers and stale revisions are refused';
end $$;

-- 2. Only a finished run can be saved, by its owner, once; malformed suggestions are refused.
reset role;
select public.ai_finish_run((select v::uuid from t where k = 'run1'), 'succeeded', 'claude-sonnet-5-5',
  1000, 500, 0, 0, 5000, 900, 'end_turn', null, null);

do $$
declare
  v_p uuid := (select v::uuid from t where k = 'p');
  v_run uuid := (select v::uuid from t where k = 'run1');
  v_good jsonb := $j$[
    {"id":"S1","kind":"text","field":"project_scope","origin":"ai","warnings":[],
     "options":[{"value":"A new booking site","file_ref":"F1","file_name":"brief.txt","attachment_id":"","quote":"We need a new booking site.","verified":true}]},
    {"id":"S2","kind":"text","field":"company_name","origin":"ai","warnings":[],
     "options":[{"value":"Fernhill Pottery","file_ref":"F1","file_name":"brief.txt","attachment_id":"","quote":"Fernhill Pottery","verified":true},
                {"value":"Fernhill Ceramics","file_ref":"F2","file_name":"call.txt","attachment_id":"","quote":"Fernhill Ceramics","verified":true}]},
    {"id":"S3","kind":"amount","field":"line_items","origin":"code","cents":450000,"currency":"USD","raw":"$4,500","billing":null,"warnings":[],
     "source":{"file_ref":"F1","file_name":"brief.txt","attachment_id":"","quote":"Budget is $4,500.","verified":true}},
    {"id":"S4","kind":"amount","field":"line_items","origin":"code","cents":200000,"currency":"OTHER","raw":"€2,000","billing":null,"warnings":[],
     "source":{"file_ref":"F1","file_name":"brief.txt","attachment_id":"","quote":"or €2,000","verified":true}},
    {"id":"S5","kind":"missing","field":"goals","origin":"code","question":"How will you measure success?","warnings":[]}
  ]$j$;
  v_e text; v_fill uuid;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2102');
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run, v_good));
  if v_e <> '42501' then raise exception 'FAIL: another salesperson saved suggestions (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  -- Claude may not supply an amount; ids must be unique; text fields are restricted.
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run,
    '[{"id":"S1","kind":"amount","field":"line_items","origin":"ai","cents":100}]'));
  if v_e <> '22023' then raise exception 'FAIL: an AI-sourced amount was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run,
    '[{"id":"S1","kind":"text","field":"internal_notes","origin":"ai","options":[{"value":"x"}]}]'));
  if v_e <> '22023' then raise exception 'FAIL: a suggestion for internal notes was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run,
    '[{"id":"S1","kind":"missing","field":"goals","origin":"code"},{"id":"S1","kind":"missing","field":"goals","origin":"code"}]'));
  if v_e <> '22023' then raise exception 'FAIL: duplicate suggestion ids were accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run,
    '[{"id":"S1","kind":"amount","field":"line_items","origin":"code","cents":12.5}]'));
  if v_e <> '22023' then raise exception 'FAIL: a fractional cent amount was accepted (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, gen_random_uuid(), 1, %L)$q$, v_p, v_good));
  if v_e <> '42501' then raise exception 'FAIL: suggestions saved without a real run (%)', v_e; end if;

  v_fill := public.save_fill_suggestions(v_p, v_run, 1, v_good, '["brief.txt contains text aimed at the AI."]');
  insert into t values ('fill', v_fill::text);
  v_e := pg_temp.err(format($q$select public.save_fill_suggestions(%L, %L, 1, %L)$q$, v_p, v_run, v_good));
  if v_e <> '42501' then raise exception 'FAIL: the same run was saved twice (%)', v_e; end if;

  if not exists (select 1 from public.events where event_type = 'intake.fill_suggested' and proposal_id = v_p
                  and details ->> 'fill_id' = v_fill::text and (details ->> 'suggestions')::int = 4 and (details ->> 'missing')::int = 1) then
    raise exception 'FAIL: saving suggestions was not logged';
  end if;
  -- Writes only through the functions.
  v_e := pg_temp.err(format($q$insert into public.intake_fill_runs (proposal_id, run_id, intake_revision, suggestions, created_by) values (%L, gen_random_uuid(), 1, '[]', auth.uid())$q$, v_p));
  if v_e <> '42501' then raise exception 'FAIL: a user inserted fill rows directly (%)', v_e; end if;
  raise notice 'PASS: only the owner saves a finished fill run, once, with valid suggestions; it is logged; no direct writes';
end $$;

-- 3. Visibility follows the proposal.
do $$
declare v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2102');
  select count(*) into v_n from public.intake_fill_runs where id = (select v::uuid from t where k = 'fill');
  if v_n <> 0 then raise exception 'FAIL: another salesperson can read the suggestions'; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2103');
  select count(*) into v_n from public.intake_fill_runs where id = (select v::uuid from t where k = 'fill');
  if v_n <> 1 then raise exception 'FAIL: a manager cannot read the suggestions'; end if;
  raise notice 'PASS: suggestions are visible to those who can view the proposal only';
end $$;

-- 4. Decisions: recorded once, with a chosen version where there are versions; logged; strangers refused.
do $$
declare v_fill uuid := (select v::uuid from t where k = 'fill'); v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2103');
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S1', 'accepted', 0)$q$, v_fill));
  if v_e <> '42501' then raise exception 'FAIL: a manager decided on someone else''s draft intake (%)', v_e; end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S2', 'accepted', null)$q$, v_fill));
  if v_e <> '22023' then raise exception 'FAIL: a conflict was accepted without choosing a version (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S2', 'accepted', 5)$q$, v_fill));
  if v_e <> '22023' then raise exception 'FAIL: a version that does not exist was chosen (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S4', 'accepted', null)$q$, v_fill));
  if v_e <> '22023' then raise exception 'FAIL: a non-USD amount was used (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S5', 'dismissed', null)$q$, v_fill));
  if v_e <> '22023' then raise exception 'FAIL: a missing detail was decided (%)', v_e; end if;
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S9', 'accepted', null)$q$, v_fill));
  if v_e <> '22023' then raise exception 'FAIL: an unknown suggestion was decided (%)', v_e; end if;

  perform public.decide_fill_suggestion(v_fill, 'S2', 'accepted', 1);
  perform public.decide_fill_suggestion(v_fill, 'S3', 'accepted', null);
  perform public.decide_fill_suggestion(v_fill, 'S1', 'dismissed', null);
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S2', 'dismissed', null)$q$, v_fill));
  if v_e <> 'PX409' then raise exception 'FAIL: a suggestion was decided twice (%)', v_e; end if;

  if (select option_index from public.intake_fill_decisions where fill_id = v_fill and suggestion_id = 'S2') <> 1 then
    raise exception 'FAIL: the chosen version was not recorded';
  end if;
  if not exists (select 1 from public.events where event_type = 'intake.fill_accepted'
                  and details ->> 'suggestion_id' = 'S2' and details ->> 'source' = 'call.txt' and (details ->> 'versions')::int = 2) then
    raise exception 'FAIL: the choice between versions was not logged with its source';
  end if;
  if not exists (select 1 from public.events where event_type = 'intake.fill_dismissed' and details ->> 'suggestion_id' = 'S1') then
    raise exception 'FAIL: a dismissal was not logged';
  end if;
  raise notice 'PASS: decisions are recorded once, conflicts need a chosen version, only USD amounts can be used, every decision is logged';
end $$;

-- 5. Only the newest suggestions can be decided; daily limit applies.
do $$
declare v_p uuid := (select v::uuid from t where k = 'p'); v_run uuid; v_fill2 uuid; v_e text; i integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  v_run := public.ai_reserve_run(v_p, 'fill', 'claude-sonnet-5-5', 1000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 10, 10, 0, 0, 100, 10, 'end_turn', null, null);
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  v_fill2 := public.save_fill_suggestions(v_p, v_run, 1,
    '[{"id":"S1","kind":"date","field":"dates","origin":"code","iso":"2027-03-01","raw":"1 March 2027","warnings":[],"source":{"file_name":"brief.txt"}}]');
  v_e := pg_temp.err(format($q$select public.decide_fill_suggestion(%L, 'S4', 'dismissed', null)$q$, (select v from t where k = 'fill')));
  if v_e <> 'PX409' then raise exception 'FAIL: an older set of suggestions could still be decided (%)', v_e; end if;
  perform public.decide_fill_suggestion(v_fill2, 'S1', 'accepted', null);

  -- Two runs used; eight more fit under the default limit of 10.
  for i in 1..8 loop
    v_run := public.ai_reserve_run(v_p, 'fill', 'claude-sonnet-5-5', 1000, 1);
    perform set_config('role', 'postgres', true);
    perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1, 1, 0, 0, 1, 1, 'end_turn', null, null);
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2101');
  end loop;
  v_e := pg_temp.err(format($q$select public.ai_reserve_run(%L, 'fill', 'claude-sonnet-5-5', 1000, 1)$q$, v_p));
  if v_e <> 'PX429' then raise exception 'FAIL: the daily fill limit was not enforced (%)', v_e; end if;
  raise notice 'PASS: only the newest suggestions can be decided; the daily fill limit of 10 applies';
end $$;

rollback;
