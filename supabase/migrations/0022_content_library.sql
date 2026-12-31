-- 0022: Content library and exports (Checkpoint 3.4).
--
-- * content_revisions: every saved value of a setting or case study, with who
--   saved it and which fields changed. Written only by the functions below, in
--   the same transaction as the change and its event-log entry. Admins read it.
-- * case_studies: admin-managed. Only cleared, active ones can be chosen for a
--   proposal. Their text is frozen into each version at submission, so later
--   edits never change a submitted version.
-- * proposal_intakes.case_study_ids: up to 3 chosen case studies. Changing the
--   choice raises the intake revision like any other intake edit.
-- * log_export: managers and admins record a CSV export before it is served.
--   If logging fails, no file is served.

-- ---------------------------------------------------------------------------
-- 1. History of content changes
-- ---------------------------------------------------------------------------

create table public.content_revisions (
  id              bigint generated always as identity primary key,
  content_type    text not null check (content_type in ('setting', 'case_study')),
  content_key     text not null check (char_length(content_key) between 1 and 100),
  value           jsonb not null,
  changed_fields  text[] not null default '{}',
  is_baseline     boolean not null default false,
  changed_by      uuid references public.profiles (id),
  changed_at      timestamptz not null default now()
);

create index content_revisions_key_idx on public.content_revisions (content_type, content_key, id desc);

comment on table public.content_revisions is
  'Every saved value of a setting or case study (who, when, which fields). Append-only; written by SECURITY DEFINER functions.';

alter table public.content_revisions enable row level security;

create policy content_revisions_select on public.content_revisions
  for select to authenticated using (public.has_role('admin'));

-- Append-only, like the event log.
create or replace function public.content_revisions_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Content history cannot be changed or deleted' using errcode = 'insufficient_privilege';
end;
$$;

create trigger content_revisions_no_update
  before update or delete on public.content_revisions
  for each row execute function public.content_revisions_immutable();

-- The value each setting had when history started.
insert into public.content_revisions (content_type, content_key, value, is_baseline, changed_by, changed_at)
select 'setting', s.key, s.value, true, s.updated_by, s.updated_at
  from public.app_settings s
 where s.key not in ('test_mode', 'failure_switch');

-- Saves a setting (as before) and records the new value in the history.
create or replace function public.admin_update_setting(p_key text, p_value jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change settings' using errcode = 'insufficient_privilege';
  end if;
  select value into v_old from public.app_settings where key = p_key for update;
  if v_old is null then
    raise exception 'Unknown setting' using errcode = '22023';
  end if;
  v_new := case when jsonb_typeof(v_old) = 'object' and jsonb_typeof(p_value) = 'object'
                then v_old || p_value else p_value end;
  perform public.validate_setting(p_key, v_new);

  if jsonb_typeof(v_new) = 'object' then
    select coalesce(array_agg(k order by k), '{}') into v_changed
      from (select key as k from jsonb_each(v_new)
            union select key from jsonb_each(case when jsonb_typeof(v_old) = 'object' then v_old else '{}'::jsonb end)) keys
     where (v_old -> k) is distinct from (v_new -> k);
  else
    v_changed := case when v_old is distinct from v_new then array['value'] else '{}' end;
  end if;
  if cardinality(v_changed) = 0 then
    return v_new;
  end if;

  update public.app_settings set value = v_new, updated_by = auth.uid(), updated_at = now() where key = p_key;
  insert into public.content_revisions (content_type, content_key, value, changed_fields, changed_by)
  values ('setting', p_key, v_new, v_changed, auth.uid());
  perform public.log_event('settings.changed',
    'Settings changed: ' || replace(p_key, '_', ' ') || ' (' || array_to_string(v_changed, ', ') || ')',
    jsonb_build_object('key', p_key, 'fields', to_jsonb(v_changed)));
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Case studies
-- ---------------------------------------------------------------------------

create table public.case_studies (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(title) between 1 and 150),
  client_label  text not null default '' check (char_length(client_label) <= 150),
  summary       text not null check (char_length(summary) between 1 and 600),
  body          text not null check (char_length(body) between 1 and 4000),
  cleared       boolean not null default false,
  archived_at   timestamptz,
  revision      integer not null default 1,
  created_by    uuid references public.profiles (id),
  created_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id),
  updated_at    timestamptz not null default now()
);

comment on table public.case_studies is
  'Admin-approved case studies. Only cleared, active ones can be chosen for a proposal; versions keep a frozen copy of the text.';
comment on column public.case_studies.summary is
  'Short summary. This and the title are the only parts sent to the AI (amounts and emails removed).';
comment on column public.case_studies.body is
  'The approved text printed in the proposal, word for word. Never sent to the AI.';

alter table public.case_studies enable row level security;

create policy case_studies_select on public.case_studies
  for select to authenticated
  using (public.has_role('admin') or (public.is_active_user() and cleared and archived_at is null));

revoke insert, update, delete, truncate on public.case_studies, public.content_revisions from anon, authenticated;
revoke select on public.case_studies, public.content_revisions from anon;
grant select on public.case_studies, public.content_revisions to authenticated;
grant select on public.case_studies, public.content_revisions to service_role;

-- Creates (p_id null) or updates a case study. p_value holds title,
-- client_label, summary, body and cleared.
create or replace function public.admin_save_case_study(p_id uuid, p_expected_revision integer, p_value jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_title text := trim(coalesce(p_value ->> 'title', ''));
  v_label text := trim(coalesce(p_value ->> 'client_label', ''));
  v_summary text := trim(coalesce(p_value ->> 'summary', ''));
  v_body text := trim(coalesce(p_value ->> 'body', ''));
  v_cleared boolean;
  v_old public.case_studies;
  v_id uuid;
  v_new jsonb;
  v_changed text[];
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change case studies' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(jsonb_typeof(p_value), '') <> 'object' or coalesce(jsonb_typeof(p_value -> 'cleared'), '') <> 'boolean' then
    raise exception 'Invalid case study' using errcode = '22023';
  end if;
  v_cleared := (p_value ->> 'cleared')::boolean;
  if char_length(v_title) not between 1 and 150 then
    raise exception 'The title must be 1 to 150 characters' using errcode = '22023';
  end if;
  if char_length(v_label) > 150 then
    raise exception 'The client description must be at most 150 characters' using errcode = '22023';
  end if;
  if char_length(v_summary) not between 1 and 600 then
    raise exception 'The summary must be 1 to 600 characters' using errcode = '22023';
  end if;
  if char_length(v_body) not between 1 and 4000 then
    raise exception 'The text must be 1 to 4,000 characters' using errcode = '22023';
  end if;

  v_new := jsonb_build_object('title', v_title, 'client_label', v_label, 'summary', v_summary, 'body', v_body, 'cleared', v_cleared);

  if p_id is null then
    insert into public.case_studies (title, client_label, summary, body, cleared, created_by, updated_by)
    values (v_title, v_label, v_summary, v_body, v_cleared, auth.uid(), auth.uid())
    returning id into v_id;
    insert into public.content_revisions (content_type, content_key, value, changed_fields, changed_by)
    values ('case_study', v_id::text, v_new || jsonb_build_object('archived', false),
            array['title', 'client_label', 'summary', 'body', 'cleared'], auth.uid());
    perform public.log_event('content.case_study_created',
      'Case study added: ' || left(v_title, 150) || case when v_cleared then ' (cleared for client use)' else ' (not cleared yet)' end,
      jsonb_build_object('case_study_id', v_id));
    return v_id;
  end if;

  select * into v_old from public.case_studies where id = p_id for update;
  if not found then
    raise exception 'Case study not found' using errcode = '22023';
  end if;
  if v_old.revision is distinct from p_expected_revision then
    raise exception 'stale' using errcode = 'PX409';
  end if;

  select coalesce(array_agg(k order by k), '{}') into v_changed
    from jsonb_each(v_new) e(k, v)
   where v is distinct from (jsonb_build_object(
           'title', v_old.title, 'client_label', v_old.client_label, 'summary', v_old.summary,
           'body', v_old.body, 'cleared', v_old.cleared) -> k);
  if cardinality(v_changed) = 0 then
    return p_id;
  end if;

  update public.case_studies
     set title = v_title, client_label = v_label, summary = v_summary, body = v_body, cleared = v_cleared,
         revision = revision + 1, updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into public.content_revisions (content_type, content_key, value, changed_fields, changed_by)
  values ('case_study', p_id::text, v_new || jsonb_build_object('archived', v_old.archived_at is not null), v_changed, auth.uid());
  perform public.log_event('content.case_study_changed',
    'Case study changed: ' || left(v_title, 150) || ' (' || array_to_string(v_changed, ', ') || ')',
    jsonb_build_object('case_study_id', p_id, 'fields', to_jsonb(v_changed)));
  return p_id;
end;
$$;

-- Retires (or restores) a case study. Retired ones can't be chosen; proposals
-- that chose one are blocked at submission until it is removed.
create or replace function public.admin_set_case_study_archived(p_id uuid, p_archived boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.case_studies;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change case studies' using errcode = 'insufficient_privilege';
  end if;
  select * into v_old from public.case_studies where id = p_id for update;
  if not found then
    raise exception 'Case study not found' using errcode = '22023';
  end if;
  if (v_old.archived_at is not null) = coalesce(p_archived, false) then
    return;
  end if;
  update public.case_studies
     set archived_at = case when p_archived then now() end,
         revision = revision + 1, updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into public.content_revisions (content_type, content_key, value, changed_fields, changed_by)
  values ('case_study', p_id::text,
          jsonb_build_object('title', v_old.title, 'client_label', v_old.client_label, 'summary', v_old.summary,
                             'body', v_old.body, 'cleared', v_old.cleared, 'archived', p_archived),
          array['archived'], auth.uid());
  perform public.log_event(case when p_archived then 'content.case_study_retired' else 'content.case_study_restored' end,
    case when p_archived then 'Case study retired: ' else 'Case study restored: ' end || left(v_old.title, 150),
    jsonb_build_object('case_study_id', p_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Choosing case studies for a proposal
-- ---------------------------------------------------------------------------

alter table public.proposal_intakes
  add column case_study_ids uuid[] not null default '{}'
  check (cardinality(case_study_ids) <= 3);

create or replace function public.set_proposal_case_studies(p_proposal_id uuid, p_expected_revision integer, p_ids uuid[])
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_current integer;
  v_old uuid[];
  v_ids uuid[];
  v_titles text;
  v_ok integer;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal (not yours, not editable in its current status, or your access changed)'
      using errcode = 'insufficient_privilege';
  end if;

  select revision, case_study_ids into v_current, v_old
    from public.proposal_intakes where proposal_id = p_proposal_id for update;
  if v_current is distinct from p_expected_revision then
    raise exception 'stale:%', v_current using errcode = 'PX409';
  end if;

  -- Keep the order given, drop repeats.
  select coalesce(array_agg(x order by first_pos), '{}') into v_ids
    from (select x, min(pos) as first_pos from unnest(coalesce(p_ids, '{}')) with ordinality u(x, pos)
           where x is not null group by x) d;
  if cardinality(v_ids) > 3 then
    raise exception 'Choose at most 3 case studies' using errcode = '22023';
  end if;
  -- Removing one is always allowed; adding needs it to be cleared and active.
  select count(*) into v_ok from public.case_studies c
   where c.id = any (v_ids)
     and (c.id = any (v_old) or (c.cleared and c.archived_at is null));
  if v_ok <> cardinality(v_ids) then
    raise exception 'A chosen case study is not cleared for client use, or was retired' using errcode = '22023';
  end if;

  if v_ids = v_old then
    return v_current;
  end if;

  update public.proposal_intakes
     set case_study_ids = v_ids, revision = v_current + 1, updated_by = auth.uid(), updated_at = now()
   where proposal_id = p_proposal_id;
  update public.proposals set updated_at = now() where id = p_proposal_id;

  select string_agg(left(c.title, 80), ', ' order by array_position(v_ids, c.id)) into v_titles
    from public.case_studies c where c.id = any (v_ids);
  perform public.log_event('intake.case_studies_set',
    case when cardinality(v_ids) = 0 then 'Case studies removed from the proposal'
         else 'Case studies chosen: ' || left(v_titles, 400) end,
    jsonb_build_object('case_study_ids', to_jsonb(v_ids)), p_proposal_id);
  return v_current + 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Logged CSV exports
-- ---------------------------------------------------------------------------

create or replace function public.log_export(p_kind text, p_rows integer, p_filters jsonb default '{}'::jsonb)
returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role('manager') then
    raise exception 'Only a manager or admin can export' using errcode = 'insufficient_privilege';
  end if;
  if p_kind not in ('register', 'events') then
    raise exception 'Unknown export' using errcode = '22023';
  end if;
  return public.log_event('export.' || p_kind,
    case p_kind when 'register' then 'Register exported as CSV (' else 'Event log exported as CSV (' end
      || greatest(coalesce(p_rows, 0), 0) || ' rows)',
    jsonb_build_object('rows', greatest(coalesce(p_rows, 0), 0), 'filters', coalesce(p_filters, '{}'::jsonb)));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Fill runs: order by the real clock time, so two runs saved in one
--    transaction (only happens in tests) still have a clear "latest".
-- ---------------------------------------------------------------------------

alter table public.intake_fill_runs alter column created_at set default clock_timestamp();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.content_revisions_immutable() from public, anon, authenticated;
revoke all on function public.admin_save_case_study(uuid, integer, jsonb) from public, anon;
grant execute on function public.admin_save_case_study(uuid, integer, jsonb) to authenticated;
revoke all on function public.admin_set_case_study_archived(uuid, boolean) from public, anon;
grant execute on function public.admin_set_case_study_archived(uuid, boolean) to authenticated;
revoke all on function public.set_proposal_case_studies(uuid, integer, uuid[]) from public, anon;
grant execute on function public.set_proposal_case_studies(uuid, integer, uuid[]) to authenticated;
revoke all on function public.log_export(text, integer, jsonb) from public, anon;
grant execute on function public.log_export(text, integer, jsonb) to authenticated;
