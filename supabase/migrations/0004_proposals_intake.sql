-- 0004_proposals_intake.sql
-- Stage 1 / Checkpoint 1.2: proposals, the editable intake (working draft with a
-- revision number for stale-save protection), priced line items, and attachments.
--
-- Money: whole cents (bigint) + currency. Quantities: hundredths (100 = 1.00).
-- All writes go through SECURITY DEFINER functions that check the caller.

-- ---------------------------------------------------------------------------
-- Proposals
-- ---------------------------------------------------------------------------

create table public.proposal_reference_counters (
  year        integer primary key,
  last_value  integer not null default 0
);
alter table public.proposal_reference_counters enable row level security;

create table public.proposals (
  id            uuid primary key default gen_random_uuid(),
  reference     text not null unique check (reference ~ '^PRO-[0-9]{4}-[0-9]{4,}$'),
  owner_id      uuid not null references public.profiles (id),
  created_by    uuid not null references public.profiles (id),
  status        text not null default 'draft' check (status in (
                  'needs_information', 'draft', 'awaiting_approval', 'changes_requested',
                  'approved', 'sending', 'accepted_by_provider', 'delivered',
                  'bounced', 'delivery_not_confirmed', 'expired', 'superseded', 'archived')),
  is_test       boolean not null default false,
  company_name  text not null default '',
  company_key   text not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index proposals_owner_idx on public.proposals (owner_id, updated_at desc);
create index proposals_company_key_idx on public.proposals (company_key) where company_key <> '';
create index proposals_status_idx on public.proposals (status);

alter table public.events
  add constraint events_proposal_fk foreign key (proposal_id) references public.proposals (id);

-- Statuses in which the intake may still be edited by its owner.
create or replace function public.is_editable_status(p_status text)
returns boolean language sql immutable as $$
  select p_status in ('needs_information', 'draft', 'changes_requested')
$$;

-- Statuses counted as "open" for duplicate warnings (not yet sent or closed).
create or replace function public.is_open_status(p_status text)
returns boolean language sql immutable as $$
  select p_status in ('needs_information', 'draft', 'awaiting_approval', 'changes_requested', 'approved', 'sending')
$$;

-- Normalised company name for duplicate detection:
-- lower case, punctuation removed, common legal suffixes dropped.
create or replace function public.company_key(p_name text)
returns text language sql immutable as $$
  select trim(regexp_replace(
           regexp_replace(
             regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9 ]+', ' ', 'g'),
             '\m(the|ltd|limited|llc|inc|incorporated|plc|co|company|corp|corporation|gmbh|sa|nig|nigeria)\M', ' ', 'g'),
           '\s+', ' ', 'g'))
$$;

create or replace function public.can_view_proposal(p_proposal_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.proposals pr
    where pr.id = p_proposal_id
      and (
        (pr.owner_id = auth.uid() and public.is_active_user())
        or public.has_role('manager')
      )
  )
$$;

create or replace function public.can_edit_proposal(p_proposal_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.proposals pr
    where pr.id = p_proposal_id
      and pr.owner_id = auth.uid()
      and public.has_role('salesperson')
      and public.is_editable_status(pr.status)
  )
$$;

alter table public.proposals enable row level security;
create policy proposals_select on public.proposals
  for select to authenticated using (public.can_view_proposal(id));

-- Events about a proposal are visible to anyone who can view the proposal.
drop policy events_select on public.events;
create policy events_select on public.events
  for select to authenticated
  using (
    public.has_role('manager')
    or (actor_id = auth.uid() and public.is_active_user())
    or (proposal_id is not null and public.can_view_proposal(proposal_id))
  );

-- ---------------------------------------------------------------------------
-- Intake (one working draft per proposal)
-- ---------------------------------------------------------------------------

create table public.proposal_intakes (
  proposal_id            uuid primary key references public.proposals (id) on delete cascade,
  revision               integer not null default 1 check (revision >= 1),
  updated_by             uuid references public.profiles (id),
  updated_at             timestamptz not null default now(),

  company_name           text not null default '' check (char_length(company_name) <= 300),
  contact_name           text not null default '' check (char_length(contact_name) <= 200),
  greeting_name          text not null default '' check (char_length(greeting_name) <= 100),
  client_email           text not null default '' check (char_length(client_email) <= 320),
  client_email_confirmed text not null default '' check (char_length(client_email_confirmed) <= 320),
  call_date              date,

  client_needs           text not null default '' check (char_length(client_needs) <= 20000),
  project_scope          text not null default '' check (char_length(project_scope) <= 20000),
  goals                  text not null default '' check (char_length(goals) <= 10000),
  recommended_services   text not null default '' check (char_length(recommended_services) <= 10000),
  deliverables           text not null default '' check (char_length(deliverables) <= 10000),
  internal_notes         text not null default '' check (char_length(internal_notes) <= 20000),

  currency               text not null default 'USD' check (currency = 'USD'),
  pricing_type           text check (pricing_type in ('fixed', 'estimate', 'range')),
  tax_treatment          text check (tax_treatment in ('exclusive', 'inclusive', 'not_applicable')),
  deposit_mode           text check (deposit_mode in ('none', 'percent')),
  deposit_bps            integer check (deposit_bps between 1 and 10000),
  payment_terms          text check (char_length(payment_terms) <= 60),
  validity_days          integer default 30 check (validity_days between 1 and 180),

  timeline_mode          text check (timeline_mode in ('duration', 'dates', 'conditional')),
  duration_value         integer check (duration_value between 1 and 520),
  duration_unit          text check (duration_unit in ('weeks', 'months')),
  start_date             date,
  end_date               date,
  start_condition        text not null default '' check (char_length(start_condition) <= 500),
  timeline_notes         text not null default '' check (char_length(timeline_notes) <= 5000)
);

alter table public.proposal_intakes enable row level security;
create policy proposal_intakes_select on public.proposal_intakes
  for select to authenticated using (public.can_view_proposal(proposal_id));

create table public.proposal_line_items (
  id                    uuid primary key default gen_random_uuid(),
  proposal_id           uuid not null references public.proposals (id) on delete cascade,
  position              integer not null check (position between 0 and 199),
  kind                  text not null default 'item' check (kind in ('item', 'discount')),
  description           text not null default '' check (char_length(description) <= 500),
  quantity_centi        integer check (quantity_centi between 1 and 100000000),
  unit                  text not null default '' check (char_length(unit) <= 40),
  unit_price_cents      bigint check (unit_price_cents between 0 and 100000000000),
  unit_price_max_cents  bigint check (unit_price_max_cents between 0 and 100000000000),
  billing               text not null default 'one_off' check (billing in ('one_off', 'monthly', 'milestone')),
  is_optional           boolean not null default false,
  unique (proposal_id, position),
  check (unit_price_max_cents is null or unit_price_cents is null or unit_price_max_cents >= unit_price_cents)
);

create index proposal_line_items_proposal_idx on public.proposal_line_items (proposal_id, position);

alter table public.proposal_line_items enable row level security;
create policy proposal_line_items_select on public.proposal_line_items
  for select to authenticated using (public.can_view_proposal(proposal_id));

-- ---------------------------------------------------------------------------
-- Attachments (files in private storage, or pasted text)
-- ---------------------------------------------------------------------------

create table public.attachments (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id) on delete cascade,
  uploaded_by      uuid not null references public.profiles (id),
  purpose          text not null default 'supporting' check (purpose in ('supporting', 'old_proposal', 'pasted')),
  file_name        text not null check (char_length(file_name) between 1 and 255),
  mime_type        text check (char_length(mime_type) <= 100),
  size_bytes       integer check (size_bytes between 0 and 10485760),
  storage_path     text unique check (char_length(storage_path) <= 500),
  sha256           text check (sha256 ~ '^[0-9a-f]{64}$'),
  status           text not null default 'pending' check (status in ('pending', 'read', 'partial', 'visual_only', 'not_read')),
  status_reason    text check (char_length(status_reason) <= 500),
  page_count       integer check (page_count >= 0),
  extracted_text   text check (char_length(extracted_text) <= 200000),
  is_internal      boolean not null default false,
  sensitive_terms  text[] not null default '{}',
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  deleted_by       uuid references public.profiles (id)
);

create index attachments_proposal_idx on public.attachments (proposal_id, created_at) where deleted_at is null;

alter table public.attachments enable row level security;
create policy attachments_select on public.attachments
  for select to authenticated using (deleted_at is null and public.can_view_proposal(proposal_id));

-- Private bucket. Uploads use short-lived signed upload URLs issued by the
-- server after it has checked the user may edit the proposal.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'proposal-files', 'proposal-files', false, 10485760,
  array['application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain', 'text/markdown', 'text/csv']
)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

create or replace function public.create_proposal(p_is_test boolean default false)
returns table (id uuid, reference text)
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := public.current_active_profile_id();
  v_year integer := extract(year from (now() at time zone 'Africa/Lagos'))::integer;
  v_seq integer;
  v_id uuid;
  v_ref text;
begin
  if v_user is null or not public.has_role('salesperson') then
    raise exception 'Only an active salesperson can create proposals'
      using errcode = 'insufficient_privilege';
  end if;

  insert into public.proposal_reference_counters as c (year, last_value)
  values (v_year, 1)
  on conflict (year) do update set last_value = c.last_value + 1
  returning c.last_value into v_seq;

  v_ref := 'PRO-' || v_year || '-' || lpad(v_seq::text, 4, '0');

  insert into public.proposals (reference, owner_id, created_by, is_test)
  values (v_ref, v_user, v_user, coalesce(p_is_test, false))
  returning proposals.id into v_id;

  insert into public.proposal_intakes (proposal_id, updated_by) values (v_id, v_user);

  perform public.log_event('proposal.created', 'Proposal ' || v_ref || ' created',
    jsonb_build_object('is_test', coalesce(p_is_test, false)), v_id);

  return query select v_id, v_ref;
end;
$$;

-- Saves the whole intake + line items if the caller still holds the latest
-- revision. A stale save raises SQLSTATE PX409 with the current revision, and
-- changes nothing (the browser keeps the typed text).
create or replace function public.save_intake(
  p_proposal_id uuid,
  p_expected_revision integer,
  p_intake jsonb,
  p_line_items jsonb
)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_current integer;
  v_item jsonb;
  v_pos integer := 0;
  v_email text := left(trim(coalesce(p_intake ->> 'client_email', '')), 320);
  v_company text := left(trim(coalesce(p_intake ->> 'company_name', '')), 300);
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot edit this proposal (not yours, not editable in its current status, or your access changed)'
      using errcode = 'insufficient_privilege';
  end if;

  select revision into v_current from public.proposal_intakes
   where proposal_id = p_proposal_id for update;

  if v_current is distinct from p_expected_revision then
    raise exception 'stale:%', v_current using errcode = 'PX409';
  end if;

  if jsonb_typeof(coalesce(p_line_items, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_line_items, '[]'::jsonb)) > 200 then
    raise exception 'Line items must be a list of at most 200 entries';
  end if;

  update public.proposal_intakes set
    revision               = v_current + 1,
    updated_by             = auth.uid(),
    updated_at             = now(),
    company_name           = v_company,
    contact_name           = coalesce(p_intake ->> 'contact_name', ''),
    greeting_name          = coalesce(p_intake ->> 'greeting_name', ''),
    client_email           = v_email,
    -- A confirmation only counts for the exact address that was confirmed.
    client_email_confirmed = case when lower(coalesce(p_intake ->> 'client_email_confirmed', '')) = lower(v_email)
                                  then v_email else '' end,
    call_date              = nullif(p_intake ->> 'call_date', '')::date,
    client_needs           = coalesce(p_intake ->> 'client_needs', ''),
    project_scope          = coalesce(p_intake ->> 'project_scope', ''),
    goals                  = coalesce(p_intake ->> 'goals', ''),
    recommended_services   = coalesce(p_intake ->> 'recommended_services', ''),
    deliverables           = coalesce(p_intake ->> 'deliverables', ''),
    internal_notes         = coalesce(p_intake ->> 'internal_notes', ''),
    pricing_type           = nullif(p_intake ->> 'pricing_type', ''),
    tax_treatment          = nullif(p_intake ->> 'tax_treatment', ''),
    deposit_mode           = nullif(p_intake ->> 'deposit_mode', ''),
    deposit_bps            = case when p_intake ->> 'deposit_mode' = 'percent'
                                  then nullif(p_intake ->> 'deposit_bps', '')::integer end,
    payment_terms          = nullif(p_intake ->> 'payment_terms', ''),
    validity_days          = nullif(p_intake ->> 'validity_days', '')::integer,
    timeline_mode          = nullif(p_intake ->> 'timeline_mode', ''),
    duration_value         = nullif(p_intake ->> 'duration_value', '')::integer,
    duration_unit          = nullif(p_intake ->> 'duration_unit', ''),
    start_date             = nullif(p_intake ->> 'start_date', '')::date,
    end_date               = nullif(p_intake ->> 'end_date', '')::date,
    start_condition        = coalesce(p_intake ->> 'start_condition', ''),
    timeline_notes         = coalesce(p_intake ->> 'timeline_notes', '')
  where proposal_id = p_proposal_id;

  delete from public.proposal_line_items where proposal_id = p_proposal_id;
  for v_item in select * from jsonb_array_elements(coalesce(p_line_items, '[]'::jsonb)) loop
    insert into public.proposal_line_items (
      proposal_id, position, kind, description, quantity_centi, unit,
      unit_price_cents, unit_price_max_cents, billing, is_optional
    ) values (
      p_proposal_id, v_pos,
      coalesce(nullif(v_item ->> 'kind', ''), 'item'),
      coalesce(v_item ->> 'description', ''),
      nullif(v_item ->> 'quantity_centi', '')::integer,
      coalesce(v_item ->> 'unit', ''),
      nullif(v_item ->> 'unit_price_cents', '')::bigint,
      nullif(v_item ->> 'unit_price_max_cents', '')::bigint,
      coalesce(nullif(v_item ->> 'billing', ''), 'one_off'),
      coalesce((v_item ->> 'is_optional')::boolean, false)
    );
    v_pos := v_pos + 1;
  end loop;

  update public.proposals
     set company_name = v_company,
         company_key = public.company_key(v_company),
         updated_at = now()
   where id = p_proposal_id;

  return v_current + 1;
end;
$$;

-- Other open proposals for the same company, visible as a warning even when
-- they belong to someone else (only minimal details are returned).
create or replace function public.find_duplicate_proposals(p_proposal_id uuid)
returns table (reference text, owner_name text, status text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text;
begin
  if not public.can_view_proposal(p_proposal_id) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select company_key into v_key from public.proposals where id = p_proposal_id;
  if coalesce(v_key, '') = '' then
    return;
  end if;
  return query
    select pr.reference, pf.full_name, pr.status, pr.created_at
    from public.proposals pr
    join public.profiles pf on pf.id = pr.owner_id
    where pr.company_key = v_key
      and pr.id <> p_proposal_id
      and public.is_open_status(pr.status)
      and not pr.is_test
    order by pr.created_at desc
    limit 5;
end;
$$;

-- Owner archives a draft they no longer need (kept for the record, logged).
create or replace function public.archive_proposal(p_proposal_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_ref text;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot archive this proposal' using errcode = 'insufficient_privilege';
  end if;
  update public.proposals set status = 'archived', updated_at = now()
   where id = p_proposal_id returning reference into v_ref;
  perform public.log_event('proposal.archived', 'Proposal ' || v_ref || ' archived', '{}'::jsonb, p_proposal_id);
end;
$$;

-- Attachments: the server registers a pending row before issuing an upload URL.
create or replace function public.register_attachment(
  p_proposal_id uuid,
  p_file_name text,
  p_mime_type text,
  p_size_bytes integer,
  p_purpose text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := gen_random_uuid();
  v_count integer;
begin
  if not public.can_edit_proposal(p_proposal_id) then
    raise exception 'You cannot add files to this proposal' using errcode = 'insufficient_privilege';
  end if;
  select count(*) into v_count from public.attachments
   where proposal_id = p_proposal_id and deleted_at is null;
  if v_count >= 5 then
    raise exception 'A proposal can have at most 5 supporting files or pasted texts. Remove one first.';
  end if;
  if p_size_bytes is not null and p_size_bytes > 10485760 then
    raise exception 'Files must be 10 MB or smaller.';
  end if;

  insert into public.attachments (id, proposal_id, uploaded_by, purpose, file_name, mime_type, size_bytes, storage_path)
  values (
    v_id, p_proposal_id, auth.uid(), coalesce(p_purpose, 'supporting'),
    left(p_file_name, 255), p_mime_type, p_size_bytes,
    case when p_purpose = 'pasted' then null else p_proposal_id || '/' || v_id end
  );
  return v_id;
end;
$$;

create or replace function public.update_attachment_flags(
  p_attachment_id uuid,
  p_is_internal boolean,
  p_purpose text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_att public.attachments;
begin
  select * into v_att from public.attachments where id = p_attachment_id and deleted_at is null;
  if not found or not public.can_edit_proposal(v_att.proposal_id) then
    raise exception 'You cannot change this file' using errcode = 'insufficient_privilege';
  end if;
  if v_att.purpose = 'pasted' and p_purpose <> 'pasted' or v_att.purpose <> 'pasted' and p_purpose = 'pasted' then
    raise exception 'Invalid purpose for this item';
  end if;

  update public.attachments set is_internal = p_is_internal, purpose = p_purpose where id = p_attachment_id;

  if v_att.is_internal is distinct from p_is_internal then
    perform public.log_event(
      'attachment.internal_flag',
      v_att.file_name || case when p_is_internal then ' marked internal only (never sent to AI)'
                                                  else ' no longer internal only' end,
      jsonb_build_object('attachment_id', p_attachment_id),
      v_att.proposal_id);
  end if;
end;
$$;

create or replace function public.delete_attachment(p_attachment_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_att public.attachments;
begin
  select * into v_att from public.attachments where id = p_attachment_id and deleted_at is null;
  if not found or not public.can_edit_proposal(v_att.proposal_id) then
    raise exception 'You cannot remove this file' using errcode = 'insufficient_privilege';
  end if;
  update public.attachments set deleted_at = now(), deleted_by = auth.uid() where id = p_attachment_id;
  perform public.log_event('attachment.removed', v_att.file_name || ' removed',
    jsonb_build_object('attachment_id', p_attachment_id), v_att.proposal_id);
  return v_att.storage_path;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on public.proposals, public.proposal_intakes, public.proposal_line_items,
              public.attachments, public.proposal_reference_counters from anon;
revoke insert, update, delete, truncate on public.proposals, public.proposal_intakes,
              public.proposal_line_items, public.attachments, public.proposal_reference_counters from authenticated;
grant select on public.proposals, public.proposal_intakes, public.proposal_line_items, public.attachments to authenticated;

grant select, insert, update, delete on public.proposals, public.proposal_intakes,
  public.proposal_line_items, public.attachments, public.proposal_reference_counters to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'create_proposal(boolean)',
    'save_intake(uuid, integer, jsonb, jsonb)',
    'find_duplicate_proposals(uuid)',
    'archive_proposal(uuid)',
    'register_attachment(uuid, text, text, integer, text)',
    'update_attachment_flags(uuid, boolean, text)',
    'delete_attachment(uuid)',
    'can_view_proposal(uuid)',
    'can_edit_proposal(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
