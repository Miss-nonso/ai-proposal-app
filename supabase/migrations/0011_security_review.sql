-- 0011_security_review.sql
-- Stage 1 security review fixes.
--
-- 1. Signed-in users can no longer call log_event directly (they could write
--    any entry against any proposal). The app logs sign-in, sign-out and
--    attachment uploads through narrow functions that build the entry
--    themselves and check access. Everything else already logs inside the
--    function that changes state.
-- 2. AI budget: a reservation is capped per task, a user may hold at most two
--    open reservations, and a reservation that is never finished stops
--    counting against the daily ceiling after 15 minutes.
-- 3. save_analysis: an intake check saved without an AI run must report the
--    blocking gaps it found (that is the only legitimate code-only path).
-- 4. save_draft: every section is validated like a hand edit.
-- 5. Internal helpers are no longer callable by signed-in users.
-- 6. The rate card (minimum prices and discount limit) is readable by
--    managers and admins only.

-- ---------------------------------------------------------------------------
-- 1. Logging
-- ---------------------------------------------------------------------------

create or replace function public.log_auth_event(p_kind text)
returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = 'insufficient_privilege';
  end if;
  if p_kind = 'signed_in' then
    return public.log_event('auth.signed_in', 'Signed in');
  elsif p_kind = 'signed_out' then
    return public.log_event('auth.signed_out', 'Signed out');
  end if;
  raise exception 'Unknown sign-in event' using errcode = '22023';
end;
$$;

create or replace function public.log_attachment_added(p_attachment_id uuid)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  a public.attachments;
begin
  select * into a from public.attachments where id = p_attachment_id;
  if a.id is null or not public.can_edit_proposal(a.proposal_id) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  if a.status = 'pending' then
    raise exception 'The file has not been checked yet' using errcode = '22023';
  end if;
  if exists (select 1 from public.events e
              where e.proposal_id = a.proposal_id and e.event_type = 'attachment.added'
                and e.details ->> 'attachment_id' = a.id::text) then
    raise exception 'Already logged' using errcode = '22023';
  end if;
  if a.purpose = 'pasted' then
    return public.log_event('attachment.added',
      'Pasted text “' || a.file_name || '” added',
      jsonb_build_object('attachment_id', a.id),
      a.proposal_id);
  end if;
  return public.log_event('attachment.added',
    a.file_name || ' added (' || replace(a.status, '_', ' ')
      || coalesce(': ' || a.status_reason, '') || ')',
    jsonb_build_object('attachment_id', a.id, 'status', a.status, 'sha256', a.sha256),
    a.proposal_id);
end;
$$;

revoke all on function public.log_auth_event(text) from public, anon;
revoke all on function public.log_attachment_added(uuid) from public, anon;
grant execute on function public.log_auth_event(text) to authenticated;
grant execute on function public.log_attachment_added(uuid) to authenticated;

revoke execute on function public.log_event(text, text, jsonb, uuid, text) from authenticated;

-- ---------------------------------------------------------------------------
-- 2. AI budget
-- ---------------------------------------------------------------------------

-- A reservation that was never finished (crashed function, or a direct call)
-- stops counting after 15 minutes. Vercel functions stop after 5.
create or replace function public.ai_spent_today_micro_usd()
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when status = 'reserved'
                           then case when created_at > now() - interval '15 minutes' then reserved_micro_usd else 0 end
                           else coalesce(cost_micro_usd, 0) end), 0)::bigint
  from public.ai_runs where created_at >= public.business_day_start()
$$;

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
  if p_purpose not in ('analysis', 'draft', 'section') then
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
                     case p_purpose when 'draft' then 500000 when 'analysis' then 250000 else 200000 end);

  perform pg_advisory_xact_lock(hashtext('public.ai_runs.budget'));

  v_spent := public.ai_spent_today_micro_usd();
  if v_spent + v_reserve > v_cap then
    raise exception 'budget:%:%', v_spent, v_cap using errcode = 'PX402';
  end if;

  v_limit := coalesce((public.ai_setting(case p_purpose
                         when 'draft' then 'drafts_per_proposal_per_day'
                         when 'section' then 'sections_per_proposal_per_day'
                         else 'analyses_per_proposal_per_day' end))::integer,
                      case p_purpose when 'section' then 20 else 5 end);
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
-- 3. save_analysis: a code-only check must carry the blocking gaps
-- ---------------------------------------------------------------------------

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

  -- The app skips the AI only when the intake is too thin to review, and then
  -- it always reports what blocks. A clean result needs a real AI run.
  if p_run_id is null and v_blocking = 0 then
    raise exception 'An intake check without an AI run must list the blocking gaps' using errcode = '22023';
  end if;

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

-- ---------------------------------------------------------------------------
-- 4. save_draft: validate every section
-- ---------------------------------------------------------------------------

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
  v_basis jsonb;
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
  for v_s in select * from jsonb_array_elements(p_sections) loop
    if jsonb_typeof(v_s) <> 'object' or char_length(coalesce(v_s ->> 'title', '')) not between 1 and 120 then
      raise exception 'Each section needs a title' using errcode = '22023';
    end if;
    perform public.validate_section_content(
      v_s -> 'blocks',
      coalesce(v_s -> 'flags', '[]'::jsonb),
      case when jsonb_typeof(v_s -> 'basis') = 'object' then v_s -> 'basis' else '{}'::jsonb end,
      coalesce(v_s -> 'sources', '[]'::jsonb));
  end loop;
  if p_notes is not null and jsonb_typeof(p_notes) = 'array' and jsonb_array_length(p_notes) > 40 then
    raise exception 'Too many draft notes' using errcode = '22023';
  end if;

  perform 1 from public.proposals where proposals.id = p_proposal_id for update;
  select coalesce(max(d.number), 0) + 1 into v_number from public.drafts d where d.proposal_id = p_proposal_id;

  insert into public.drafts (proposal_id, number, run_id, analysis_id, intake_revision, notes, created_by)
  values (p_proposal_id, v_number, p_run_id, p_analysis_id, v_run.intake_revision,
          case when jsonb_typeof(p_notes) = 'array' then p_notes else '[]'::jsonb end, auth.uid())
  returning drafts.id into v_id;

  for v_s in select * from jsonb_array_elements(p_sections) loop
    v_basis := case when jsonb_typeof(v_s -> 'basis') = 'object' then v_s -> 'basis' else '{}'::jsonb end;
    insert into public.draft_sections (draft_id, key, position, title, blocks, sources, flags, origin, basis, updated_by)
    values (v_id, v_s ->> 'key', v_pos, v_s ->> 'title', v_s -> 'blocks',
            coalesce(v_s -> 'sources', '[]'::jsonb), coalesce(v_s -> 'flags', '[]'::jsonb), 'ai',
            v_basis, auth.uid());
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

-- ---------------------------------------------------------------------------
-- 5. Internal helpers: callable only from other functions
-- ---------------------------------------------------------------------------

revoke execute on function public.latest_analysis_id(uuid) from authenticated;
revoke execute on function public.unresolved_blocking_count(uuid) from authenticated;
revoke execute on function public.latest_draft_id(uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 6. Rate card: managers and admins only
-- ---------------------------------------------------------------------------

drop policy app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (public.is_active_user() and (key <> 'rate_card' or public.has_role('manager')));
