-- Checkpoint 3.1: private proposal link.
--
-- The link is created at submission and printed in the frozen client email, so the
-- approver approves the exact URL. Only the SHA-256 of the token is stored here.
-- The link works only once the email was accepted by the mail server, until the end
-- of the version's "Valid until" date (business time zone). Reopening the version
-- revokes it ("replaced"); a corrected address moves it to the corrected version.
-- Visits are logged (time, what, outcome, browser type; no IP address) and never
-- change anything else.

create or replace function public.business_day_end(p_day date)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select ((p_day + 1)::timestamp at time zone tz)
  from (select coalesce((select value #>> '{}' from public.app_settings where key = 'business_timezone'),
                        'Africa/Lagos') as tz) s
$$;

create table public.proposal_links (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id),
  version_id       uuid not null unique references public.proposal_versions (id),
  token_hash       text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at       timestamptz not null,
  revoked_at       timestamptz,
  revoked_by       uuid references public.profiles (id),
  revoke_reason    text check (revoke_reason in ('manual', 'replaced')),
  last_request_at  timestamptz,
  created_by       uuid not null references public.profiles (id),
  created_at       timestamptz not null default now(),
  check ((revoked_at is null) = (revoke_reason is null))
);
create index proposal_links_proposal_idx on public.proposal_links (proposal_id);

create table public.link_visits (
  id          uuid primary key default gen_random_uuid(),
  link_id     uuid not null references public.proposal_links (id),
  visited_at  timestamptz not null default now(),
  what        text not null check (what in ('page', 'pdf', 'request')),
  outcome     text not null check (outcome ~ '^[a-z_]{2,20}$'),
  browser     text not null default '' check (char_length(browser) <= 40)
);
create index link_visits_link_idx on public.link_visits (link_id, visited_at desc);

alter table public.version_builds add column link_token_hash text check (link_token_hash is null or link_token_hash ~ '^[0-9a-f]{64}$');

-- Links: the token, owner and expiry never change; revocation is one-way; only a
-- corrected address may move a link to another version of the same proposal.
create or replace function public.protect_link()
returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Private links cannot be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (new.id, new.proposal_id, new.token_hash, new.expires_at, new.created_by, new.created_at)
     is distinct from (old.id, old.proposal_id, old.token_hash, old.expires_at, old.created_by, old.created_at) then
    raise exception 'A private link cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  if old.revoked_at is not null and (new.revoked_at, new.revoke_reason, new.revoked_by)
     is distinct from (old.revoked_at, old.revoke_reason, old.revoked_by) then
    raise exception 'A revoked link stays revoked' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger proposal_links_protect before update or delete on public.proposal_links
  for each row execute function public.protect_link();
create trigger proposal_links_no_truncate before truncate on public.proposal_links
  for each statement execute function public.protect_link();

create or replace function public.protect_link_visit()
returns trigger language plpgsql as $$
begin
  raise exception 'Link visits cannot be changed or deleted' using errcode = 'insufficient_privilege';
end;
$$;
create trigger link_visits_protect before update or delete on public.link_visits
  for each row execute function public.protect_link_visit();
create trigger link_visits_no_truncate before truncate on public.link_visits
  for each statement execute function public.protect_link_visit();

alter table public.proposal_links enable row level security;
alter table public.link_visits enable row level security;
create policy proposal_links_select on public.proposal_links
  for select to authenticated using (public.can_view_proposal(proposal_id));
create policy link_visits_select on public.link_visits
  for select to authenticated using (
    exists (select 1 from public.proposal_links l where l.id = link_id and public.can_view_proposal(l.proposal_id)));
revoke all on public.proposal_links, public.link_visits from anon;
revoke insert, update, delete, truncate on public.proposal_links, public.link_visits from authenticated;
grant select on public.proposal_links, public.link_visits to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What a link shows. Server only (the public page calls it with the service role).
-- ---------------------------------------------------------------------------

create or replace function public.link_status(l public.proposal_links)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when not exists (select 1 from public.deliveries d
                      where d.version_id = l.version_id and d.state = 'accepted_by_provider') then 'not_available'
    when l.revoked_at is not null and l.revoke_reason = 'replaced' then 'replaced'
    when l.revoked_at is not null then 'revoked'
    when now() >= l.expires_at then 'expired'
    else 'ok'
  end
$$;

create or replace function public.open_link(p_token_hash text, p_what text, p_browser text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  l public.proposal_links;
  v public.proposal_versions;
  p public.proposals;
  v_status text;
  v_out jsonb;
begin
  if auth.uid() is not null then
    raise exception 'Links are opened only by the server' using errcode = 'insufficient_privilege';
  end if;
  if p_what not in ('page', 'pdf') then
    raise exception 'Unknown request' using errcode = '22023';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'not_found');
  end if;
  select * into l from public.proposal_links where token_hash = p_token_hash;
  if not found then
    -- Guessing: one shared budget for unknown tokens (no addresses are kept).
    if not public.check_rate_limit('link:unknown', 300, 600) then
      return jsonb_build_object('status', 'busy');
    end if;
    return jsonb_build_object('status', 'not_found');
  end if;
  if not public.check_rate_limit('link:' || l.id::text, 120, 600) then
    return jsonb_build_object('status', 'busy');
  end if;

  select * into v from public.proposal_versions where id = l.version_id;
  select * into p from public.proposals where id = l.proposal_id;
  v_status := public.link_status(l);
  insert into public.link_visits (link_id, what, outcome, browser)
  values (l.id, p_what, v_status, left(regexp_replace(coalesce(p_browser, ''), '[^A-Za-z0-9 ./()-]', '', 'g'), 40));

  -- Every status names the proposal and whom to contact; only "ok" gives the file and dates.
  v_out := jsonb_build_object(
    'status', v_status,
    'reference', p.reference,
    'number', v.number,
    'client_company', coalesce(v.snapshot #>> '{intake,company_name}', ''),
    'company', coalesce(v.snapshot #>> '{settings,profile,company_name}', ''),
    'contact_name', coalesce(v.snapshot #>> '{owner,name}', ''),
    'contact_email', v.reply_to,
    'can_request', v_status = 'expired' and (l.last_request_at is null or l.last_request_at < now() - interval '24 hours'));
  if v_status = 'ok' then
    v_out := v_out || jsonb_build_object(
      'version_id', v.id, 'pdf_path', v.pdf_path, 'pdf_sha256', v.pdf_sha256, 'pdf_bytes', v.pdf_bytes,
      'issue_date', v.issue_date, 'valid_until', v.valid_until, 'expires_at', l.expires_at);
  end if;
  return v_out;
end;
$$;

-- The client asks for a new link from an expired one: the owner (and admins) are alerted.
-- At most once a day per link. A new link means a new version, approved and sent.
create or replace function public.request_new_link(p_token_hash text, p_browser text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  l public.proposal_links;
  p public.proposals;
  v public.proposal_versions;
  v_status text;
begin
  if auth.uid() is not null then
    raise exception 'Links are opened only by the server' using errcode = 'insufficient_privilege';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return 'not_found';
  end if;
  select * into l from public.proposal_links where token_hash = p_token_hash for update;
  if not found then
    return 'not_found';
  end if;
  v_status := public.link_status(l);
  if v_status <> 'expired' then
    return v_status;
  end if;
  if l.last_request_at is not null and l.last_request_at >= now() - interval '24 hours' then
    return 'already';
  end if;
  select * into p from public.proposals where id = l.proposal_id;
  select * into v from public.proposal_versions where id = l.version_id;

  update public.proposal_links set last_request_at = now() where id = l.id;
  insert into public.link_visits (link_id, what, outcome, browser)
  values (l.id, 'request', 'requested', left(regexp_replace(coalesce(p_browser, ''), '[^A-Za-z0-9 ./()-]', '', 'g'), 40));
  perform public.add_proposal_alert('link.new_requested', p.id,
    format('%s: the client asked for a new link', p.reference),
    format('The private link for version %s expired on %s. To send a new one, reopen the proposal, update the dates and prices if needed, and submit a new version for approval.',
           v.number, to_char(v.valid_until, 'FMDD Mon YYYY')));
  perform public.log_event('link.new_requested',
    format('New link requested from the expired link of version %s of %s', v.number, p.reference),
    jsonb_build_object('link_id', l.id, 'version_id', v.id, 'number', v.number), p.id);
  return 'requested';
end;
$$;

-- The owner or a manager revokes a link by hand.
create or replace function public.revoke_link(p_link_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  l public.proposal_links;
  p public.proposals;
  v public.proposal_versions;
begin
  select * into l from public.proposal_links where id = p_link_id;
  if not found or not public.can_view_proposal(l.proposal_id) then
    raise exception 'Link not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = l.proposal_id for update;
  select * into l from public.proposal_links where id = p_link_id for update;
  if not ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager'))
     or not public.is_active_user() then
    raise exception 'Only the salesperson who owns this proposal or a manager can revoke its link' using errcode = 'insufficient_privilege';
  end if;
  if l.revoked_at is not null then
    raise exception 'This link is already revoked' using errcode = 'PX409';
  end if;
  select * into v from public.proposal_versions where id = l.version_id;
  update public.proposal_links set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'manual' where id = l.id;
  perform public.log_event('link.revoked',
    format('Private link for version %s of %s revoked', v.number, p.reference),
    jsonb_build_object('link_id', l.id, 'version_id', v.id, 'number', v.number), p.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Submission, reopening and address correction (bodies as before, plus the link)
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

  -- The private link printed in the frozen email (inactive until the email is accepted).
  if b.link_token_hash is not null then
    insert into public.proposal_links (proposal_id, version_id, token_hash, expires_at, created_by)
    values (p.id, v_id, b.link_token_hash, public.business_day_end(b.valid_until), auth.uid());
  end if;

  delete from public.version_builds where id = b.id;
  update public.proposals set status = 'awaiting_approval', updated_at = now() where id = p.id;

  perform public.log_event('version.submitted',
    format('Version %s of %s submitted for approval', b.number, p.reference),
    jsonb_build_object('version_id', v_id, 'number', b.number, 'pdf_sha256', b.pdf_sha256,
                       'pdf_bytes', b.pdf_bytes, 'valid_until', b.valid_until,
                       'warnings', jsonb_array_length(b.warnings),
                       'review_flags', jsonb_array_length(b.review_flags),
                       'flags_acknowledged', jsonb_array_length(b.review_flags) > 0,
                       'private_link', b.link_token_hash is not null),
    p.id);
  return v_id;
end;
$$;

create or replace function public.withdraw_version(p_version_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  v_new text;
  v_sent boolean;
  v_links integer;
begin
  select * into v from public.proposal_versions where id = p_version_id for update;
  if not found then
    raise exception 'Version not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = v.proposal_id for update;
  if p.owner_id <> auth.uid() or not public.has_role('salesperson') or not public.is_active_user() then
    raise exception 'Only the salesperson who owns this proposal can withdraw it' using errcode = 'insufficient_privilege';
  end if;
  if not ((v.state = 'in_review' and p.status = 'awaiting_approval')
          or (v.state = 'approved' and p.status in ('approved', 'accepted_by_provider', 'bounced', 'expired'))) then
    raise exception 'This version can’t be withdrawn or reopened now (a send may be in progress or unconfirmed). Reload the page.'
      using errcode = 'PX409';
  end if;
  v_sent := p.status in ('accepted_by_provider', 'bounced');

  v_new := case v.state when 'in_review' then 'withdrawn' else 'superseded' end;
  update public.proposal_versions set state = v_new, closed_at = now(), closed_by = auth.uid() where id = v.id;
  update public.proposals set status = 'draft', updated_at = now() where id = p.id;
  -- A reopened version's private link stops working at once (it may show a wrong price).
  update public.proposal_links set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'replaced'
   where version_id = v.id and revoked_at is null;
  get diagnostics v_links = row_count;

  perform public.log_event(
    case when v_new = 'withdrawn' then 'version.withdrawn' when v_sent then 'version.reopened_after_send' else 'version.reopened' end,
    case
      when v_new = 'withdrawn' then format('Version %s of %s withdrawn from review to edit', v.number, p.reference)
      when v_sent then format('Sent version %s of %s reopened for a correction; its approval no longer applies', v.number, p.reference)
      when p.status = 'expired' then format('Expired version %s of %s reopened to resubmit with new dates', v.number, p.reference)
      else format('Approved version %s of %s reopened for changes; its approval no longer applies', v.number, p.reference)
    end,
    jsonb_build_object('version_id', v.id, 'number', v.number, 'previous_state', v.state, 'proposal_status_before', p.status,
                       'private_link_revoked', v_links > 0),
    p.id);
  return v_new;
end;
$$;

create or replace function public.readdress_version(p_version_id uuid, p_email text, p_email_confirm text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_rev integer;
  v_next integer;
  v_id uuid;
begin
  select * into v from public.proposal_versions where id = p_version_id for update;
  if not found or not public.can_view_proposal(v.proposal_id) then
    raise exception 'Version not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = v.proposal_id for update;
  if p.owner_id <> auth.uid() or not public.has_role('salesperson') or not public.is_active_user() then
    raise exception 'Only the salesperson who owns this proposal can correct the address' using errcode = 'insufficient_privilege';
  end if;
  if v.state <> 'approved' or p.status <> 'bounced'
     or not exists (select 1 from public.deliveries dl
                     where dl.version_id = v.id and dl.state = 'bounced' and dl.recipient_email = lower(btrim(v.recipient_email))) then
    raise exception 'Only an approved version whose email bounced can be readdressed. Reload the page.' using errcode = 'PX409';
  end if;
  if char_length(v_email) > 320 or v_email !~* '^[^\s@<>()\[\]\\,;:"]+@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if v_email <> lower(btrim(coalesce(p_email_confirm, ''))) then
    raise exception 'The two addresses don’t match.' using errcode = '22023';
  end if;
  if v_email = lower(btrim(v.recipient_email)) then
    raise exception 'This is the address that bounced. Enter the corrected address.' using errcode = '22023';
  end if;
  if v.valid_until < public.business_today() then
    raise exception 'The price validity ended on %. Reopen it and submit a new version with new dates.',
      to_char(v.valid_until, 'FMDD Mon YYYY') using errcode = '22023';
  end if;

  update public.proposal_versions set state = 'superseded', closed_at = now(), closed_by = auth.uid() where id = v.id;
  update public.proposal_intakes
     set client_email = v_email, client_email_confirmed = v_email, revision = revision + 1,
         updated_by = auth.uid(), updated_at = now()
   where proposal_id = p.id
  returning revision into v_rev;
  select coalesce(max(number), 0) + 1 into v_next from public.proposal_versions where proposal_id = p.id;

  insert into public.proposal_versions (
    proposal_id, number, created_by, intake_revision, draft_state, snapshot, pdf_path, pdf_sha256, pdf_bytes,
    recipient_email, recipient_name, reply_to, email_subject, email_body, issue_date, valid_until,
    totals, warnings, review_flags, flags_acknowledged, readdressed_from)
  values (
    p.id, v_next, auth.uid(), v_rev, v.draft_state,
    case when v.snapshot ? 'intake' then jsonb_set(v.snapshot, '{intake,client_email}', to_jsonb(v_email)) else v.snapshot end,
    v.pdf_path, v.pdf_sha256, v.pdf_bytes,
    v_email, v.recipient_name, v.reply_to, v.email_subject, v.email_body, v.issue_date, v.valid_until,
    v.totals, v.warnings, v.review_flags, v.flags_acknowledged, v.id)
  returning id into v_id;

  -- Same email text, so the same private link: it now belongs to the corrected version
  -- (the bounced one never reached the client, so its link was never active).
  update public.proposal_links set version_id = v_id where version_id = v.id;

  update public.proposals set status = 'awaiting_approval', updated_at = now() where id = p.id;

  perform public.log_event('version.readdressed',
    format('Version %s of %s created to correct the bounced address of version %s; same PDF, needs approval',
           v_next, p.reference, v.number),
    jsonb_build_object('version_id', v_id, 'number', v_next, 'from_version_id', v.id, 'from_number', v.number,
                       'old_recipient', lower(btrim(v.recipient_email)), 'new_recipient', v_email, 'pdf_sha256', v.pdf_sha256),
    p.id);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.business_day_end(date) from public, anon;
grant execute on function public.business_day_end(date) to authenticated, service_role;
revoke all on function public.link_status(public.proposal_links) from public, anon, authenticated;
revoke all on function public.open_link(text, text, text) from public, anon, authenticated;
grant execute on function public.open_link(text, text, text) to service_role;
revoke all on function public.request_new_link(text, text) from public, anon, authenticated;
grant execute on function public.request_new_link(text, text) to service_role;
revoke all on function public.revoke_link(uuid) from public, anon;
grant execute on function public.revoke_link(uuid) to authenticated;
revoke all on function public.protect_link() from public, anon, authenticated;
revoke all on function public.protect_link_visit() from public, anon, authenticated;
