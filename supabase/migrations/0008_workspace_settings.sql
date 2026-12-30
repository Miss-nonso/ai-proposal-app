-- 0008_workspace_settings.sql — Checkpoint 1.4: settings, section editing,
-- single-section regeneration and "may be out of date" tracking.
--
-- * Admin-only settings (company profile, terms, rate card, AI limits,
--   timezone, reference prefix), each change validated and logged.
-- * Draft sections can be edited by hand, regenerated one at a time, or
--   confirmed as still correct. Every replaced version is kept in
--   draft_section_history. A regenerated section never overwrites text the
--   salesperson edited by hand: it is stored as a candidate to choose from.
-- * The PDF is rendered from a settings snapshot; frozen versions (1.5) keep it.

-- ---------------------------------------------------------------------------
-- Settings defaults (proposed defaults from DECISIONS.md; no owner content)
-- ---------------------------------------------------------------------------

insert into public.app_settings (key, value) values
  ('business_profile', jsonb_build_object(
     'company_name', '',
     'legal_name', '',
     'address', '',
     'website', '',
     'phone', '',
     'reply_to_mode', 'salesperson',
     'reply_to_email', '',
     'signatory_mode', 'owner',
     'signatory_name', '',
     'signatory_title', '',
     'brand_colour', '#1F3A5F',
     'logo_path', null,
     'reference_prefix', 'PRO')),
  ('proposal_terms', jsonb_build_object(
     'standard_terms', '',
     'exclusions', '',
     'client_responsibilities',
       'Timely access to the systems and information we need. Feedback within 5 business days of each review. One named point of contact.',
     'contract_note', 'This proposal is not a contract. A formal agreement will follow acceptance of this proposal.',
     'revision_rounds', 2,
     'default_validity_days', 30,
     'tax_wording', jsonb_build_object(
       'exclusive', 'Prices exclude applicable taxes.',
       'inclusive', 'Prices include applicable taxes.',
       'not_applicable', 'No taxes apply to these prices.'),
     'payment_terms', jsonb_build_object(
       'deposit_balance_on_delivery', jsonb_build_object('enabled', true, 'label', 'Deposit on acceptance, balance on delivery. Invoices are due within 14 days.'),
       'full_upfront', jsonb_build_object('enabled', true, 'label', '100% on acceptance. Invoices are due within 14 days.'),
       'monthly_in_advance', jsonb_build_object('enabled', true, 'label', 'Monthly fees are invoiced in advance and due within 14 days.'),
       'milestones', jsonb_build_object('enabled', true, 'label', 'Invoiced on agreed milestones, due within 14 days.'),
       'net_14', jsonb_build_object('enabled', true, 'label', 'Invoiced on completion, due within 14 days.')))),
  ('rate_card', jsonb_build_object('items', '[]'::jsonb, 'max_discount_bps', 1500))
on conflict (key) do nothing;

update public.app_settings
   set value = value || '{"sections_per_proposal_per_day": 20}'::jsonb
 where key = 'ai_settings' and not (value ? 'sections_per_proposal_per_day');

-- Reads one setting (any signed-in user may read settings; see app_settings_select).
create or replace function public.setting(p_key text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select value from public.app_settings where key = p_key
$$;

create or replace function public.business_timezone()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select value #>> '{}' from public.app_settings where key = 'business_timezone'), 'Africa/Lagos')
$$;

-- ---------------------------------------------------------------------------
-- Settings validation and update (admin only, logged in the same transaction)
-- ---------------------------------------------------------------------------

create or replace function public.check_text(p_obj jsonb, p_field text, p_max integer, p_required boolean default false)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p_obj -> p_field is null or jsonb_typeof(p_obj -> p_field) <> 'string' then
    raise exception '% must be text', p_field using errcode = '22023';
  end if;
  if char_length(p_obj ->> p_field) > p_max then
    raise exception '% is too long (at most % characters)', p_field, p_max using errcode = '22023';
  end if;
  if p_required and btrim(p_obj ->> p_field) = '' then
    raise exception '% is required', p_field using errcode = '22023';
  end if;
end;
$$;

create or replace function public.check_int(p_obj jsonb, p_field text, p_min bigint, p_max bigint)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_obj -> p_field) is distinct from 'number'
     or (p_obj ->> p_field) !~ '^-?[0-9]+$'
     or (p_obj ->> p_field)::numeric not between p_min and p_max then
    raise exception '% must be a whole number from % to %', p_field, p_min, p_max using errcode = '22023';
  end if;
end;
$$;

create or replace function public.validate_setting(p_key text, v jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare
  f text;
  r jsonb;
  k text;
begin
  case p_key
  when 'business_profile' then
    foreach f in array array['company_name', 'legal_name', 'signatory_name', 'signatory_title', 'phone'] loop
      perform public.check_text(v, f, 200);
    end loop;
    perform public.check_text(v, 'address', 500);
    perform public.check_text(v, 'website', 200);
    perform public.check_text(v, 'reply_to_email', 320);
    if v ->> 'reply_to_mode' not in ('salesperson', 'fixed') then
      raise exception 'reply_to_mode must be salesperson or fixed' using errcode = '22023';
    end if;
    if v ->> 'reply_to_mode' = 'fixed' and (v ->> 'reply_to_email') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception 'A valid reply-to email is needed' using errcode = '22023';
    end if;
    if v ->> 'signatory_mode' not in ('owner', 'named') then
      raise exception 'signatory_mode must be owner or named' using errcode = '22023';
    end if;
    if v ->> 'signatory_mode' = 'named' and btrim(v ->> 'signatory_name') = '' then
      raise exception 'A signatory name is needed' using errcode = '22023';
    end if;
    if coalesce(v ->> 'brand_colour', '') !~ '^#[0-9A-Fa-f]{6}$' then
      raise exception 'brand_colour must look like #1F3A5F' using errcode = '22023';
    end if;
    if jsonb_typeof(v -> 'logo_path') not in ('null', 'string')
       or (jsonb_typeof(v -> 'logo_path') = 'string' and (v ->> 'logo_path') !~ '^logo/[0-9a-f-]{36}\.(png|jpg)$') then
      raise exception 'Invalid logo path' using errcode = '22023';
    end if;
    if coalesce(v ->> 'reference_prefix', '') !~ '^[A-Z]{2,6}$' then
      raise exception 'The reference prefix must be 2 to 6 capital letters' using errcode = '22023';
    end if;

  when 'proposal_terms' then
    perform public.check_text(v, 'standard_terms', 20000);
    perform public.check_text(v, 'exclusions', 5000);
    perform public.check_text(v, 'client_responsibilities', 5000);
    perform public.check_text(v, 'contract_note', 1000);
    perform public.check_int(v, 'revision_rounds', 0, 10);
    perform public.check_int(v, 'default_validity_days', 1, 180);
    if jsonb_typeof(v -> 'tax_wording') <> 'object' then
      raise exception 'tax_wording must be an object' using errcode = '22023';
    end if;
    foreach f in array array['exclusive', 'inclusive', 'not_applicable'] loop
      perform public.check_text(v -> 'tax_wording', f, 500, true);
    end loop;
    if jsonb_typeof(v -> 'payment_terms') <> 'object' then
      raise exception 'payment_terms must be an object' using errcode = '22023';
    end if;
    for k, r in select * from jsonb_each(v -> 'payment_terms') loop
      if k not in ('deposit_balance_on_delivery', 'full_upfront', 'monthly_in_advance', 'milestones', 'net_14') then
        raise exception 'Unknown payment term %', k using errcode = '22023';
      end if;
      if jsonb_typeof(r -> 'enabled') <> 'boolean' then
        raise exception 'Payment term % needs enabled true/false', k using errcode = '22023';
      end if;
      perform public.check_text(r, 'label', 300, true);
    end loop;
    if not exists (select 1 from jsonb_each(v -> 'payment_terms') e where (e.value ->> 'enabled')::boolean) then
      raise exception 'At least one payment term must be enabled' using errcode = '22023';
    end if;

  when 'rate_card' then
    if jsonb_typeof(v -> 'items') <> 'array' or jsonb_array_length(v -> 'items') > 200 then
      raise exception 'The rate card holds at most 200 lines' using errcode = '22023';
    end if;
    for r in select * from jsonb_array_elements(v -> 'items') loop
      perform public.check_text(r, 'service', 200, true);
      perform public.check_text(r, 'unit', 40);
      perform public.check_int(r, 'min_unit_price_cents', 0, 100000000000);
    end loop;
    perform public.check_int(v, 'max_discount_bps', 0, 10000);

  when 'self_approval' then
    if jsonb_typeof(v -> 'enabled') <> 'boolean' then
      raise exception 'enabled must be true or false' using errcode = '22023';
    end if;

  when 'business_timezone' then
    if jsonb_typeof(v) <> 'string' or not exists (select 1 from pg_catalog.pg_timezone_names where name = v #>> '{}') then
      raise exception 'Unknown timezone' using errcode = '22023';
    end if;

  when 'ai_settings' then
    perform public.check_int(v, 'daily_spend_cap_micro_usd', 0, 50000000);
    perform public.check_int(v, 'drafts_per_proposal_per_day', 0, 50);
    perform public.check_int(v, 'analyses_per_proposal_per_day', 0, 50);
    perform public.check_int(v, 'sections_per_proposal_per_day', 0, 200);
    foreach f in array array['analysis_model', 'draft_model'] loop
      if v ->> f not in ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5') then
        raise exception '% is not an allowed model', f using errcode = '22023';
      end if;
    end loop;
    foreach f in array array['analysis_effort', 'draft_effort'] loop
      if v ->> f not in ('low', 'medium', 'high') then
        raise exception '% must be low, medium or high', f using errcode = '22023';
      end if;
    end loop;

  else
    raise exception 'This setting can’t be changed here' using errcode = '22023';
  end case;
end;
$$;

-- Saves a setting. Objects are merged into the current value, so a form that
-- sends only its own fields can't wipe the others.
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
  perform public.log_event('settings.changed',
    'Settings changed: ' || replace(p_key, '_', ' ') || ' (' || array_to_string(v_changed, ', ') || ')',
    jsonb_build_object('key', p_key, 'fields', to_jsonb(v_changed)));
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reference prefix setting; reference year and validity default from settings
-- ---------------------------------------------------------------------------

alter table public.proposals drop constraint proposals_reference_check;
alter table public.proposals add constraint proposals_reference_check
  check (reference ~ '^[A-Z]{2,6}-[0-9]{4}-[0-9]{4,}$');

create or replace function public.create_proposal(p_is_test boolean default false)
returns table (id uuid, reference text)
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := public.current_active_profile_id();
  v_year integer := extract(year from (now() at time zone public.business_timezone()))::integer;
  v_prefix text := coalesce(public.setting('business_profile') ->> 'reference_prefix', 'PRO');
  v_validity integer := coalesce((public.setting('proposal_terms') ->> 'default_validity_days')::integer, 30);
  v_seq integer;
  v_id uuid;
  v_ref text;
begin
  if v_user is null or not public.has_role('salesperson') then
    raise exception 'Only an active salesperson can create proposals'
      using errcode = 'insufficient_privilege';
  end if;
  if v_prefix !~ '^[A-Z]{2,6}$' then v_prefix := 'PRO'; end if;

  insert into public.proposal_reference_counters as c (year, last_value)
  values (v_year, 1)
  on conflict (year) do update set last_value = c.last_value + 1
  returning c.last_value into v_seq;

  v_ref := v_prefix || '-' || v_year || '-' || lpad(v_seq::text, 4, '0');

  insert into public.proposals (reference, owner_id, created_by, is_test)
  values (v_ref, v_user, v_user, coalesce(p_is_test, false))
  returning proposals.id into v_id;

  insert into public.proposal_intakes (proposal_id, updated_by, validity_days)
  values (v_id, v_user, least(greatest(v_validity, 1), 180));

  perform public.log_event('proposal.created', 'Proposal ' || v_ref || ' created',
    jsonb_build_object('is_test', coalesce(p_is_test, false)), v_id);

  return query select v_id, v_ref;
end;
$$;

-- ---------------------------------------------------------------------------
-- Logo storage (private; read and written by the server only)
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('branding', 'branding', false, 524288, array['image/png', 'image/jpeg'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Draft sections: edits, regeneration, history
-- ---------------------------------------------------------------------------

alter table public.ai_runs drop constraint ai_runs_purpose_check;
alter table public.ai_runs add constraint ai_runs_purpose_check check (purpose in ('analysis', 'draft', 'section'));

alter table public.draft_sections
  add column revision   integer not null default 1 check (revision >= 1),
  add column basis      jsonb not null default '{}'::jsonb check (jsonb_typeof(basis) = 'object'),
  add column candidate  jsonb check (candidate is null or jsonb_typeof(candidate) = 'object'),
  add column updated_by uuid references public.profiles (id),
  add column updated_at timestamptz not null default now();

-- Every version a section had before it was replaced. Append-only.
create table public.draft_section_history (
  id          bigint generated always as identity primary key,
  draft_id    uuid not null references public.drafts (id) on delete cascade,
  key         text not null,
  revision    integer not null,
  title       text not null,
  blocks      jsonb not null,
  sources     jsonb not null,
  flags       jsonb not null,
  origin      text not null,
  basis       jsonb not null,
  reason      text not null check (reason in ('edited', 'regenerated', 'candidate_used')),
  replaced_by uuid references public.profiles (id),
  replaced_at timestamptz not null default now()
);
create index draft_section_history_idx on public.draft_section_history (draft_id, key, revision desc);

-- Which run produced which regenerated section (a run is used once).
create table public.section_runs (
  run_id     uuid primary key references public.ai_runs (id),
  draft_id   uuid not null references public.drafts (id) on delete cascade,
  key        text not null,
  outcome    text not null check (outcome in ('replaced', 'candidate', 'added')),
  created_at timestamptz not null default now()
);

alter table public.draft_section_history enable row level security;
alter table public.section_runs enable row level security;
create policy draft_section_history_select on public.draft_section_history
  for select to authenticated using (exists (
    select 1 from public.drafts d where d.id = draft_id and public.can_view_proposal(d.proposal_id)));
create policy section_runs_select on public.section_runs
  for select to authenticated using (exists (
    select 1 from public.drafts d where d.id = draft_id and public.can_view_proposal(d.proposal_id)));

create or replace function public.prevent_history_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Section history is append-only' using errcode = 'insufficient_privilege';
end;
$$;
create trigger draft_section_history_append_only
  before update or delete on public.draft_section_history
  for each row when (pg_trigger_depth() < 1) execute function public.prevent_history_mutation();

create or replace function public.latest_draft_id(p_proposal_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.drafts where proposal_id = p_proposal_id order by number desc limit 1
$$;

create or replace function public.section_position(p_key text)
returns integer language sql immutable set search_path = '' as $$
  select array_position(array['introduction', 'understanding', 'approach', 'scope', 'deliverables',
                              'implementation', 'assumptions', 'next_steps'], p_key) - 1
$$;

create or replace function public.validate_section_content(p_blocks jsonb, p_flags jsonb, p_basis jsonb, p_sources jsonb default '[]'::jsonb)
returns void language plpgsql immutable set search_path = '' as $$
declare
  b jsonb;
  i jsonb;
begin
  if jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) not between 1 and 8 then
    raise exception 'A section needs 1 to 8 paragraphs or lists' using errcode = '22023';
  end if;
  for b in select * from jsonb_array_elements(p_blocks) loop
    if b ->> 'type' = 'paragraph' then
      if jsonb_typeof(b -> 'text') <> 'string' or char_length(b ->> 'text') not between 1 and 2500 then
        raise exception 'Each paragraph must have 1 to 2,500 characters' using errcode = '22023';
      end if;
    elsif b ->> 'type' = 'bullets' then
      if jsonb_typeof(b -> 'items') <> 'array' or jsonb_array_length(b -> 'items') not between 1 and 15 then
        raise exception 'Each list needs 1 to 15 items' using errcode = '22023';
      end if;
      for i in select * from jsonb_array_elements(b -> 'items') loop
        if jsonb_typeof(i) <> 'string' or char_length(i #>> '{}') not between 1 and 2500 then
          raise exception 'Each list item must have 1 to 2,500 characters' using errcode = '22023';
        end if;
      end loop;
    else
      raise exception 'Only paragraphs and lists are allowed' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_flags) <> 'array' or jsonb_array_length(p_flags) > 60 then
    raise exception 'Malformed flags' using errcode = '22023';
  end if;
  if jsonb_typeof(p_sources) <> 'array' or jsonb_array_length(p_sources) > 30 then
    raise exception 'Malformed sources' using errcode = '22023';
  end if;
  if jsonb_typeof(p_basis) <> 'object'
     or exists (select 1 from jsonb_each(p_basis) e
                where e.key !~ '^[a-z_]{1,30}$' or jsonb_typeof(e.value) <> 'string' or char_length(e.value #>> '{}') > 64) then
    raise exception 'Malformed basis' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.refresh_draft_counts(p_draft_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.drafts d set
    blocked_flags = coalesce((select count(*) from public.draft_sections s, jsonb_array_elements(s.flags) fl
                               where s.draft_id = d.id and fl ->> 'severity' = 'blocked'), 0),
    review_flags  = coalesce((select count(*) from public.draft_sections s, jsonb_array_elements(s.flags) fl
                               where s.draft_id = d.id and fl ->> 'severity' = 'review'), 0)
  where d.id = p_draft_id
$$;

-- Locks the draft's proposal and checks the caller may change this draft.
create or replace function public.lock_draft_for_edit(p_draft_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_proposal uuid;
begin
  select proposal_id into v_proposal from public.drafts where id = p_draft_id;
  if v_proposal is null or not public.can_edit_proposal(v_proposal) then
    raise exception 'You cannot edit this proposal' using errcode = 'insufficient_privilege';
  end if;
  perform 1 from public.proposals where id = v_proposal for update;
  if public.latest_draft_id(v_proposal) <> p_draft_id then
    raise exception 'A newer draft exists. Reload the page.' using errcode = 'PX409';
  end if;
  return v_proposal;
end;
$$;

create or replace function public.archive_section(p_s public.draft_sections, p_reason text)
returns void language sql security definer set search_path = '' as $$
  insert into public.draft_section_history
    (draft_id, key, revision, title, blocks, sources, flags, origin, basis, reason, replaced_by)
  values (p_s.draft_id, p_s.key, p_s.revision, p_s.title, p_s.blocks, p_s.sources, p_s.flags, p_s.origin,
          p_s.basis, p_reason, auth.uid())
$$;

-- Saves a section written or changed by hand. Raises PX409 if someone else
-- changed it since the caller loaded it.
create or replace function public.edit_draft_section(
  p_draft_id uuid,
  p_key text,
  p_expected_revision integer,
  p_title text,
  p_blocks jsonb,
  p_flags jsonb,
  p_basis jsonb
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_proposal uuid := public.lock_draft_for_edit(p_draft_id);
  v_s public.draft_sections;
  v_rev integer;
begin
  if public.section_position(p_key) is null then
    raise exception 'Unknown section' using errcode = '22023';
  end if;
  if char_length(coalesce(p_title, '')) not between 1 and 120 then
    raise exception 'Section title must be 1 to 120 characters' using errcode = '22023';
  end if;
  perform public.validate_section_content(p_blocks, p_flags, p_basis);

  select * into v_s from public.draft_sections where draft_id = p_draft_id and key = p_key for update;
  if not found then
    if p_expected_revision <> 0 then
      raise exception 'stale:0' using errcode = 'PX409';
    end if;
    insert into public.draft_sections (draft_id, key, position, title, blocks, sources, flags, origin, basis, updated_by)
    values (p_draft_id, p_key, public.section_position(p_key), p_title, p_blocks, '[]'::jsonb, p_flags, 'edited', p_basis, auth.uid());
    v_rev := 1;
  else
    if v_s.revision <> p_expected_revision then
      raise exception 'stale:%', v_s.revision using errcode = 'PX409';
    end if;
    perform public.archive_section(v_s, 'edited');
    update public.draft_sections set
      title = p_title, blocks = p_blocks, flags = p_flags, basis = p_basis, origin = 'edited',
      revision = revision + 1, updated_by = auth.uid(), updated_at = now()
    where draft_id = p_draft_id and key = p_key
    returning revision into v_rev;
  end if;

  perform public.refresh_draft_counts(p_draft_id);
  update public.proposals set updated_at = now() where id = v_proposal;
  perform public.log_event('draft.section_edited',
    'Section edited by hand: ' || p_title,
    jsonb_build_object('draft_id', p_draft_id, 'key', p_key, 'revision', v_rev,
                       'flags', jsonb_array_length(p_flags)),
    v_proposal);
  return v_rev;
end;
$$;

-- Saves one regenerated section. Text edited by hand (or changed since the
-- request started) is never overwritten: the new text becomes a candidate.
create or replace function public.save_section_regeneration(
  p_draft_id uuid,
  p_key text,
  p_run_id uuid,
  p_expected_revision integer,
  p_blocks jsonb,
  p_sources jsonb,
  p_flags jsonb,
  p_basis jsonb,
  p_instruction text default ''
)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_proposal uuid := public.lock_draft_for_edit(p_draft_id);
  v_run public.ai_runs;
  v_s public.draft_sections;
  v_outcome text;
  v_title text;
begin
  if public.section_position(p_key) is null then
    raise exception 'Unknown section' using errcode = '22023';
  end if;
  v_run := public.ai_claim_run(p_run_id, v_proposal, 'section');
  perform public.validate_section_content(p_blocks, p_flags, p_basis, p_sources);

  select * into v_s from public.draft_sections where draft_id = p_draft_id and key = p_key for update;
  if not found then
    v_outcome := 'added';
    v_title := initcap(replace(p_key, '_', ' '));
    insert into public.draft_sections (draft_id, key, position, title, blocks, sources, flags, origin, basis, updated_by)
    values (p_draft_id, p_key, public.section_position(p_key), v_title, p_blocks, p_sources, p_flags, 'ai', p_basis, auth.uid());
  elsif v_s.origin = 'ai' and v_s.revision = p_expected_revision then
    v_outcome := 'replaced';
    v_title := v_s.title;
    perform public.archive_section(v_s, 'regenerated');
    update public.draft_sections set
      blocks = p_blocks, sources = p_sources, flags = p_flags, basis = p_basis, candidate = null,
      revision = revision + 1, updated_by = auth.uid(), updated_at = now()
    where draft_id = p_draft_id and key = p_key;
  else
    v_outcome := 'candidate';
    v_title := v_s.title;
    update public.draft_sections set
      candidate = jsonb_build_object('blocks', p_blocks, 'sources', p_sources, 'flags', p_flags, 'basis', p_basis,
                                     'run_id', p_run_id, 'instruction', left(coalesce(p_instruction, ''), 300),
                                     'created_at', now()),
      revision = revision + 1, updated_by = auth.uid(), updated_at = now()
    where draft_id = p_draft_id and key = p_key;
  end if;

  insert into public.section_runs (run_id, draft_id, key, outcome) values (p_run_id, p_draft_id, p_key, v_outcome);
  perform public.refresh_draft_counts(p_draft_id);
  update public.proposals set updated_at = now() where id = v_proposal;
  perform public.log_event('draft.section_regenerated',
    'Section regenerated: ' || v_title || case v_outcome
      when 'candidate' then ' (kept your edited text; new version waiting for your choice)'
      when 'added' then ' (added)' else '' end,
    jsonb_build_object('draft_id', p_draft_id, 'key', p_key, 'run_id', p_run_id, 'outcome', v_outcome,
                       'model', coalesce(v_run.served_model, v_run.model),
                       'instruction', left(coalesce(p_instruction, ''), 300),
                       'flags', jsonb_array_length(p_flags)),
    v_proposal);
  return v_outcome;
end;
$$;

-- The salesperson chooses between their text and a waiting AI version.
create or replace function public.resolve_section_candidate(
  p_draft_id uuid,
  p_key text,
  p_expected_revision integer,
  p_choice text
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_proposal uuid := public.lock_draft_for_edit(p_draft_id);
  v_s public.draft_sections;
  v_rev integer;
begin
  if p_choice not in ('new', 'keep') then
    raise exception 'Choose new or keep' using errcode = '22023';
  end if;
  select * into v_s from public.draft_sections where draft_id = p_draft_id and key = p_key for update;
  if not found or v_s.candidate is null then
    raise exception 'There is no new version waiting for this section' using errcode = 'PX409';
  end if;
  if v_s.revision <> p_expected_revision then
    raise exception 'stale:%', v_s.revision using errcode = 'PX409';
  end if;

  if p_choice = 'new' then
    perform public.archive_section(v_s, 'candidate_used');
    update public.draft_sections set
      blocks = v_s.candidate -> 'blocks', sources = v_s.candidate -> 'sources', flags = v_s.candidate -> 'flags',
      basis = v_s.candidate -> 'basis', origin = 'ai', candidate = null,
      revision = revision + 1, updated_by = auth.uid(), updated_at = now()
    where draft_id = p_draft_id and key = p_key returning revision into v_rev;
  else
    update public.draft_sections set candidate = null, revision = revision + 1, updated_by = auth.uid(), updated_at = now()
    where draft_id = p_draft_id and key = p_key returning revision into v_rev;
  end if;

  perform public.refresh_draft_counts(p_draft_id);
  perform public.log_event('draft.section_choice',
    v_s.title || ': ' || case p_choice when 'new' then 'used the new AI version' else 'kept the edited text' end,
    jsonb_build_object('draft_id', p_draft_id, 'key', p_key, 'choice', p_choice, 'revision', v_rev),
    v_proposal);
  return v_rev;
end;
$$;

-- The salesperson confirms a section is still right after the intake changed.
create or replace function public.confirm_section_current(
  p_draft_id uuid,
  p_key text,
  p_expected_revision integer,
  p_basis jsonb
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_proposal uuid := public.lock_draft_for_edit(p_draft_id);
  v_s public.draft_sections;
  v_rev integer;
begin
  select * into v_s from public.draft_sections where draft_id = p_draft_id and key = p_key for update;
  if not found then
    raise exception 'Unknown section' using errcode = '22023';
  end if;
  if v_s.revision <> p_expected_revision then
    raise exception 'stale:%', v_s.revision using errcode = 'PX409';
  end if;
  perform public.validate_section_content(v_s.blocks, v_s.flags, p_basis);
  update public.draft_sections set basis = p_basis, revision = revision + 1, updated_by = auth.uid(), updated_at = now()
  where draft_id = p_draft_id and key = p_key returning revision into v_rev;
  perform public.log_event('draft.section_confirmed',
    v_s.title || ': confirmed still correct after intake changes',
    jsonb_build_object('draft_id', p_draft_id, 'key', p_key, 'revision', v_rev),
    v_proposal);
  return v_rev;
end;
$$;

-- ---------------------------------------------------------------------------
-- Existing functions updated for section runs and basis
-- ---------------------------------------------------------------------------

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
     or exists (select 1 from public.section_runs where run_id = p_run_id) then
    raise exception 'This AI result was already saved' using errcode = 'insufficient_privilege';
  end if;
  return v_run;
end;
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
  v_spent bigint;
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

  perform pg_advisory_xact_lock(hashtext('public.ai_runs.budget'));

  v_spent := public.ai_spent_today_micro_usd();
  if v_spent + greatest(p_reserve_micro_usd, 1) > v_cap then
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

  insert into public.ai_runs (proposal_id, actor_id, purpose, model, intake_revision, reserved_micro_usd)
  values (p_proposal_id, auth.uid(), p_purpose, p_model, v_revision, least(greatest(p_reserve_micro_usd, 1), 2000000))
  returning id into v_id;
  return v_id;
end;
$$;

-- save_draft: unchanged except that each section may carry its basis.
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
    insert into public.draft_sections (draft_id, key, position, title, blocks, sources, flags, origin, basis, updated_by)
    values (v_id, v_s ->> 'key', v_pos, v_s ->> 'title', v_s -> 'blocks',
            coalesce(v_s -> 'sources', '[]'::jsonb), coalesce(v_s -> 'flags', '[]'::jsonb), 'ai',
            case when jsonb_typeof(v_s -> 'basis') = 'object' then v_s -> 'basis' else '{}'::jsonb end, auth.uid());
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
    'sections_used', (select count(*) from public.ai_runs where proposal_id = p_proposal_id and purpose = 'section'
                        and status <> 'failed' and created_at >= public.business_day_start()),
    'sections_limit', coalesce((public.ai_setting('sections_per_proposal_per_day'))::integer, 20),
    'unresolved_blocking', public.unresolved_blocking_count(p_proposal_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on public.draft_section_history, public.section_runs from anon;
revoke insert, update, delete, truncate on public.draft_section_history, public.section_runs from authenticated;
grant select on public.draft_section_history, public.section_runs to authenticated;
grant select, insert on public.draft_section_history, public.section_runs to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'admin_update_setting(text, jsonb)',
    'edit_draft_section(uuid, text, integer, text, jsonb, jsonb, jsonb)',
    'save_section_regeneration(uuid, text, uuid, integer, jsonb, jsonb, jsonb, jsonb, text)',
    'resolve_section_candidate(uuid, text, integer, text)',
    'confirm_section_current(uuid, text, integer, jsonb)',
    'latest_draft_id(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array[
    'setting(text)',
    'business_timezone()',
    'check_text(jsonb, text, integer, boolean)',
    'check_int(jsonb, text, bigint, bigint)',
    'validate_setting(text, jsonb)',
    'section_position(text)',
    'validate_section_content(jsonb, jsonb, jsonb, jsonb)',
    'refresh_draft_counts(uuid)',
    'lock_draft_for_edit(uuid)',
    'archive_section(public.draft_sections, text)',
    'prevent_history_mutation()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
