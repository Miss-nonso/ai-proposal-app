-- Settings, section editing, regeneration and history (0008). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-00000000e001', 'test.sales8a@example.test', '{"full_name":"Test Sales Eight A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000e002', 'test.sales8b@example.test', '{"full_name":"Test Sales Eight B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000e003', 'test.admin8@example.test', '{"full_name":"Test Admin Eight"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-00000000e002');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-00000000e003';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 100000000,
  "sections_per_proposal_per_day": 2}'::jsonb where key = 'ai_settings';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create temp table t (k text primary key, v text);
grant all on t to authenticated;

-- 1. Only an admin can change settings; invalid values are refused; changes are merged and logged.
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
begin
  begin
    perform public.admin_update_setting('business_profile', '{"company_name":"Hijack Ltd"}');
    raise exception 'FAIL: a salesperson changed settings';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a salesperson cannot change settings';
end $$;

select pg_temp.act_as('00000000-0000-4000-8000-00000000e003') \gset ignored_
do $$
declare v jsonb; v_events integer;
begin
  foreach v in array array[
    '{"brand_colour":"red"}'::jsonb, '{"reference_prefix":"pro"}'::jsonb,
    '{"reply_to_mode":"fixed","reply_to_email":"not-an-email"}'::jsonb] loop
    begin
      perform public.admin_update_setting('business_profile', v);
      raise exception 'FAIL: invalid business profile accepted: %', v;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  begin
    perform public.admin_update_setting('business_timezone', '"Mars/Olympus"');
    raise exception 'FAIL: unknown timezone accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_update_setting('ai_settings', '{"daily_spend_cap_micro_usd": -1}');
    raise exception 'FAIL: negative spend cap accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_update_setting('ai_settings', '{"draft_model": "gpt-4"}');
    raise exception 'FAIL: unknown model accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_update_setting('proposal_terms', '{"default_validity_days": 0}');
    raise exception 'FAIL: zero validity accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.admin_update_setting('failure_switch', '{"targets":["ai"]}');
    raise exception 'FAIL: failure switch changed through the settings function';
  exception when sqlstate '22023' then null;
  end;

  v := public.admin_update_setting('business_profile', '{"company_name":"Invented Studio Ltd","reference_prefix":"INV"}');
  if v ->> 'brand_colour' is null or v ->> 'company_name' <> 'Invented Studio Ltd' then
    raise exception 'FAIL: settings not merged: %', v;
  end if;
  if not exists (select 1 from public.events where event_type = 'settings.changed'
                 and details ->> 'key' = 'business_profile' and details -> 'fields' ? 'company_name') then
    raise exception 'FAIL: settings change not logged';
  end if;
  select count(*) into v_events from public.events where event_type = 'settings.changed';
  perform public.admin_update_setting('business_profile', '{"company_name":"Invented Studio Ltd"}');
  if (select count(*) from public.events where event_type = 'settings.changed') <> v_events then
    raise exception 'FAIL: an unchanged save was logged as a change';
  end if;
  raise notice 'PASS: settings are admin-only, validated, merged and logged (unchanged saves are not logged)';
end $$;

-- 2. New proposals use the reference prefix, the business-timezone year and the default validity.
reset role;
update public.app_settings set value = value || '{"default_validity_days": 45}'::jsonb where key = 'proposal_terms';
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
declare v_id uuid; v_ref text; v_year text := extract(year from now() at time zone
  (select value #>> '{}' from public.app_settings where key = 'business_timezone'))::text;
begin
  select id, reference into v_id, v_ref from public.create_proposal(true);
  insert into t values ('proposal', v_id::text);
  if v_ref !~ ('^INV-' || v_year || '-[0-9]{4,}$') then
    raise exception 'FAIL: reference % does not use the prefix and business year', v_ref;
  end if;
  if (select validity_days from public.proposal_intakes where proposal_id = v_id) <> 45 then
    raise exception 'FAIL: default validity not applied';
  end if;
  raise notice 'PASS: references use the prefix setting and the business-timezone year; validity default applied';
end $$;

-- Set up a draft: code-only analysis, one finished draft run.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_a uuid; v_run uuid; v_ar uuid;
begin
  -- A real (finished) intake-check run, as the app does it.
  v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
  perform set_config('role', 'postgres', true);
  perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
  perform set_config('role', 'authenticated', true);
  v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
  insert into t values ('analysis', v_a::text);
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  insert into t values ('draft_run', v_run::text);
end $$;
reset role;
select public.ai_finish_run((select v::uuid from t where k = 'draft_run'), 'succeeded', 'claude-sonnet-5-5',
  1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_d record;
begin
  select * into v_d from public.save_draft(v_p, (select v::uuid from t where k = 'draft_run'), (select v::uuid from t where k = 'analysis'),
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}],"basis":{"scope":"aaa"}},
      {"key":"scope","title":"Project scope","blocks":[{"type":"paragraph","text":"Scope text"}],"basis":{"scope":"aaa"}}]'::jsonb);
  insert into t values ('draft', v_d.id::text);
  if (select basis ->> 'scope' from public.draft_sections where draft_id = v_d.id and key = 'scope') <> 'aaa' then
    raise exception 'FAIL: basis not stored with the draft';
  end if;
end $$;

-- 3. Editing a section: validated, revision-checked, history kept, logged.
do $$
declare v_d uuid := (select v::uuid from t where k = 'draft'); v_rev integer;
begin
  begin
    perform public.edit_draft_section(v_d, 'scope', 1, 'Project scope', '[{"type":"heading","text":"x"}]', '[]', '{}');
    raise exception 'FAIL: a heading block was accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.edit_draft_section(v_d, 'scope', 1, 'Project scope', '[]', '[]', '{}');
    raise exception 'FAIL: an empty section was accepted';
  exception when sqlstate '22023' then null;
  end;
  v_rev := public.edit_draft_section(v_d, 'scope', 1, 'Project scope',
    '[{"type":"paragraph","text":"Edited scope"},{"type":"bullets","items":["One","Two"]}]',
    '[{"severity":"review","kind":"number","text":"7"}]', '{"scope":"bbb"}');
  if v_rev <> 2 then raise exception 'FAIL: revision is %, expected 2', v_rev; end if;
  begin
    perform public.edit_draft_section(v_d, 'scope', 1, 'Project scope', '[{"type":"paragraph","text":"Old tab"}]', '[]', '{}');
    raise exception 'FAIL: a stale edit overwrote a newer one';
  exception when sqlstate 'PX409' then null;
  end;
  if (select origin from public.draft_sections where draft_id = v_d and key = 'scope') <> 'edited'
     or (select count(*) from public.draft_section_history where draft_id = v_d and key = 'scope' and reason = 'edited') <> 1
     or (select review_flags from public.drafts where id = v_d) <> 1 then
    raise exception 'FAIL: edit not recorded correctly';
  end if;
  if not exists (select 1 from public.events where event_type = 'draft.section_edited' and details ->> 'key' = 'scope') then
    raise exception 'FAIL: edit not logged';
  end if;
  raise notice 'PASS: section edits are validated, refused when stale, kept in history, counted and logged';
end $$;

-- 4. Regenerating: an AI section is replaced; an edited section is kept and the new text waits as a candidate.
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_r1 uuid; v_r2 uuid;
begin
  v_r1 := public.ai_reserve_run(v_p, 'section', 'claude-sonnet-5-5', 50000, 1);
  v_r2 := public.ai_reserve_run(v_p, 'section', 'claude-sonnet-5-5', 50000, 1);
  insert into t values ('sec1', v_r1::text), ('sec2', v_r2::text);
  begin
    perform public.ai_reserve_run(v_p, 'section', 'claude-sonnet-5-5', 50000, 1);
    raise exception 'FAIL: third section regeneration today was allowed (limit 2)';
  exception when sqlstate 'PX429' then
    if sqlerrm not like 'limit:%' then raise; end if;
  end;
  raise notice 'PASS: the per-proposal daily limit for section regeneration is enforced';
end $$;
reset role;
select public.ai_finish_run((select v::uuid from t where k = 'sec1'), 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
select public.ai_finish_run((select v::uuid from t where k = 'sec2'), 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
declare v_d uuid := (select v::uuid from t where k = 'draft'); v_out text; v_rev integer;
begin
  v_out := public.save_section_regeneration(v_d, 'introduction', (select v::uuid from t where k = 'sec1'), 1,
    '[{"type":"paragraph","text":"New intro"}]', '[]', '[]', '{"scope":"bbb"}', 'shorter');
  if v_out <> 'replaced' or (select blocks -> 0 ->> 'text' from public.draft_sections where draft_id = v_d and key = 'introduction') <> 'New intro' then
    raise exception 'FAIL: AI section not replaced (%)', v_out;
  end if;
  begin
    perform public.save_section_regeneration(v_d, 'introduction', (select v::uuid from t where k = 'sec1'), 2,
      '[{"type":"paragraph","text":"Again"}]', '[]', '[]', '{}', '');
    raise exception 'FAIL: one run saved twice';
  exception when insufficient_privilege then null;
  end;

  v_out := public.save_section_regeneration(v_d, 'scope', (select v::uuid from t where k = 'sec2'), 2,
    '[{"type":"paragraph","text":"AI scope v2"}]', '[]', '[]', '{"scope":"bbb"}', 'more technical');
  if v_out <> 'candidate'
     or (select blocks -> 0 ->> 'text' from public.draft_sections where draft_id = v_d and key = 'scope') <> 'Edited scope'
     or (select candidate -> 'blocks' -> 0 ->> 'text' from public.draft_sections where draft_id = v_d and key = 'scope') <> 'AI scope v2' then
    raise exception 'FAIL: hand-edited text was not protected (%)', v_out;
  end if;
  raise notice 'PASS: regeneration replaces AI text but never overwrites hand-edited text (new version waits as a candidate)';

  -- Choose the new version: the edited text goes to history.
  select revision into v_rev from public.draft_sections where draft_id = v_d and key = 'scope';
  v_rev := public.resolve_section_candidate(v_d, 'scope', v_rev, 'new');
  if (select blocks -> 0 ->> 'text' from public.draft_sections where draft_id = v_d and key = 'scope') <> 'AI scope v2'
     or (select candidate from public.draft_sections where draft_id = v_d and key = 'scope') is not null
     or not exists (select 1 from public.draft_section_history where draft_id = v_d and key = 'scope'
                    and reason = 'candidate_used' and blocks -> 0 ->> 'text' = 'Edited scope') then
    raise exception 'FAIL: choosing the new version did not keep the old one in history';
  end if;
  begin
    perform public.resolve_section_candidate(v_d, 'scope', v_rev, 'keep');
    raise exception 'FAIL: resolved a candidate that no longer exists';
  exception when sqlstate 'PX409' then null;
  end;
  if not exists (select 1 from public.events where event_type = 'draft.section_choice') then
    raise exception 'FAIL: choice not logged';
  end if;

  v_rev := public.confirm_section_current(v_d, 'scope', v_rev, '{"scope":"ccc"}');
  if (select basis ->> 'scope' from public.draft_sections where draft_id = v_d and key = 'scope') <> 'ccc' then
    raise exception 'FAIL: confirm did not update the basis';
  end if;
  raise notice 'PASS: choosing between versions and confirming a section are revision-checked, kept in history and logged';
end $$;

-- 5. History is append-only, and another salesperson can't see or change any of it.
do $$
begin
  begin
    update public.draft_section_history set blocks = '[]' where true;
    if found then raise exception 'FAIL: user updated history'; end if;
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$
begin
  begin
    delete from public.draft_section_history where true;
    raise exception 'FAIL: history row deleted directly';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: section history is append-only, even for the database owner';
end $$;
select pg_temp.act_as('00000000-0000-4000-8000-00000000e002') \gset ignored_
do $$
declare v_d uuid := (select v::uuid from t where k = 'draft');
begin
  if exists (select 1 from public.draft_section_history where draft_id = v_d)
     or exists (select 1 from public.draft_sections where draft_id = v_d) then
    raise exception 'FAIL: another salesperson can read sections or history';
  end if;
  begin
    perform public.edit_draft_section(v_d, 'scope', 99, 'Scope', '[{"type":"paragraph","text":"x"}]', '[]', '{}');
    raise exception 'FAIL: another salesperson edited a section';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another salesperson cannot read or edit sections';
end $$;

-- 6. Editing an older draft is refused once a newer draft exists.
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_run uuid;
begin
  v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
  insert into t values ('draft_run2', v_run::text);
end $$;
reset role;
select public.ai_finish_run((select v::uuid from t where k = 'draft_run2'), 'succeeded', 'claude-sonnet-5-5', 1, 1, 0, 0, 1, 1, 'end_turn', null, null);
select pg_temp.act_as('00000000-0000-4000-8000-00000000e001') \gset ignored_
do $$
declare v_p uuid := (select v::uuid from t where k = 'proposal'); v_d uuid := (select v::uuid from t where k = 'draft');
begin
  perform public.save_draft(v_p, (select v::uuid from t where k = 'draft_run2'), (select v::uuid from t where k = 'analysis'),
    '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Draft two"}]}]'::jsonb);
  begin
    perform public.edit_draft_section(v_d, 'introduction', 2, 'Introduction', '[{"type":"paragraph","text":"x"}]', '[]', '{}');
    raise exception 'FAIL: an older draft was edited';
  exception when sqlstate 'PX409' then null;
  end;
  raise notice 'PASS: only the newest draft can be edited';
end $$;

reset role;
rollback;
