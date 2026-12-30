-- 0009_versions_approval.sql
-- Stage 1 / Checkpoint 1.5: freeze and approval.
--
-- * Submitting creates an immutable version: frozen intake, line items, sections,
--   settings snapshot, the PDF (built once, stored privately with its SHA-256
--   hash), the recipient and the exact email.
-- * The server prepares everything in a "build" row that only the service role
--   can write; the user's submit call just points to it. A salesperson calling
--   the API directly therefore can't invent a PDF, hash or snapshot.
-- * Approval names a version ID. Approve / request changes / withdraw / reopen
--   are Postgres functions that check role, state and version and write the
--   event log in the same transaction.
-- * Final downloads (and refused attempts) are logged.

-- ---------------------------------------------------------------------------
-- Private file storage for frozen PDFs (service role only; no client policies)
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proposal-versions', 'proposal-versions', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Generic append-only guard
-- ---------------------------------------------------------------------------

create or replace function public.prevent_mutation()
returns trigger language plpgsql as $$
begin
  raise exception '% rows are append-only; % is not allowed', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

-- ---------------------------------------------------------------------------
-- Builds: prepared by the server (service role) moments before submission
-- ---------------------------------------------------------------------------

create table public.version_builds (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id) on delete cascade,
  built_for        uuid not null references public.profiles (id),
  number           integer not null check (number >= 1),
  intake_revision  integer not null,
  draft_state      text not null,
  snapshot         jsonb not null,
  pdf_path         text not null,
  pdf_sha256       text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_bytes        integer not null check (pdf_bytes > 0),
  recipient_email  text not null check (char_length(recipient_email) between 3 and 320),
  recipient_name   text not null check (char_length(recipient_name) between 1 and 200),
  reply_to         text not null check (char_length(reply_to) between 3 and 320),
  email_subject    text not null check (char_length(email_subject) between 1 and 300),
  email_body       text not null check (char_length(email_body) between 1 and 10000),
  issue_date       date not null,
  valid_until      date not null,
  totals           jsonb not null,
  warnings         jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  review_flags     jsonb not null default '[]'::jsonb check (jsonb_typeof(review_flags) = 'array'),
  created_at       timestamptz not null default now()
);
alter table public.version_builds enable row level security;
revoke all on public.version_builds from anon, authenticated;
grant select, insert, delete on public.version_builds to service_role;

-- ---------------------------------------------------------------------------
-- Versions (immutable apart from their review state)
-- ---------------------------------------------------------------------------

create table public.proposal_versions (
  id                  uuid primary key default gen_random_uuid(),
  proposal_id         uuid not null references public.proposals (id),
  number              integer not null check (number >= 1),
  state               text not null default 'in_review'
                        check (state in ('in_review', 'approved', 'changes_requested', 'withdrawn', 'superseded')),
  created_by          uuid not null references public.profiles (id),
  created_at          timestamptz not null default now(),
  intake_revision     integer not null,
  draft_state         text not null,
  snapshot            jsonb not null,
  pdf_path            text not null unique,
  pdf_sha256          text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_bytes           integer not null check (pdf_bytes > 0),
  recipient_email     text not null,
  recipient_name      text not null,
  reply_to            text not null,
  email_subject       text not null,
  email_body          text not null,
  issue_date          date not null,
  valid_until         date not null,
  totals              jsonb not null,
  warnings            jsonb not null,
  review_flags        jsonb not null,
  flags_acknowledged  boolean not null default false,
  closed_at           timestamptz,
  closed_by           uuid references public.profiles (id),
  unique (proposal_id, number)
);

-- At most one version per proposal is waiting for approval or approved.
create unique index proposal_versions_open_idx
  on public.proposal_versions (proposal_id) where state in ('in_review', 'approved');
create index proposal_versions_state_idx on public.proposal_versions (state, created_at);

create or replace function public.protect_version()
returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Submitted versions cannot be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (to_jsonb(new) - array['state', 'closed_at', 'closed_by'])
     is distinct from (to_jsonb(old) - array['state', 'closed_at', 'closed_by']) then
    raise exception 'A submitted version cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  if not ((old.state = 'in_review' and new.state in ('approved', 'changes_requested', 'withdrawn'))
          or (old.state = 'approved' and new.state = 'superseded')
          or (old.state = new.state)) then
    raise exception 'A version cannot go from % to %', old.state, new.state using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

create trigger proposal_versions_protect
  before update or delete on public.proposal_versions
  for each row execute function public.protect_version();
create trigger proposal_versions_no_truncate
  before truncate on public.proposal_versions
  for each statement execute function public.prevent_mutation();

alter table public.proposal_versions enable row level security;
create policy proposal_versions_select on public.proposal_versions
  for select to authenticated using (public.can_view_proposal(proposal_id));
revoke all on public.proposal_versions from anon;
revoke insert, update, delete, truncate on public.proposal_versions from authenticated;
grant select on public.proposal_versions to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Approval decisions (append-only, one per version)
-- ---------------------------------------------------------------------------

create table public.approvals (
  id                      uuid primary key default gen_random_uuid(),
  version_id              uuid not null unique references public.proposal_versions (id),
  proposal_id             uuid not null references public.proposals (id),
  decision                text not null check (decision in ('approved', 'changes_requested')),
  decided_by              uuid not null references public.profiles (id),
  decided_at              timestamptz not null default now(),
  comment                 text not null default '' check (char_length(comment) <= 2000),
  self_approval           boolean not null default false,
  warnings_acknowledged   boolean not null default false,
  pdf_sha256              text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$')
);
create trigger approvals_append_only
  before update or delete on public.approvals
  for each row execute function public.prevent_mutation();
create trigger approvals_no_truncate
  before truncate on public.approvals
  for each statement execute function public.prevent_mutation();

alter table public.approvals enable row level security;
create policy approvals_select on public.approvals
  for select to authenticated using (public.can_view_proposal(proposal_id));
revoke all on public.approvals from anon;
revoke insert, update, delete, truncate on public.approvals from authenticated;
grant select on public.approvals to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.business_today()
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone public.business_timezone())::date
$$;

-- A fingerprint of the working draft: latest draft ID plus each section's
-- revision (and whether a regenerated version is waiting for a choice).
-- Submission is refused if it changed while the server was building the PDF.
create or replace function public.draft_state(p_proposal_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case when public.can_view_proposal(p_proposal_id) or auth.uid() is null then (
    select d.id::text || ':' || coalesce(string_agg(
             s.key || s.revision::text || case when s.candidate is not null then '*' else '' end,
             ',' order by s.position), '')
    from public.drafts d
    left join public.draft_sections s on s.draft_id = d.id
    where d.id = public.latest_draft_id(p_proposal_id)
    group by d.id
  ) end
$$;

-- ---------------------------------------------------------------------------
-- Submit for approval
-- ---------------------------------------------------------------------------

create or replace function public.submit_version(p_build_id uuid, p_acknowledge_flags boolean)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  b public.version_builds;
  p public.proposals;
  v_rev integer;
  v_next integer;
  v_id uuid;
begin
  select * into b from public.version_builds where id = p_build_id for update;
  if not found or b.built_for is distinct from auth.uid() then
    raise exception 'This submission was not prepared for you, or it expired. Submit again.' using errcode = 'PX409';
  end if;
  if b.created_at < now() - interval '15 minutes' then
    raise exception 'This submission expired. Submit again.' using errcode = 'PX409';
  end if;

  select * into p from public.proposals where id = b.proposal_id for update;
  if p.owner_id <> auth.uid() or not public.has_role('salesperson') or not public.is_active_user() then
    raise exception 'Only the salesperson who owns this proposal can submit it' using errcode = 'insufficient_privilege';
  end if;
  if p.status not in ('draft', 'changes_requested') then
    raise exception 'This proposal can’t be submitted now (status: %).',
      replace(p.status, '_', ' ') using errcode = '22023';
  end if;

  select revision into v_rev from public.proposal_intakes where proposal_id = p.id;
  if v_rev is distinct from b.intake_revision
     or public.draft_state(p.id) is distinct from b.draft_state then
    raise exception 'stale' using errcode = 'PX409';
  end if;
  select coalesce(max(number), 0) + 1 into v_next from public.proposal_versions where proposal_id = p.id;
  if v_next <> b.number then
    raise exception 'stale' using errcode = 'PX409';
  end if;
  if jsonb_array_length(b.review_flags) > 0 and not coalesce(p_acknowledge_flags, false) then
    raise exception 'Confirm you have checked the items marked for review.' using errcode = '22023';
  end if;
  if b.valid_until < public.business_today() then
    raise exception 'The price validity has already ended.' using errcode = '22023';
  end if;

  insert into public.proposal_versions (
    proposal_id, number, created_by, intake_revision, draft_state, snapshot, pdf_path, pdf_sha256, pdf_bytes,
    recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until,
    totals, warnings, review_flags, flags_acknowledged)
  values (
    p.id, b.number, auth.uid(), b.intake_revision, b.draft_state, b.snapshot, b.pdf_path, b.pdf_sha256, b.pdf_bytes,
    b.recipient_email, b.recipient_name, b.reply_to, b.email_subject, b.email_body, b.issue_date, b.valid_until,
    b.totals, b.warnings, b.review_flags, jsonb_array_length(b.review_flags) > 0)
  returning id into v_id;

  delete from public.version_builds where id = b.id;
  update public.proposals set status = 'awaiting_approval', updated_at = now() where id = p.id;

  perform public.log_event('version.submitted',
    format('Version %s of %s submitted for approval', b.number, p.reference),
    jsonb_build_object('version_id', v_id, 'number', b.number, 'pdf_sha256', b.pdf_sha256,
                       'pdf_bytes', b.pdf_bytes, 'valid_until', b.valid_until,
                       'warnings', jsonb_array_length(b.warnings),
                       'review_flags', jsonb_array_length(b.review_flags),
                       'flags_acknowledged', jsonb_array_length(b.review_flags) > 0),
    p.id);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Approve / request changes (managers; names the version)
-- ---------------------------------------------------------------------------

create or replace function public.decide_version(
  p_version_id uuid,
  p_decision text,
  p_comment text,
  p_acknowledge_warnings boolean
)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  v_self boolean;
  v_comment text := trim(coalesce(p_comment, ''));
begin
  if not public.has_role('manager') or not public.is_active_user() then
    raise exception 'Only a manager can approve proposals' using errcode = 'insufficient_privilege';
  end if;
  if p_decision not in ('approved', 'changes_requested') then
    raise exception 'Unknown decision' using errcode = '22023';
  end if;
  if char_length(v_comment) > 2000 then
    raise exception 'The comment is too long (2,000 characters at most).' using errcode = '22023';
  end if;

  select * into v from public.proposal_versions where id = p_version_id for update;
  if not found then
    raise exception 'Version not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = v.proposal_id for update;
  if v.state <> 'in_review' or p.status <> 'awaiting_approval' then
    raise exception 'This version is no longer waiting for approval (it was withdrawn, replaced or already decided). Reload the page.'
      using errcode = 'PX409';
  end if;

  v_self := v.created_by = auth.uid() or p.owner_id = auth.uid();

  if p_decision = 'changes_requested' then
    if char_length(v_comment) < 3 then
      raise exception 'Say what needs to change (a comment is required).' using errcode = '22023';
    end if;
  else
    if v_self and not coalesce((public.setting('self_approval') ->> 'enabled')::boolean, false) then
      raise exception 'You prepared this proposal, so another manager must approve it.' using errcode = 'insufficient_privilege';
    end if;
    if v.valid_until < public.business_today() then
      raise exception 'The price validity ended on %. The salesperson must withdraw and resubmit with new dates.',
        to_char(v.valid_until, 'FMDD Mon YYYY') using errcode = '22023';
    end if;
    if jsonb_array_length(v.warnings) > 0 and not coalesce(p_acknowledge_warnings, false) then
      raise exception 'Acknowledge the price warnings before approving.' using errcode = '22023';
    end if;
  end if;

  if public.failure_active('approval') then
    raise exception 'Simulated failure: approval saving (failure switch is on)' using errcode = 'P0001';
  end if;

  insert into public.approvals (version_id, proposal_id, decision, decided_by, comment, self_approval,
                                warnings_acknowledged, pdf_sha256)
  values (v.id, p.id, p_decision, auth.uid(), v_comment, v_self and p_decision = 'approved',
          coalesce(p_acknowledge_warnings, false) and jsonb_array_length(v.warnings) > 0, v.pdf_sha256);

  update public.proposal_versions set state = p_decision, closed_at = now(), closed_by = auth.uid() where id = v.id;
  update public.proposals set status = p_decision, updated_at = now() where id = p.id;

  if p_decision = 'approved' then
    perform public.log_event('version.approved',
      format('Version %s of %s approved%s', v.number, p.reference, case when v_self then ' (self-approval)' else '' end),
      jsonb_build_object('version_id', v.id, 'number', v.number, 'pdf_sha256', v.pdf_sha256,
                         'self_approval', v_self, 'warnings_acknowledged', jsonb_array_length(v.warnings) > 0),
      p.id);
  else
    perform public.log_event('version.changes_requested',
      format('Changes requested on version %s of %s', v.number, p.reference),
      jsonb_build_object('version_id', v.id, 'number', v.number, 'comment', v_comment),
      p.id);
  end if;
  return p_decision;
end;
$$;

-- ---------------------------------------------------------------------------
-- Withdraw (in review) or reopen (approved) to edit again
-- ---------------------------------------------------------------------------

create or replace function public.withdraw_version(p_version_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  v_new text;
begin
  select * into v from public.proposal_versions where id = p_version_id for update;
  if not found then
    raise exception 'Version not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = v.proposal_id for update;
  if p.owner_id <> auth.uid() or not public.has_role('salesperson') or not public.is_active_user() then
    raise exception 'Only the salesperson who owns this proposal can withdraw it' using errcode = 'insufficient_privilege';
  end if;
  if not ((v.state = 'in_review' and p.status = 'awaiting_approval') or (v.state = 'approved' and p.status = 'approved')) then
    raise exception 'This version can’t be withdrawn now. Reload the page.' using errcode = 'PX409';
  end if;

  v_new := case v.state when 'in_review' then 'withdrawn' else 'superseded' end;
  update public.proposal_versions set state = v_new, closed_at = now(), closed_by = auth.uid() where id = v.id;
  update public.proposals set status = 'draft', updated_at = now() where id = p.id;

  perform public.log_event(
    case v_new when 'withdrawn' then 'version.withdrawn' else 'version.reopened' end,
    case v_new
      when 'withdrawn' then format('Version %s of %s withdrawn from review to edit', v.number, p.reference)
      else format('Approved version %s of %s reopened for changes; its approval no longer applies', v.number, p.reference)
    end,
    jsonb_build_object('version_id', v.id, 'number', v.number, 'previous_state', v.state),
    p.id);
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Downloads: final copies only from approved versions; every final download
-- and every refused attempt is logged.
-- ---------------------------------------------------------------------------

create or replace function public.record_version_download(p_version_id uuid, p_final boolean)
returns table (allowed boolean, reason text, reference text, number integer, state text, pdf_path text, pdf_sha256 text)
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  v_ref text;
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.proposal_versions pv where pv.id = p_version_id;
  if not found or not public.can_view_proposal(v.proposal_id) then
    perform public.log_event('version.download_refused', 'Download refused: version not found or no access',
      jsonb_build_object('version_id', p_version_id, 'final', p_final, 'reason', 'no_access'),
      case when found then v.proposal_id end);
    return query select false, 'not_found'::text, null::text, null::integer, null::text, null::text, null::text;
    return;
  end if;
  select pr.reference into v_ref from public.proposals pr where pr.id = v.proposal_id;

  if p_final and v.state <> 'approved' then
    perform public.log_event('version.download_refused',
      format('Final download of version %s of %s refused: it is %s, not approved', v.number, v_ref, replace(v.state, '_', ' ')),
      jsonb_build_object('version_id', v.id, 'number', v.number, 'final', true, 'reason', 'not_approved', 'state', v.state),
      v.proposal_id);
    return query select false, 'not_approved'::text, v_ref, v.number, v.state, null::text, null::text;
    return;
  end if;

  if p_final then
    perform public.log_event('version.downloaded',
      format('Approved PDF of version %s of %s downloaded', v.number, v_ref),
      jsonb_build_object('version_id', v.id, 'number', v.number, 'pdf_sha256', v.pdf_sha256),
      v.proposal_id);
  end if;
  return query select true, 'ok'::text, v_ref, v.number, v.state, v.pdf_path, v.pdf_sha256;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.prevent_mutation() from public, anon, authenticated;
revoke all on function public.protect_version() from public, anon, authenticated;
revoke all on function public.business_today() from public, anon;
grant execute on function public.business_today() to authenticated, service_role;
revoke all on function public.draft_state(uuid) from public, anon;
grant execute on function public.draft_state(uuid) to authenticated, service_role;
revoke all on function public.submit_version(uuid, boolean) from public, anon;
grant execute on function public.submit_version(uuid, boolean) to authenticated;
revoke all on function public.decide_version(uuid, text, text, boolean) from public, anon;
grant execute on function public.decide_version(uuid, text, text, boolean) to authenticated;
revoke all on function public.withdraw_version(uuid) from public, anon;
grant execute on function public.withdraw_version(uuid) to authenticated;
revoke all on function public.record_version_download(uuid, boolean) from public, anon;
grant execute on function public.record_version_download(uuid, boolean) to authenticated;
