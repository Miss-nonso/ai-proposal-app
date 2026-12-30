-- Checkpoint 2.2: delivery outcomes.
--
-- SMTP gives no delivery events, so the last automatic state is "accepted by the
-- mail server". People record what happened next:
--   * a bounce (from the bounce email in the sending mailbox),
--   * the outcome of an unconfirmed send (after checking the Sent folder).
-- A bounced address is corrected by a new version that reuses the approved PDF
-- (same file, same hash) and needs a new approval. A sent version can be reopened
-- for a correction. The proposal owner and the admins get an in-app alert for
-- bounced, failed and unconfirmed sends (emailed copies arrive in Checkpoint 2.3).

-- ---------------------------------------------------------------------------
-- Delivery outcome details
-- ---------------------------------------------------------------------------

alter table public.deliveries
  add column outcome_note text not null default '' check (char_length(outcome_note) <= 1000),
  add column resolved_by  uuid references public.profiles (id),
  add column resolved_at  timestamptz;

-- ---------------------------------------------------------------------------
-- Alerts (one row per person; only that person can read it)
-- ---------------------------------------------------------------------------

create table public.alerts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id),
  kind         text not null check (kind ~ '^[a-z_]+\.[a-z_]+$'),
  proposal_id  uuid references public.proposals (id),
  title        text not null check (char_length(title) between 1 and 300),
  body         text not null default '' check (char_length(body) <= 2000),
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  -- Emailed copies are sent by the scheduled job (Checkpoint 2.3).
  email_state  text not null default 'pending' check (email_state in ('pending', 'sent', 'failed', 'skipped'))
);
create index alerts_user_idx on public.alerts (user_id, created_at desc);
create index alerts_unread_idx on public.alerts (user_id) where read_at is null;
create index alerts_email_idx on public.alerts (email_state, created_at) where email_state = 'pending';

create or replace function public.protect_alert()
returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Alerts cannot be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (to_jsonb(new) - array['read_at', 'email_state']) is distinct from (to_jsonb(old) - array['read_at', 'email_state']) then
    raise exception 'An alert cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger alerts_protect
  before update or delete on public.alerts
  for each row execute function public.protect_alert();
create trigger alerts_no_truncate
  before truncate on public.alerts
  for each statement execute function public.prevent_mutation();

alter table public.alerts enable row level security;
create policy alerts_select on public.alerts
  for select to authenticated using (user_id = auth.uid() and public.is_active_user());
revoke all on public.alerts from anon;
revoke insert, update, delete, truncate on public.alerts from authenticated;
grant select on public.alerts to authenticated;
grant select, update on public.alerts to service_role;

-- Alerts the proposal owner and every active admin, except the person who caused it.
create or replace function public.add_proposal_alert(p_kind text, p_proposal_id uuid, p_title text, p_body text)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_n integer;
begin
  select owner_id into v_owner from public.proposals where id = p_proposal_id;
  insert into public.alerts (user_id, kind, proposal_id, title, body)
  select pr.id, p_kind, p_proposal_id, left(p_title, 300), left(coalesce(p_body, ''), 2000)
    from public.profiles pr
   where pr.is_active
     and (pr.id = v_owner or 'admin' = any (pr.roles))
     and pr.id is distinct from auth.uid();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Marks the caller's own alerts as read (all of them when p_ids is null).
create or replace function public.mark_alerts_read(p_ids uuid[])
returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  update public.alerts set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Every move of a delivery into a state that needs a person raises an alert,
-- in the same transaction as the move.
create or replace function public.alert_on_delivery()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ref text;
  v_num integer;
begin
  if new.state is not distinct from old.state or new.state not in ('failed', 'delivery_not_confirmed', 'bounced') then
    return new;
  end if;
  select p.reference into v_ref from public.proposals p where p.id = new.proposal_id;
  select v.number into v_num from public.proposal_versions v where v.id = new.version_id;
  perform public.add_proposal_alert(
    'delivery.' || case new.state when 'delivery_not_confirmed' then 'not_confirmed' else new.state end,
    new.proposal_id,
    case new.state
      when 'failed' then format('%s v%s was not sent', v_ref, v_num)
      when 'delivery_not_confirmed' then format('%s v%s: send not confirmed — check the Sent folder', v_ref, v_num)
      else format('%s v%s bounced for %s', v_ref, v_num, new.recipient_email)
    end,
    case new.state
      when 'failed' then case when old.state = 'delivery_not_confirmed'
                              then 'Marked “not sent” after checking the Sent folder: ' || new.outcome_note || ' It can be sent again.'
                              else 'Nothing was accepted by the mail server, so it is safe to try again. ' || left(new.error, 300) end
      when 'delivery_not_confirmed' then 'The connection broke while the email was being handed over. Search the sending mailbox’s Sent folder for “'
                                         || new.subject || '”, then a manager marks it sent or not sent. It is never resent automatically.'
      else 'Bounce recorded: ' || new.outcome_note || ' A corrected address needs a new approval of the email.'
    end);
  return new;
end;
$$;
create trigger deliveries_alert
  after update on public.deliveries
  for each row execute function public.alert_on_delivery();

-- ---------------------------------------------------------------------------
-- Record a bounce (proposal owner, manager or admin)
-- ---------------------------------------------------------------------------

create or replace function public.record_bounce(p_delivery_id uuid, p_note text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.deliveries;
  p public.proposals;
  v public.proposal_versions;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  select * into d from public.deliveries where id = p_delivery_id for update;
  if not found or not public.can_view_proposal(d.proposal_id) then
    raise exception 'Delivery not found' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = d.proposal_id for update;
  if not ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager')) then
    raise exception 'Only the salesperson who owns this proposal or a manager can record a bounce' using errcode = 'insufficient_privilege';
  end if;
  if d.state <> 'accepted_by_provider' then
    raise exception 'Only an email the mail server accepted can be marked as bounced (this one is %). Reload the page.',
      replace(d.state, '_', ' ') using errcode = 'PX409';
  end if;
  if char_length(v_note) < 3 or char_length(v_note) > 1000 then
    raise exception 'Say what the bounce email said (3 to 1,000 characters).' using errcode = '22023';
  end if;
  select * into v from public.proposal_versions where id = d.version_id;

  update public.deliveries
     set state = 'bounced', outcome_note = v_note, resolved_by = auth.uid(), resolved_at = now(), updated_at = now()
   where id = d.id;
  if p.status = 'accepted_by_provider' then
    update public.proposals set status = 'bounced', updated_at = now() where id = p.id;
  end if;

  perform public.log_event('delivery.bounced',
    format('Version %s of %s bounced for %s (recorded by hand)', v.number, p.reference, d.recipient_email),
    jsonb_build_object('delivery_id', d.id, 'version_id', v.id, 'number', v.number, 'recipient', d.recipient_email,
                       'message_id', d.message_id, 'note', v_note, 'proposal_status_before', p.status),
    p.id);
  return 'bounced';
end;
$$;

-- ---------------------------------------------------------------------------
-- Resolve an unconfirmed send after checking the Sent folder (manager or admin)
-- ---------------------------------------------------------------------------

create or replace function public.resolve_delivery(p_delivery_id uuid, p_was_sent boolean, p_note text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.deliveries;
  p public.proposals;
  v public.proposal_versions;
  v_note text := btrim(coalesce(p_note, ''));
  v_state text;
begin
  if not public.has_role('manager') or not public.is_active_user() then
    raise exception 'Only a manager can resolve an unconfirmed send' using errcode = 'insufficient_privilege';
  end if;
  if p_was_sent is null then
    raise exception 'Say whether the email was sent' using errcode = '22023';
  end if;
  select * into d from public.deliveries where id = p_delivery_id for update;
  if not found then
    raise exception 'Delivery not found' using errcode = 'insufficient_privilege';
  end if;
  if d.state <> 'delivery_not_confirmed' then
    raise exception 'This send is % and is not waiting to be resolved. Reload the page.', replace(d.state, '_', ' ') using errcode = 'PX409';
  end if;
  if char_length(v_note) < 3 or char_length(v_note) > 1000 then
    raise exception 'Say what you found in the Sent folder (3 to 1,000 characters).' using errcode = '22023';
  end if;
  select * into p from public.proposals where id = d.proposal_id for update;
  select * into v from public.proposal_versions where id = d.version_id;

  v_state := case when p_was_sent then 'accepted_by_provider' else 'failed' end;
  update public.deliveries
     set state = v_state, outcome_note = v_note, resolved_by = auth.uid(), resolved_at = now(), updated_at = now()
   where id = d.id;
  if p.status = 'delivery_not_confirmed' then
    update public.proposals set status = case when p_was_sent then 'accepted_by_provider' else 'approved' end, updated_at = now()
     where id = p.id;
  end if;

  perform public.log_event('delivery.resolved',
    case when p_was_sent
      then format('Unconfirmed send of version %s of %s marked as sent after checking the Sent folder', v.number, p.reference)
      else format('Unconfirmed send of version %s of %s marked as not sent after checking the Sent folder; it may be sent again', v.number, p.reference)
    end,
    jsonb_build_object('delivery_id', d.id, 'version_id', v.id, 'number', v.number, 'recipient', d.recipient_email,
                       'message_id', d.message_id, 'was_sent', p_was_sent, 'note', v_note),
    p.id);
  return v_state;
end;
$$;

-- ---------------------------------------------------------------------------
-- Correct a bounced address: a new version with the same approved PDF and a
-- new recipient, which needs a new approval. Only the address changes.
-- ---------------------------------------------------------------------------

alter table public.proposal_versions add column readdressed_from uuid references public.proposal_versions (id);
-- Two versions may share one stored file only when the second is an address correction of the first.
alter table public.proposal_versions drop constraint proposal_versions_pdf_path_key;
create unique index proposal_versions_pdf_path_idx on public.proposal_versions (pdf_path) where readdressed_from is null;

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
  if char_length(v_email) > 320 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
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
-- Withdraw / reopen: an approved version can now also be reopened after it was
-- sent (or bounced), to send a correction. Unclear sends must be resolved first.
-- ---------------------------------------------------------------------------

create or replace function public.withdraw_version(p_version_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  v_new text;
  v_sent boolean;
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
          or (v.state = 'approved' and p.status in ('approved', 'accepted_by_provider', 'bounced'))) then
    raise exception 'This version can’t be withdrawn or reopened now (a send may be in progress or unconfirmed). Reload the page.'
      using errcode = 'PX409';
  end if;
  v_sent := p.status in ('accepted_by_provider', 'bounced');

  v_new := case v.state when 'in_review' then 'withdrawn' else 'superseded' end;
  update public.proposal_versions set state = v_new, closed_at = now(), closed_by = auth.uid() where id = v.id;
  update public.proposals set status = 'draft', updated_at = now() where id = p.id;

  perform public.log_event(
    case when v_new = 'withdrawn' then 'version.withdrawn' when v_sent then 'version.reopened_after_send' else 'version.reopened' end,
    case
      when v_new = 'withdrawn' then format('Version %s of %s withdrawn from review to edit', v.number, p.reference)
      when v_sent then format('Sent version %s of %s reopened for a correction; its approval no longer applies', v.number, p.reference)
      else format('Approved version %s of %s reopened for changes; its approval no longer applies', v.number, p.reference)
    end,
    jsonb_build_object('version_id', v.id, 'number', v.number, 'previous_state', v.state, 'proposal_status_before', p.status),
    p.id);
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.protect_alert() from public, anon, authenticated;
revoke all on function public.alert_on_delivery() from public, anon, authenticated;
revoke all on function public.add_proposal_alert(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.mark_alerts_read(uuid[]) from public, anon;
grant execute on function public.mark_alerts_read(uuid[]) to authenticated;
revoke all on function public.record_bounce(uuid, text) from public, anon;
grant execute on function public.record_bounce(uuid, text) to authenticated;
revoke all on function public.resolve_delivery(uuid, boolean, text) from public, anon;
grant execute on function public.resolve_delivery(uuid, boolean, text) to authenticated;
revoke all on function public.readdress_version(uuid, text, text) from public, anon;
grant execute on function public.readdress_version(uuid, text, text) to authenticated;
revoke all on function public.withdraw_version(uuid) from public, anon;
grant execute on function public.withdraw_version(uuid) to authenticated;
