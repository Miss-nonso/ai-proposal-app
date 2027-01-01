-- Client Accept / Decline on the private proposal link (DECISIONS 47).
--
-- * On an active link (sent, not expired, not replaced or revoked) the client accepts (types their name and ticks
--   "I accept this proposal; a formal agreement will follow") or declines (a reason from the same list as a Lost
--   outcome, "other" needs a note). One answer per link: it can't be changed on the link afterwards.
-- * The answer is recorded and the salesperson (and admins) are alerted. It does NOT set Won / Lost: the
--   salesperson records the outcome themselves (owner decision, 2027-01-01).
-- * Only the server calls respond_to_link (the page posts to it with the service role). Logged like every change.
-- * Responses are append-only; permanent deletion removes them with the proposal's links.

create table public.client_responses (
  id            uuid primary key default gen_random_uuid(),
  link_id       uuid not null unique references public.proposal_links (id) on delete cascade,
  proposal_id   uuid not null references public.proposals (id),
  version_id    uuid not null references public.proposal_versions (id),
  decision      text not null check (decision in ('accepted', 'declined')),
  signer_name   text not null default '' check (char_length(signer_name) <= 120),
  reason        text check (reason in ('price', 'timing', 'other_supplier', 'no_budget', 'scope_changed', 'other')),
  note          text not null default '' check (char_length(note) <= 500),
  browser       text not null default '' check (char_length(browser) <= 40),
  responded_at  timestamptz not null default now(),
  check ((decision = 'accepted' and char_length(trim(signer_name)) >= 2 and reason is null)
      or (decision = 'declined' and reason is not null and (reason <> 'other' or char_length(trim(note)) >= 3)))
);
create index client_responses_proposal_idx on public.client_responses (proposal_id);

create or replace function public.protect_client_response()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress(old.proposal_id) then
      return old;
    end if;
  end if;
  raise exception 'A client''s answer cannot be changed or deleted' using errcode = 'insufficient_privilege';
end;
$$;
create trigger client_responses_protect before update or delete on public.client_responses
  for each row execute function public.protect_client_response();
create trigger client_responses_no_truncate before truncate on public.client_responses
  for each statement execute function public.protect_client_response();

alter table public.client_responses enable row level security;
create policy client_responses_select on public.client_responses
  for select to authenticated using (public.can_view_proposal(proposal_id));
revoke all on public.client_responses from anon;
revoke insert, update, delete, truncate on public.client_responses from authenticated;
grant select on public.client_responses to authenticated;
grant all on public.client_responses to service_role;

-- The public page records the client's answer. Returns: recorded | already | invalid | busy | not_found | <link status>.
create or replace function public.respond_to_link(
  p_token_hash text, p_decision text, p_name text, p_reason text, p_note text, p_browser text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  l public.proposal_links;
  p public.proposals;
  v public.proposal_versions;
  v_status text;
  v_name text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
  v_note text := left(trim(coalesce(p_note, '')), 500);
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_browser text := left(regexp_replace(coalesce(p_browser, ''), '[^A-Za-z0-9 ./()-]', '', 'g'), 40);
  v_label text;
begin
  if auth.uid() is not null then
    raise exception 'Links are opened only by the server' using errcode = 'insufficient_privilege';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return 'not_found';
  end if;
  select * into l from public.proposal_links where token_hash = p_token_hash for update;
  if not found then
    if not public.check_rate_limit('link:unknown', 300, 600) then
      return 'busy';
    end if;
    return 'not_found';
  end if;
  if not public.check_rate_limit('link-answer:' || l.id::text, 20, 600) then
    return 'busy';
  end if;
  v_status := public.link_status(l);
  if v_status <> 'ok' then
    return v_status;
  end if;
  if exists (select 1 from public.client_responses r where r.link_id = l.id) then
    return 'already';
  end if;
  if p_decision = 'accepted' then
    if char_length(v_name) < 2 then
      return 'invalid';
    end if;
    v_reason := null;
  elsif p_decision = 'declined' then
    if v_reason is null or v_reason not in ('price', 'timing', 'other_supplier', 'no_budget', 'scope_changed', 'other')
       or (v_reason = 'other' and char_length(v_note) < 3) then
      return 'invalid';
    end if;
  else
    return 'invalid';
  end if;

  select * into p from public.proposals where id = l.proposal_id;
  select * into v from public.proposal_versions where id = l.version_id;
  insert into public.client_responses (link_id, proposal_id, version_id, decision, signer_name, reason, note, browser)
  values (l.id, p.id, v.id, p_decision, v_name, v_reason, v_note, v_browser);

  v_label := case v_reason
    when 'price' then 'price'
    when 'timing' then 'timing'
    when 'other_supplier' then 'chose another supplier'
    when 'no_budget' then 'no budget'
    when 'scope_changed' then 'scope changed'
    when 'other' then 'other'
  end;
  if p_decision = 'accepted' then
    perform public.add_proposal_alert('client.accepted', p.id,
      format('%s: the client accepted version %s', p.reference, v.number),
      format('Accepted on the proposal link by "%s". A formal agreement should follow. Record the result (Won) on the Outcome tab when you have confirmed it with the client.', v_name));
    perform public.log_event('client.accepted',
      format('Client accepted version %s of %s on the proposal link (name given: %s)', v.number, p.reference, v_name),
      jsonb_build_object('link_id', l.id, 'version_id', v.id, 'number', v.number), p.id);
  else
    perform public.add_proposal_alert('client.declined', p.id,
      format('%s: the client declined version %s', p.reference, v.number),
      format('Declined on the proposal link. Reason: %s%s%s. Follow up, then record the result on the Outcome tab.',
             v_label, case when v_note <> '' then ' – ' else '' end, v_note));
    perform public.log_event('client.declined',
      format('Client declined version %s of %s on the proposal link (reason: %s)', v.number, p.reference, v_label),
      jsonb_build_object('link_id', l.id, 'version_id', v.id, 'number', v.number, 'reason', v_reason), p.id);
  end if;
  return 'recorded';
end;
$$;
revoke all on function public.respond_to_link(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.respond_to_link(text, text, text, text, text, text) to service_role;

-- open_link (0017) plus the client's answer, so the page shows it instead of the buttons.
create or replace function public.open_link(p_token_hash text, p_what text, p_browser text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  l public.proposal_links;
  v public.proposal_versions;
  p public.proposals;
  r public.client_responses;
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
    select * into r from public.client_responses where link_id = l.id;
    v_out := v_out || jsonb_build_object(
      'version_id', v.id, 'pdf_path', v.pdf_path, 'pdf_sha256', v.pdf_sha256, 'pdf_bytes', v.pdf_bytes,
      'issue_date', v.issue_date, 'valid_until', v.valid_until, 'expires_at', l.expires_at,
      'response', case when r.id is null then null
                       else jsonb_build_object('decision', r.decision, 'responded_at', r.responded_at,
                              'responded_on', (r.responded_at at time zone public.business_timezone())::date) end);
  end if;
  return v_out;
end;
$$;
