-- 0021: "Fill in from your files" (Checkpoint 3.3b part B).
--
-- * A new AI task, 'fill', with its own reservation cap and daily limit, under
--   the same daily spend ceiling as every other AI call.
-- * intake_fill_runs: the suggestions one run produced (never applied by
--   themselves). intake_fill_decisions: what the salesperson did with each.
-- * save_fill_suggestions / decide_fill_suggestion check rights and state and
--   write the event log in the same transaction. If logging fails, the action fails.

-- ---------------------------------------------------------------------------
-- 1. The 'fill' purpose
-- ---------------------------------------------------------------------------

alter table public.ai_runs drop constraint ai_runs_purpose_check;
alter table public.ai_runs add constraint ai_runs_purpose_check check (purpose in ('analysis', 'draft', 'section', 'fill'));

update public.app_settings
   set value = value || jsonb_build_object('fills_per_proposal_per_day', 10)
 where key = 'ai_settings' and not (value ? 'fills_per_proposal_per_day');

create or replace function public.ai_reserve_run(
  p_proposal_id uuid,
  p_purpose text,
  p_model text,
  p_reserve_micro_usd bigint,
  p_expected_revision integer
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_revision integer;
  v_status text;
  v_cap bigint := coalesce((public.ai_setting('daily_spend_cap_micro_usd'))::bigint, 3000000);
  v_limit integer;
  v_used integer;
  v_open integer;
  v_spent bigint;
  v_reserve bigint;
  v_id uuid;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal (not yours, not editable in its current status, or your access changed)'
      using errcode = 'insufficient_privilege';
  end if;
  if p_purpose not in ('analysis', 'draft', 'section', 'fill') then
    raise exception 'Unknown AI task' using errcode = '22023';
  end if;
  if public.failure_active('ai') then
    raise exception 'Simulated failure: AI generation (failure switch is on)' using errcode = 'PX503';
  end if;

  select i.revision, p.status into v_revision, v_status
    from public.proposal_intakes i join public.proposals p on p.id = i.proposal_id
   where i.proposal_id = p_proposal_id;
  if v_revision is distinct from p_expected_revision then
    raise exception 'stale:%', v_revision using errcode = 'PX409';
  end if;

  if p_purpose in ('draft', 'section') then
    if public.latest_analysis_id(p_proposal_id) is null then
      raise exception 'Check the intake before drafting' using errcode = 'PX423';
    end if;
    if public.unresolved_blocking_count(p_proposal_id) > 0 or v_status = 'needs_information' then
      raise exception 'Resolve the blocking gaps before drafting' using errcode = 'PX423';
    end if;
  end if;
  if p_purpose = 'section' and public.latest_draft_id(p_proposal_id) is null then
    raise exception 'Generate a draft first' using errcode = 'PX423';
  end if;

  -- Never more than the largest call of this kind can cost (the app's
  -- estimates are well below these), whatever the caller asks for.
  v_reserve := least(greatest(coalesce(p_reserve_micro_usd, 1), 1),
                     case p_purpose when 'draft' then 500000 when 'analysis' then 250000
                                    when 'fill' then 150000 else 200000 end);

  perform pg_advisory_xact_lock(hashtext('public.ai_runs.budget'));

  v_spent := public.ai_spent_today_micro_usd();
  if v_spent + v_reserve > v_cap then
    raise exception 'budget:%:%', v_spent, v_cap using errcode = 'PX402';
  end if;

  v_limit := coalesce((public.ai_setting(case p_purpose
                         when 'draft' then 'drafts_per_proposal_per_day'
                         when 'section' then 'sections_per_proposal_per_day'
                         when 'fill' then 'fills_per_proposal_per_day'
                         else 'analyses_per_proposal_per_day' end))::integer,
                      case p_purpose when 'section' then 20 when 'fill' then 10 else 5 end);
  select count(*) into v_used from public.ai_runs
   where proposal_id = p_proposal_id and purpose = p_purpose and status <> 'failed'
     and created_at >= public.business_day_start();
  if v_used >= v_limit then
    raise exception 'limit:%', v_limit using errcode = 'PX429';
  end if;

  -- At most two calls in flight per person (each finishes or stops counting
  -- after 15 minutes), so nobody can hold the day's budget with reservations.
  select count(*) into v_open from public.ai_runs
   where actor_id = auth.uid() and status = 'reserved' and created_at > now() - interval '15 minutes';
  if v_open >= 2 then
    raise exception 'busy' using errcode = 'PX429';
  end if;

  insert into public.ai_runs (proposal_id, actor_id, purpose, model, intake_revision, reserved_micro_usd)
  values (p_proposal_id, auth.uid(), p_purpose, p_model, v_revision, v_reserve)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------

create table public.intake_fill_runs (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id) on delete cascade,
  run_id           uuid not null unique references public.ai_runs (id),
  intake_revision  integer not null,
  suggestions      jsonb not null check (jsonb_typeof(suggestions) = 'array' and jsonb_array_length(suggestions) <= 80),
  notes            jsonb not null default '[]'::jsonb check (jsonb_typeof(notes) = 'array' and jsonb_array_length(notes) <= 30),
  created_by       uuid not null references public.profiles (id),
  created_at       timestamptz not null default now()
);
create index intake_fill_runs_proposal_idx on public.intake_fill_runs (proposal_id, created_at desc);

create table public.intake_fill_decisions (
  fill_id        uuid not null references public.intake_fill_runs (id) on delete cascade,
  suggestion_id  text not null check (suggestion_id ~ '^S[0-9]{1,3}$'),
  decision       text not null check (decision in ('accepted', 'dismissed')),
  option_index   integer check (option_index between 0 and 9),
  decided_by     uuid not null references public.profiles (id),
  decided_at     timestamptz not null default now(),
  primary key (fill_id, suggestion_id)
);

alter table public.intake_fill_runs enable row level security;
alter table public.intake_fill_decisions enable row level security;
create policy intake_fill_runs_select on public.intake_fill_runs
  for select to authenticated using (public.can_view_proposal(proposal_id));
create policy intake_fill_decisions_select on public.intake_fill_decisions
  for select to authenticated using (exists (
    select 1 from public.intake_fill_runs r where r.id = fill_id and public.can_view_proposal(r.proposal_id)));
-- No insert/update/delete policies: writes go through the functions below only.
revoke insert, update, delete, truncate on public.intake_fill_runs, public.intake_fill_decisions from anon, authenticated;
grant select on public.intake_fill_runs, public.intake_fill_decisions to authenticated;
grant all on public.intake_fill_runs, public.intake_fill_decisions to service_role;

-- A fill result can be claimed once, like every other AI result.
create or replace function public.ai_claim_run(p_run_id uuid, p_proposal_id uuid, p_purpose text)
returns public.ai_runs language plpgsql security definer set search_path = '' as $$
declare
  v_run public.ai_runs;
begin
  select * into v_run from public.ai_runs where id = p_run_id for update;
  if not found or v_run.proposal_id <> p_proposal_id or v_run.actor_id <> auth.uid()
     or v_run.purpose <> p_purpose or v_run.status <> 'succeeded' then
    raise exception 'This AI result cannot be saved here' using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from public.intake_analyses where run_id = p_run_id)
     or exists (select 1 from public.drafts where run_id = p_run_id)
     or exists (select 1 from public.section_runs where run_id = p_run_id)
     or exists (select 1 from public.intake_fill_runs where run_id = p_run_id) then
    raise exception 'This AI result was already saved' using errcode = 'insufficient_privilege';
  end if;
  return v_run;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. save_fill_suggestions
-- ---------------------------------------------------------------------------

create or replace function public.save_fill_suggestions(
  p_proposal_id uuid,
  p_run_id uuid,
  p_intake_revision integer,
  p_suggestions jsonb,
  p_notes jsonb default '[]'::jsonb
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_s jsonb;
  v_ids text[] := '{}';
  v_kind text;
  v_open integer := 0;
  v_missing integer := 0;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  perform public.ai_claim_run(p_run_id, p_proposal_id, 'fill');

  if jsonb_typeof(p_suggestions) <> 'array' or jsonb_array_length(p_suggestions) > 80 then
    raise exception 'Suggestions must be a list of at most 80 entries' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_notes, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_notes, '[]'::jsonb)) > 30 then
    raise exception 'Notes must be a list of at most 30 entries' using errcode = '22023';
  end if;

  for v_s in select * from jsonb_array_elements(p_suggestions) loop
    v_kind := v_s ->> 'kind';
    if jsonb_typeof(v_s) <> 'object'
       or coalesce(v_s ->> 'id', '') !~ '^S[0-9]{1,3}$'
       or (v_s ->> 'id') = any (v_ids)
       or v_kind is null or v_kind not in ('text', 'email', 'amount', 'date', 'missing')
       or (v_s ->> 'origin') not in ('ai', 'code')
       or octet_length(v_s::text) > 20000 then
      raise exception 'Malformed suggestion' using errcode = '22023';
    end if;
    -- Written fields only for Claude; amounts, emails and dates come from code.
    if (v_kind = 'text' and (v_s ->> 'field') not in ('company_name', 'contact_name', 'greeting_name', 'client_needs',
          'project_scope', 'goals', 'recommended_services', 'deliverables', 'timeline_notes', 'start_condition'))
       or (v_kind in ('email', 'amount', 'date') and (v_s ->> 'origin') <> 'code')
       or (v_kind = 'email' and (v_s ->> 'field') <> 'client_email')
       or (v_kind = 'amount' and ((v_s ->> 'field') <> 'line_items' or jsonb_typeof(v_s -> 'cents') <> 'number'
             or (v_s ->> 'cents')::numeric <= 0 or (v_s ->> 'cents')::numeric <> trunc((v_s ->> 'cents')::numeric)))
       or (v_kind = 'date' and ((v_s ->> 'field') <> 'dates' or coalesce(v_s ->> 'iso', '') !~ '^\d{4}-\d{2}-\d{2}$'))
       or (v_kind in ('text', 'email') and (jsonb_typeof(v_s -> 'options') <> 'array'
             or jsonb_array_length(v_s -> 'options') not between 1 and 10)) then
      raise exception 'Malformed suggestion' using errcode = '22023';
    end if;
    v_ids := v_ids || (v_s ->> 'id');
    if v_kind = 'missing' then v_missing := v_missing + 1; else v_open := v_open + 1; end if;
  end loop;

  insert into public.intake_fill_runs (proposal_id, run_id, intake_revision, suggestions, notes, created_by)
  values (p_proposal_id, p_run_id, p_intake_revision, p_suggestions, coalesce(p_notes, '[]'::jsonb), auth.uid())
  returning id into v_id;

  perform public.log_event('intake.fill_suggested',
    'Suggestions from files: ' || v_open || ' to check' ||
      case when v_missing > 0 then ', ' || v_missing || ' still missing' else '' end,
    jsonb_build_object('fill_id', v_id, 'run_id', p_run_id, 'intake_revision', p_intake_revision,
                       'suggestions', v_open, 'missing', v_missing),
    p_proposal_id);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. decide_fill_suggestion: recorded (and logged) before the app applies it
-- ---------------------------------------------------------------------------

create or replace function public.decide_fill_suggestion(
  p_fill_id uuid,
  p_suggestion_id text,
  p_decision text,
  p_option integer default null
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.intake_fill_runs;
  v_s jsonb;
  v_options integer;
  v_kind text;
  v_source text;
  v_label text;
begin
  select * into v_run from public.intake_fill_runs where id = p_fill_id;
  if not found or not public.can_edit_proposal(v_run.proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  if p_decision not in ('accepted', 'dismissed') then
    raise exception 'Unknown decision' using errcode = '22023';
  end if;
  if exists (select 1 from public.intake_fill_runs r where r.proposal_id = v_run.proposal_id
              and (r.created_at, r.id) > (v_run.created_at, v_run.id)) then
    raise exception 'Newer suggestions exist. Reload the page.' using errcode = 'PX409';
  end if;

  select s into v_s from jsonb_array_elements(v_run.suggestions) s where s ->> 'id' = p_suggestion_id;
  if v_s is null then
    raise exception 'Unknown suggestion' using errcode = '22023';
  end if;
  v_kind := v_s ->> 'kind';
  if v_kind = 'missing' then
    raise exception 'A missing detail is answered by filling in the field' using errcode = '22023';
  end if;
  if exists (select 1 from public.intake_fill_decisions where fill_id = p_fill_id and suggestion_id = p_suggestion_id) then
    raise exception 'This suggestion was already decided' using errcode = 'PX409';
  end if;

  -- Choices between versions name the option; single values must not.
  v_options := case when jsonb_typeof(v_s -> 'options') = 'array' then jsonb_array_length(v_s -> 'options') else 0 end;
  if p_decision = 'accepted' and v_kind in ('text', 'email') then
    if p_option is null or p_option < 0 or p_option >= v_options then
      raise exception 'Choose which version to use' using errcode = '22023';
    end if;
    v_source := v_s -> 'options' -> p_option ->> 'file_name';
  elsif p_option is not null then
    raise exception 'This suggestion has no versions to choose from' using errcode = '22023';
  else
    v_source := coalesce(v_s -> 'source' ->> 'file_name', v_s -> 'options' -> 0 ->> 'file_name');
  end if;
  if p_decision = 'accepted' and v_kind = 'amount' and (v_s ->> 'currency') <> 'USD' then
    raise exception 'Only US dollar amounts can be used' using errcode = '22023';
  end if;

  insert into public.intake_fill_decisions (fill_id, suggestion_id, decision, option_index, decided_by)
  values (p_fill_id, p_suggestion_id, p_decision, case when p_decision = 'accepted' then p_option end, auth.uid());

  v_label := case v_kind when 'amount' then 'an amount' when 'date' then 'a date' when 'email' then 'the client email'
                         else replace(v_s ->> 'field', '_', ' ') end;
  perform public.log_event('intake.fill_' || p_decision,
    case when p_decision = 'accepted' then 'Used ' else 'Dismissed ' end || v_label || ' from ' ||
      coalesce(nullif(v_source, ''), 'a file') ||
      case when v_options > 1 and p_decision = 'accepted' then ' (chosen from ' || v_options || ' versions)' else '' end,
    jsonb_build_object('fill_id', p_fill_id, 'suggestion_id', p_suggestion_id, 'kind', v_kind,
                       'field', v_s ->> 'field', 'option', p_option, 'versions', v_options, 'source', v_source),
    v_run.proposal_id);
end;
$$;

revoke all on function public.save_fill_suggestions(uuid, uuid, integer, jsonb, jsonb) from public, anon;
grant execute on function public.save_fill_suggestions(uuid, uuid, integer, jsonb, jsonb) to authenticated;
revoke all on function public.decide_fill_suggestion(uuid, text, text, integer) from public, anon;
grant execute on function public.decide_fill_suggestion(uuid, text, text, integer) to authenticated;
