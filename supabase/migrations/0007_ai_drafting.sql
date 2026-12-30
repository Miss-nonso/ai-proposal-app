-- 0007_ai_drafting.sql — Checkpoint 1.3: AI intake analysis and drafting.
--
-- * ai_runs: one row per Claude call. A run is reserved (inside the spend and
--   per-proposal limits, under a lock) before the call and finished after it.
-- * intake_analyses + analysis_decisions: what the intake check found and what
--   the salesperson decided about each finding.
-- * drafts + draft_sections: AI-written prose. A new draft never overwrites an
--   older one; the newest is the current draft.
-- Every status change happens inside these functions and is logged in the
-- same transaction.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

insert into public.app_settings (key, value) values
  ('ai_settings', jsonb_build_object(
     'daily_spend_cap_micro_usd', 3000000,      -- $3.00 per business day, all users
     'drafts_per_proposal_per_day', 5,
     'analyses_per_proposal_per_day', 10,
     'analysis_model', 'claude-sonnet-5-5',
     'draft_model', 'claude-sonnet-5-5',
     'analysis_effort', 'low',
     'draft_effort', 'low'))
on conflict (key) do nothing;

create or replace function public.ai_setting(p_key text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select value -> p_key from public.app_settings where key = 'ai_settings'
$$;

-- Start of the current business day (business timezone setting), as UTC.
create or replace function public.business_day_start()
returns timestamptz language sql stable security definer set search_path = '' as $$
  select (date_trunc('day', now() at time zone tz) at time zone tz)
  from (select coalesce((select value #>> '{}' from public.app_settings where key = 'business_timezone'),
                        'Africa/Lagos') as tz) s
$$;

-- ---------------------------------------------------------------------------
-- AI runs
-- ---------------------------------------------------------------------------

create table public.ai_runs (
  id                  uuid primary key default gen_random_uuid(),
  proposal_id         uuid not null references public.proposals (id) on delete cascade,
  actor_id            uuid not null references public.profiles (id),
  purpose             text not null check (purpose in ('analysis', 'draft')),
  model               text not null check (char_length(model) between 1 and 60),
  served_model        text check (char_length(served_model) <= 60),
  status              text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  intake_revision     integer not null,
  reserved_micro_usd  bigint not null check (reserved_micro_usd between 1 and 2000000),
  cost_micro_usd      bigint check (cost_micro_usd >= 0),
  input_tokens        integer check (input_tokens >= 0),
  output_tokens       integer check (output_tokens >= 0),
  cache_read_tokens   integer check (cache_read_tokens >= 0),
  cache_write_tokens  integer check (cache_write_tokens >= 0),
  duration_ms         integer check (duration_ms >= 0),
  stop_reason         text check (char_length(stop_reason) <= 40),
  error_kind          text check (char_length(error_kind) <= 40),
  error_reference     text check (error_reference is null or error_reference ~ '^ERR-[A-Z0-9]{6,12}$'),
  created_at          timestamptz not null default now(),
  finished_at         timestamptz
);

create index ai_runs_day_idx on public.ai_runs (created_at desc);
create index ai_runs_proposal_idx on public.ai_runs (proposal_id, created_at desc);

alter table public.ai_runs enable row level security;
create policy ai_runs_select on public.ai_runs
  for select to authenticated using (public.can_view_proposal(proposal_id));

-- Money counted against today's ceiling: finished runs at their real cost,
-- unfinished ones at their reservation (a crashed call still counts).
create or replace function public.ai_spent_today_micro_usd()
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when status = 'reserved' then reserved_micro_usd
                           else coalesce(cost_micro_usd, 0) end), 0)::bigint
  from public.ai_runs where created_at >= public.business_day_start()
$$;

-- ---------------------------------------------------------------------------
-- Intake analysis
-- ---------------------------------------------------------------------------

create table public.intake_analyses (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id) on delete cascade,
  run_id           uuid unique references public.ai_runs (id),
  intake_revision  integer not null,
  summary          text not null default '' check (char_length(summary) <= 2000),
  findings         jsonb not null check (jsonb_typeof(findings) = 'array' and jsonb_array_length(findings) <= 40),
  created_by       uuid not null references public.profiles (id),
  created_at       timestamptz not null default now()
);
create index intake_analyses_proposal_idx on public.intake_analyses (proposal_id, created_at desc);

create table public.analysis_decisions (
  analysis_id  uuid not null references public.intake_analyses (id) on delete cascade,
  finding_id   text not null check (finding_id ~ '^[A-Z][0-9]{1,3}$'),
  decision     text not null check (decision in ('fixed', 'accept_gap', 'accept', 'proceed', 'adjust', 'use_notes', 'use_file', 'noted')),
  note         text not null default '' check (char_length(note) <= 1000),
  decided_by   uuid not null references public.profiles (id),
  decided_at   timestamptz not null default now(),
  primary key (analysis_id, finding_id)
);

alter table public.intake_analyses enable row level security;
alter table public.analysis_decisions enable row level security;
create policy intake_analyses_select on public.intake_analyses
  for select to authenticated using (public.can_view_proposal(proposal_id));
create policy analysis_decisions_select on public.analysis_decisions
  for select to authenticated using (exists (
    select 1 from public.intake_analyses a where a.id = analysis_id and public.can_view_proposal(a.proposal_id)));

create or replace function public.latest_analysis_id(p_proposal_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.intake_analyses where proposal_id = p_proposal_id
  order by created_at desc, id desc limit 1
$$;

-- Blocking findings in the latest analysis that have no decision yet.
create or replace function public.unresolved_blocking_count(p_proposal_id uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.intake_analyses a
  cross join lateral jsonb_array_elements(a.findings) f
  where a.id = public.latest_analysis_id(p_proposal_id)
    and (f ->> 'blocking')::boolean
    and not exists (select 1 from public.analysis_decisions d
                    where d.analysis_id = a.id and d.finding_id = f ->> 'id')
$$;

-- Moves a proposal between "needs information" and "draft" to match its
-- unresolved blocking findings, and logs the change. Internal helper.
create or replace function public.sync_information_status(p_proposal_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_new text;
  v_open integer := public.unresolved_blocking_count(p_proposal_id);
begin
  select status into v_status from public.proposals where id = p_proposal_id for update;
  v_new := case
    when v_open > 0 and v_status in ('draft', 'changes_requested') then 'needs_information'
    when v_open = 0 and v_status = 'needs_information' then 'draft'
    else v_status end;
  if v_new is distinct from v_status then
    update public.proposals set status = v_new, updated_at = now() where id = p_proposal_id;
    perform public.log_event('proposal.status_changed',
      case when v_new = 'needs_information'
           then 'Needs information: ' || v_open || ' blocking gap' || case when v_open = 1 then '' else 's' end
           else 'All blocking gaps resolved; back to draft' end,
      jsonb_build_object('from', v_status, 'to', v_new, 'unresolved_blocking', v_open),
      p_proposal_id);
  end if;
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Drafts
-- ---------------------------------------------------------------------------

create table public.drafts (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id) on delete cascade,
  number           integer not null check (number >= 1),
  run_id           uuid not null unique references public.ai_runs (id),
  analysis_id      uuid references public.intake_analyses (id),
  intake_revision  integer not null,
  blocked_flags    integer not null default 0,
  review_flags     integer not null default 0,
  notes            jsonb not null default '[]'::jsonb check (jsonb_typeof(notes) = 'array'),
  created_by       uuid not null references public.profiles (id),
  created_at       timestamptz not null default now(),
  unique (proposal_id, number)
);

create table public.draft_sections (
  draft_id  uuid not null references public.drafts (id) on delete cascade,
  key       text not null check (key in ('introduction', 'understanding', 'approach', 'scope', 'deliverables',
                                         'implementation', 'assumptions', 'next_steps')),
  position  integer not null check (position between 0 and 20),
  title     text not null check (char_length(title) between 1 and 120),
  blocks    jsonb not null check (jsonb_typeof(blocks) = 'array'),
  sources   jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  flags     jsonb not null default '[]'::jsonb check (jsonb_typeof(flags) = 'array'),
  origin    text not null default 'ai' check (origin in ('ai', 'edited')),
  primary key (draft_id, key)
);

alter table public.drafts enable row level security;
alter table public.draft_sections enable row level security;
create policy drafts_select on public.drafts
  for select to authenticated using (public.can_view_proposal(proposal_id));
create policy draft_sections_select on public.draft_sections
  for select to authenticated using (exists (
    select 1 from public.drafts d where d.id = draft_id and public.can_view_proposal(d.proposal_id)));

-- ---------------------------------------------------------------------------
-- Functions called by the server
-- ---------------------------------------------------------------------------

-- Reserve a Claude call within the limits. Raises:
--   42501 not allowed · PX409 intake changed · PX423 blocking gaps open
--   PX402 daily spend ceiling · PX429 per-proposal daily limit · PX503 failure switch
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
  v_spent bigint;
  v_id uuid;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal (not yours, not editable in its current status, or your access changed)'
      using errcode = 'insufficient_privilege';
  end if;
  if p_purpose not in ('analysis', 'draft') then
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

  if p_purpose = 'draft' then
    if public.latest_analysis_id(p_proposal_id) is null then
      raise exception 'Check the intake before drafting' using errcode = 'PX423';
    end if;
    if public.unresolved_blocking_count(p_proposal_id) > 0 or v_status = 'needs_information' then
      raise exception 'Resolve the blocking gaps before drafting' using errcode = 'PX423';
    end if;
  end if;

  -- One reservation at a time across the whole app, so two clicks can't both
  -- slip under the ceiling.
  perform pg_advisory_xact_lock(hashtext('public.ai_runs.budget'));

  v_spent := public.ai_spent_today_micro_usd();
  if v_spent + greatest(p_reserve_micro_usd, 1) > v_cap then
    raise exception 'budget:%:%', v_spent, v_cap using errcode = 'PX402';
  end if;

  v_limit := coalesce((public.ai_setting(case p_purpose when 'draft' then 'drafts_per_proposal_per_day'
                                                   else 'analyses_per_proposal_per_day' end))::integer, 5);
  select count(*) into v_used from public.ai_runs
   where proposal_id = p_proposal_id and purpose = p_purpose and status <> 'failed'
     and created_at >= public.business_day_start();
  if v_used >= v_limit then
    raise exception 'limit:%', v_limit using errcode = 'PX429';
  end if;

  insert into public.ai_runs (proposal_id, actor_id, purpose, model, intake_revision, reserved_micro_usd)
  values (p_proposal_id, auth.uid(), p_purpose, p_model, v_revision, least(greatest(p_reserve_micro_usd, 1), 2000000))
  returning id into v_id;
  return v_id;
end;
$$;

-- Record the outcome of a call. Server only (service role): users can't
-- rewrite what a call cost.
create or replace function public.ai_finish_run(
  p_run_id uuid,
  p_status text,
  p_served_model text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_cache_read_tokens integer,
  p_cache_write_tokens integer,
  p_cost_micro_usd bigint,
  p_duration_ms integer,
  p_stop_reason text,
  p_error_kind text,
  p_error_reference text
)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('succeeded', 'failed') then
    raise exception 'Unknown run status' using errcode = '22023';
  end if;
  update public.ai_runs set
    status = p_status,
    served_model = p_served_model,
    input_tokens = p_input_tokens,
    output_tokens = p_output_tokens,
    cache_read_tokens = p_cache_read_tokens,
    cache_write_tokens = p_cache_write_tokens,
    cost_micro_usd = coalesce(p_cost_micro_usd, 0),
    duration_ms = p_duration_ms,
    stop_reason = p_stop_reason,
    error_kind = p_error_kind,
    error_reference = p_error_reference,
    finished_at = now()
  where id = p_run_id and status = 'reserved';
  if not found then
    raise exception 'This AI run is unknown or already finished' using errcode = 'P0002';
  end if;
end;
$$;

-- A run may be used once, by its own actor, for its own proposal and purpose.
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
     or exists (select 1 from public.drafts where run_id = p_run_id) then
    raise exception 'This AI result was already saved' using errcode = 'insufficient_privilege';
  end if;
  return v_run;
end;
$$;

create or replace function public.save_analysis(
  p_proposal_id uuid,
  p_run_id uuid,            -- null when the check ran in code only (no AI call)
  p_intake_revision integer,
  p_summary text,
  p_findings jsonb
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_f jsonb;
  v_ids text[] := '{}';
  v_blocking integer := 0;
  v_status text;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  if p_run_id is not null then
    perform public.ai_claim_run(p_run_id, p_proposal_id, 'analysis');
  end if;
  if jsonb_typeof(p_findings) <> 'array' or jsonb_array_length(p_findings) > 40 then
    raise exception 'Findings must be a list of at most 40 entries' using errcode = '22023';
  end if;
  for v_f in select * from jsonb_array_elements(p_findings) loop
    if coalesce(v_f ->> 'id', '') !~ '^[A-Z][0-9]{1,3}$'
       or v_f ->> 'kind' not in ('missing', 'vague', 'mismatch', 'conflict', 'question')
       or jsonb_typeof(v_f -> 'blocking') <> 'boolean'
       or char_length(coalesce(v_f ->> 'title', '')) not between 1 and 300
       or (v_f ->> 'id') = any (v_ids) then
      raise exception 'Malformed finding' using errcode = '22023';
    end if;
    v_ids := v_ids || (v_f ->> 'id');
    if (v_f ->> 'blocking')::boolean then v_blocking := v_blocking + 1; end if;
  end loop;

  insert into public.intake_analyses (proposal_id, run_id, intake_revision, summary, findings, created_by)
  values (p_proposal_id, p_run_id, p_intake_revision, left(coalesce(p_summary, ''), 2000), p_findings, auth.uid())
  returning id into v_id;

  perform public.log_event('analysis.completed',
    'Intake checked: ' || jsonb_array_length(p_findings) || ' finding' ||
      case when jsonb_array_length(p_findings) = 1 then '' else 's' end ||
      ', ' || v_blocking || ' blocking' || case when p_run_id is null then ' (no AI call needed)' else '' end,
    jsonb_build_object('analysis_id', v_id, 'run_id', p_run_id, 'intake_revision', p_intake_revision,
                       'findings', jsonb_array_length(p_findings), 'blocking', v_blocking),
    p_proposal_id);

  v_status := public.sync_information_status(p_proposal_id);
  return v_id;
end;
$$;

create or replace function public.decide_finding(
  p_analysis_id uuid,
  p_finding_id text,
  p_decision text,
  p_note text default ''
)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.intake_analyses;
  v_f jsonb;
  v_allowed text[];
  v_labels constant jsonb := '{"fixed":"fixed in the intake","accept_gap":"accepted as a marked gap",
    "accept":"accepted as written","proceed":"proceed as is","adjust":"intake to be adjusted",
    "use_notes":"use the intake notes","use_file":"use the file","noted":"noted"}';
begin
  select * into v_a from public.intake_analyses where id = p_analysis_id;
  if not found or not public.can_edit_proposal(v_a.proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  if public.latest_analysis_id(v_a.proposal_id) <> p_analysis_id then
    raise exception 'This check was replaced by a newer one. Reload the page.' using errcode = 'PX409';
  end if;

  select f into v_f from jsonb_array_elements(v_a.findings) f where f ->> 'id' = p_finding_id;
  if v_f is null then
    raise exception 'Unknown finding' using errcode = '22023';
  end if;
  v_allowed := case v_f ->> 'kind'
    when 'missing'  then array['fixed', 'accept_gap']
    when 'vague'    then array['fixed', 'accept']
    when 'mismatch' then array['proceed', 'adjust']
    when 'conflict' then array['use_notes', 'use_file']
    else array['noted', 'fixed'] end;
  if not (p_decision = any (v_allowed)) then
    raise exception 'That decision does not apply to this finding' using errcode = '22023';
  end if;

  insert into public.analysis_decisions (analysis_id, finding_id, decision, note, decided_by)
  values (p_analysis_id, p_finding_id, p_decision, left(coalesce(p_note, ''), 1000), auth.uid())
  on conflict (analysis_id, finding_id) do update
    set decision = excluded.decision, note = excluded.note, decided_by = excluded.decided_by, decided_at = now();

  perform public.log_event('analysis.decision',
    left(v_f ->> 'title', 300) || ': ' || (v_labels ->> p_decision),
    jsonb_build_object('analysis_id', p_analysis_id, 'finding_id', p_finding_id, 'kind', v_f ->> 'kind',
                       'blocking', (v_f ->> 'blocking')::boolean, 'decision', p_decision),
    v_a.proposal_id);

  return public.sync_information_status(v_a.proposal_id);
end;
$$;

create or replace function public.save_draft(
  p_proposal_id uuid,
  p_run_id uuid,
  p_analysis_id uuid,
  p_sections jsonb,
  p_notes jsonb default '[]'::jsonb
)
returns table (id uuid, number integer)
language plpgsql security definer set search_path = '' as $$
declare
  v_run public.ai_runs;
  v_id uuid;
  v_number integer;
  v_s jsonb;
  v_pos integer := 0;
  v_blocked integer := 0;
  v_review integer := 0;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  v_run := public.ai_claim_run(p_run_id, p_proposal_id, 'draft');
  if public.unresolved_blocking_count(p_proposal_id) > 0 then
    raise exception 'Resolve the blocking gaps before drafting' using errcode = 'PX423';
  end if;
  if jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) not between 1 and 10 then
    raise exception 'A draft needs 1 to 10 sections' using errcode = '22023';
  end if;

  perform 1 from public.proposals where proposals.id = p_proposal_id for update;
  select coalesce(max(d.number), 0) + 1 into v_number from public.drafts d where d.proposal_id = p_proposal_id;

  insert into public.drafts (proposal_id, number, run_id, analysis_id, intake_revision, notes, created_by)
  values (p_proposal_id, v_number, p_run_id, p_analysis_id, v_run.intake_revision,
          case when jsonb_typeof(p_notes) = 'array' then p_notes else '[]'::jsonb end, auth.uid())
  returning drafts.id into v_id;

  for v_s in select * from jsonb_array_elements(p_sections) loop
    insert into public.draft_sections (draft_id, key, position, title, blocks, sources, flags, origin)
    values (v_id, v_s ->> 'key', v_pos, v_s ->> 'title', v_s -> 'blocks',
            coalesce(v_s -> 'sources', '[]'::jsonb), coalesce(v_s -> 'flags', '[]'::jsonb), 'ai');
    select v_blocked + count(*) filter (where fl ->> 'severity' = 'blocked'),
           v_review + count(*) filter (where fl ->> 'severity' = 'review')
      into v_blocked, v_review
      from jsonb_array_elements(coalesce(v_s -> 'flags', '[]'::jsonb)) fl;
    v_pos := v_pos + 1;
  end loop;

  update public.drafts set blocked_flags = v_blocked, review_flags = v_review where drafts.id = v_id;
  update public.proposals set updated_at = now() where proposals.id = p_proposal_id;

  perform public.log_event('draft.generated',
    'AI draft ' || v_number || ' generated (' || v_pos || ' sections, ' || v_blocked || ' blocked, '
      || v_review || ' to review)',
    jsonb_build_object('draft_id', v_id, 'run_id', p_run_id, 'model', coalesce(v_run.served_model, v_run.model),
                       'intake_revision', v_run.intake_revision, 'blocked_flags', v_blocked, 'review_flags', v_review),
    p_proposal_id);

  return query select v_id, v_number;
end;
$$;

-- What the panel shows: today's spend against the ceiling, and this
-- proposal's remaining runs.
create or replace function public.ai_usage(p_proposal_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_view_proposal(p_proposal_id) then
    raise exception 'Not found' using errcode = 'insufficient_privilege';
  end if;
  return jsonb_build_object(
    'spent_micro_usd', public.ai_spent_today_micro_usd(),
    'cap_micro_usd', coalesce((public.ai_setting('daily_spend_cap_micro_usd'))::bigint, 3000000),
    'drafts_used', (select count(*) from public.ai_runs where proposal_id = p_proposal_id and purpose = 'draft'
                      and status <> 'failed' and created_at >= public.business_day_start()),
    'drafts_limit', coalesce((public.ai_setting('drafts_per_proposal_per_day'))::integer, 5),
    'analyses_used', (select count(*) from public.ai_runs where proposal_id = p_proposal_id and purpose = 'analysis'
                        and status <> 'failed' and created_at >= public.business_day_start()),
    'analyses_limit', coalesce((public.ai_setting('analyses_per_proposal_per_day'))::integer, 10),
    'unresolved_blocking', public.unresolved_blocking_count(p_proposal_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on public.ai_runs, public.intake_analyses, public.analysis_decisions,
              public.drafts, public.draft_sections from anon;
revoke insert, update, delete, truncate on public.ai_runs, public.intake_analyses, public.analysis_decisions,
              public.drafts, public.draft_sections from authenticated;
grant select on public.ai_runs, public.intake_analyses, public.analysis_decisions,
              public.drafts, public.draft_sections to authenticated;
grant select, insert, update, delete on public.ai_runs, public.intake_analyses, public.analysis_decisions,
              public.drafts, public.draft_sections to service_role;

do $$
declare f text;
begin
  -- Callable by signed-in users (each checks permissions itself).
  foreach f in array array[
    'ai_reserve_run(uuid, text, text, bigint, integer)',
    'save_analysis(uuid, uuid, integer, text, jsonb)',
    'decide_finding(uuid, text, text, text)',
    'save_draft(uuid, uuid, uuid, jsonb, jsonb)',
    'ai_usage(uuid)',
    'unresolved_blocking_count(uuid)',
    'latest_analysis_id(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- Internal helpers and the server-only finish call.
  foreach f in array array[
    'ai_finish_run(uuid, text, text, integer, integer, integer, integer, bigint, integer, text, text, text)',
    'ai_claim_run(uuid, uuid, text)',
    'sync_information_status(uuid)',
    'ai_spent_today_micro_usd()',
    'ai_setting(text)',
    'business_day_start()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
