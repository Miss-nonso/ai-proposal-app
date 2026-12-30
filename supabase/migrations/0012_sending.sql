-- Checkpoint 2.1: sending approved proposals over SMTP.
--
-- SMTP has no idempotency key and no delivery events (owner decision 2026-12-30),
-- so the send is recorded first (one row per version and recipient), the row ID
-- is the email's Message-ID, and a send whose outcome is unclear is never retried
-- automatically: a person checks the mailbox's Sent folder.

-- ---------------------------------------------------------------------------
-- Deliveries
-- ---------------------------------------------------------------------------

create table public.deliveries (
  id               uuid primary key default gen_random_uuid(),
  proposal_id      uuid not null references public.proposals (id),
  version_id       uuid not null references public.proposal_versions (id),
  recipient_email  text not null check (recipient_email = lower(recipient_email) and char_length(recipient_email) <= 320),
  state            text not null default 'sending'
                     check (state in ('sending', 'accepted_by_provider', 'failed', 'delivery_not_confirmed', 'bounced')),
  attempt          integer not null default 1 check (attempt between 1 and 20),
  is_test          boolean not null,
  subject          text not null,
  pdf_sha256       text not null check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  message_id       text not null,
  smtp_response    text not null default '' check (char_length(smtp_response) <= 1000),
  error            text not null default '' check (char_length(error) <= 1000),
  created_by       uuid not null references public.profiles (id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  accepted_at      timestamptz,
  unique (version_id, recipient_email)
);
create index deliveries_proposal_idx on public.deliveries (proposal_id, created_at desc);
create index deliveries_state_idx on public.deliveries (state, updated_at);

-- Allowed moves. Status never goes backwards; 'failed' (nothing was accepted) may be tried again.
create or replace function public.protect_delivery()
returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Delivery records cannot be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (new.id, new.proposal_id, new.version_id, new.recipient_email, new.created_by, new.created_at)
     is distinct from (old.id, old.proposal_id, old.version_id, old.recipient_email, old.created_by, old.created_at) then
    raise exception 'A delivery record cannot be moved to another version or recipient' using errcode = 'insufficient_privilege';
  end if;
  if not ((old.state = 'sending' and new.state in ('accepted_by_provider', 'failed', 'delivery_not_confirmed'))
          or (old.state = 'failed' and new.state = 'sending' and new.attempt = old.attempt + 1)
          or (old.state = 'delivery_not_confirmed' and new.state in ('accepted_by_provider', 'failed'))
          or (old.state = 'accepted_by_provider' and new.state = 'bounced')) then
    raise exception 'A delivery cannot go from % to %', old.state, new.state using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

create trigger deliveries_protect
  before update or delete on public.deliveries
  for each row execute function public.protect_delivery();
create trigger deliveries_no_truncate
  before truncate on public.deliveries
  for each statement execute function public.prevent_mutation();

alter table public.deliveries enable row level security;
create policy deliveries_select on public.deliveries
  for select to authenticated using (public.can_view_proposal(proposal_id));
revoke all on public.deliveries from anon;
revoke insert, update, delete, truncate on public.deliveries from authenticated;
grant select on public.deliveries to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Start a send: every check again, then the record, in one transaction.
-- Refusals are returned (not raised) so that their log entry is kept.
-- ---------------------------------------------------------------------------

create or replace function public.start_delivery(p_version_id uuid, p_pdf_sha256 text, p_message_domain text)
returns table (ok boolean, reason text, message text, delivery_id uuid, already boolean,
               attempt integer, is_test boolean, subject text, message_id text)
language plpgsql security definer set search_path = '' as $$
declare
  v public.proposal_versions;
  p public.proposals;
  d public.deliveries;
  v_recipient text;
  v_intake_email text;
  v_test_mode jsonb := coalesce(public.setting('test_mode'), '{}'::jsonb);
  v_is_test boolean;
  v_subject text;
  v_reason text;
  v_message text;
  v_id uuid;
  v_attempt integer;
  v_msgid text;
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(p_message_domain, '') !~ '^[a-z0-9.-]+\.[a-z]{2,}$' then
    raise exception 'Invalid message domain' using errcode = '22023';
  end if;

  select * into v from public.proposal_versions pv where pv.id = p_version_id;
  if not found or not public.can_view_proposal(v.proposal_id) then
    perform public.log_event('delivery.refused', 'Send refused: version not found or no access',
      jsonb_build_object('version_id', p_version_id, 'reason', 'not_found'), case when found then v.proposal_id end);
    return query select false, 'not_found'::text, 'Version not found.'::text,
      null::uuid, false, null::integer, null::boolean, null::text, null::text;
    return;
  end if;
  select * into p from public.proposals pr where pr.id = v.proposal_id for update;
  v_recipient := lower(btrim(v.recipient_email));

  -- The same send asked for twice (double click, refresh): return the first one.
  select * into d from public.deliveries dl
   where dl.version_id = v.id and dl.recipient_email = v_recipient for update;
  if found and d.state <> 'failed'
     and ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager')) then
    return query select true, 'already'::text, null::text, d.id, true, d.attempt, d.is_test, d.subject, d.message_id;
    return;
  end if;

  select coalesce(i.client_email, '') into v_intake_email from public.proposal_intakes i where i.proposal_id = p.id;
  v_is_test := coalesce((v_test_mode ->> 'enabled')::boolean, true) or p.is_test;

  v_reason := case
    when not ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager')) then 'role'
    when v.state = 'superseded' then 'superseded'
    when v.state <> 'approved' then 'not_approved'
    when p.status <> 'approved' then 'state'
    when not exists (select 1 from public.approvals a
                      where a.version_id = v.id and a.decision = 'approved' and a.pdf_sha256 = v.pdf_sha256) then 'no_approval'
    when coalesce(p_pdf_sha256, '') <> v.pdf_sha256 then 'file_changed'
    when v.valid_until < public.business_today() then 'expired'
    when lower(btrim(v_intake_email)) <> v_recipient then 'recipient_changed'
    when v_recipient !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then 'bad_recipient'
    when v_is_test and not (coalesce(v_test_mode -> 'allowlist', '[]'::jsonb) ? v_recipient) then 'not_allowed'
    else null end;

  if v_reason is not null then
    v_message := case v_reason
      when 'role' then 'Only the salesperson who owns this proposal or a manager can send it.'
      when 'superseded' then 'This version was replaced by a newer one. Send the latest approved version.'
      when 'not_approved' then format('Version %s is %s, not approved. Only an approved version can be sent.', v.number, replace(v.state, '_', ' '))
      when 'state' then format('The proposal is %s, so this version can’t be sent now. Reload the page.', replace(p.status, '_', ' '))
      when 'no_approval' then 'No approval was found for this exact file. It needs approval before sending.'
      when 'file_changed' then 'The file shown on the confirmation screen is not the approved file. Reload the page and check again.'
      when 'expired' then format('The price validity ended on %s. Reopen, resubmit with new dates and get it approved again.', to_char(v.valid_until, 'FMDD Mon YYYY'))
      when 'recipient_changed' then 'The client email in the intake no longer matches the approved email. The new address needs a new approval.'
      when 'bad_recipient' then 'The approved recipient address is not a valid email address.'
      when 'not_allowed' then 'Test mode is on (or this is a test proposal): email can only go to addresses on the allow-list in Admin → Settings.'
    end;
    perform public.log_event('delivery.refused',
      format('Send of version %s of %s refused: %s', v.number, p.reference, v_message),
      jsonb_build_object('version_id', v.id, 'number', v.number, 'reason', v_reason, 'recipient', v_recipient,
                         'version_state', v.state, 'proposal_status', p.status, 'test', v_is_test),
      p.id);
    return query select false, v_reason, v_message, null::uuid, false, null::integer, v_is_test, null::text, null::text;
    return;
  end if;

  v_subject := case when v_is_test then '[TEST] ' else '' end || v.email_subject;

  if d.id is null then
    v_id := gen_random_uuid();
    v_attempt := 1;
    v_msgid := format('<%s.%s@%s>', v_id, v_attempt, p_message_domain);
    insert into public.deliveries (id, proposal_id, version_id, recipient_email, attempt, is_test, subject,
                                   pdf_sha256, message_id, created_by)
    values (v_id, p.id, v.id, v_recipient, v_attempt, v_is_test, v_subject, v.pdf_sha256, v_msgid, auth.uid());
  else
    v_id := d.id;
    v_attempt := d.attempt + 1;
    v_msgid := format('<%s.%s@%s>', v_id, v_attempt, p_message_domain);
    update public.deliveries
       set state = 'sending', attempt = v_attempt, is_test = v_is_test, subject = v_subject, message_id = v_msgid,
           smtp_response = '', error = '', updated_at = now()
     where id = v_id;
  end if;

  update public.proposals set status = 'sending', updated_at = now() where id = p.id;
  perform public.log_event('delivery.started',
    format('Sending version %s of %s to %s%s', v.number, p.reference, v_recipient,
           case when v_is_test then ' (test mode)' else '' end || case when v_attempt > 1 then format(' — attempt %s', v_attempt) else '' end),
    jsonb_build_object('delivery_id', v_id, 'version_id', v.id, 'number', v.number, 'recipient', v_recipient,
                       'attempt', v_attempt, 'test', v_is_test, 'pdf_sha256', v.pdf_sha256, 'message_id', v_msgid),
    p.id);

  return query select true, 'started'::text, null::text, v_id, false, v_attempt, v_is_test, v_subject, v_msgid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Record the SMTP outcome (server only).
--   accepted       the mail server took the message
--   failed         refused before it was accepted (connection, sign-in, recipient): safe to try again
--   not_confirmed  failed during or after hand-over: a person checks the Sent folder
-- ---------------------------------------------------------------------------

create or replace function public.finish_delivery(p_delivery_id uuid, p_outcome text, p_smtp_response text, p_error text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.deliveries;
  v public.proposal_versions;
  p public.proposals;
  v_state text;
  v_status text;
begin
  if p_outcome not in ('accepted', 'failed', 'not_confirmed') then
    raise exception 'Unknown outcome' using errcode = '22023';
  end if;
  select * into d from public.deliveries where id = p_delivery_id for update;
  if not found then
    raise exception 'Delivery not found' using errcode = '22023';
  end if;
  if d.state <> 'sending' then
    raise exception 'This delivery is % and is not waiting for an outcome', d.state using errcode = 'PX409';
  end if;
  select * into v from public.proposal_versions where id = d.version_id;
  select * into p from public.proposals where id = d.proposal_id for update;

  v_state := case p_outcome when 'accepted' then 'accepted_by_provider' when 'failed' then 'failed' else 'delivery_not_confirmed' end;
  v_status := case p_outcome when 'accepted' then 'accepted_by_provider' when 'failed' then 'approved' else 'delivery_not_confirmed' end;

  update public.deliveries
     set state = v_state,
         smtp_response = left(coalesce(p_smtp_response, ''), 1000),
         error = left(coalesce(p_error, ''), 1000),
         accepted_at = case when p_outcome = 'accepted' then now() end,
         updated_at = now()
   where id = d.id;
  if p.status = 'sending' then
    update public.proposals set status = v_status, updated_at = now() where id = p.id;
  end if;

  perform public.log_event(
    case p_outcome when 'accepted' then 'delivery.accepted' when 'failed' then 'delivery.failed' else 'delivery.not_confirmed' end,
    case p_outcome
      when 'accepted' then format('Version %s of %s accepted by the mail server for %s%s', v.number, p.reference, d.recipient_email,
                                  case when d.is_test then ' (test mode)' else '' end)
      when 'failed' then format('Sending version %s of %s failed before the mail server accepted it; nothing was sent', v.number, p.reference)
      else format('Sending version %s of %s could not be confirmed; check the Sent folder before sending again', v.number, p.reference)
    end,
    jsonb_build_object('delivery_id', d.id, 'version_id', v.id, 'number', v.number, 'recipient', d.recipient_email,
                       'attempt', d.attempt, 'sent_by', d.created_by, 'message_id', d.message_id,
                       'smtp_response', left(coalesce(p_smtp_response, ''), 300), 'error', left(coalesce(p_error, ''), 300)),
    p.id);
  return v_state;
end;
$$;

-- ---------------------------------------------------------------------------
-- Test mode: on/off and the allow-list (admin only, every change logged)
-- ---------------------------------------------------------------------------

create or replace function public.admin_set_test_mode(p_enabled boolean, p_allowlist text[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_list text[];
  v_new jsonb;
  e text;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change test mode' using errcode = 'insufficient_privilege';
  end if;
  if p_enabled is null then
    raise exception 'Say whether test mode is on or off' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_list
    from (select lower(btrim(a)) as x from unnest(coalesce(p_allowlist, '{}')) a) s
   where x <> '';
  if cardinality(v_list) > 20 then
    raise exception 'The allow-list holds at most 20 addresses' using errcode = '22023';
  end if;
  foreach e in array v_list loop
    if char_length(e) > 320 or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception '"%" is not a valid email address', e using errcode = '22023';
    end if;
  end loop;

  select value into v_old from public.app_settings where key = 'test_mode' for update;
  v_new := jsonb_build_object('enabled', p_enabled, 'allowlist', to_jsonb(v_list));
  if v_old = v_new then
    return v_new;
  end if;
  update public.app_settings set value = v_new, updated_by = auth.uid(), updated_at = now() where key = 'test_mode';

  perform public.log_event('settings.test_mode',
    case
      when coalesce((v_old ->> 'enabled')::boolean, true) and not p_enabled then 'Test mode turned OFF: email can go to any approved recipient'
      when not coalesce((v_old ->> 'enabled')::boolean, true) and p_enabled then 'Test mode turned on'
      else format('Test-mode allow-list changed (%s addresses)', cardinality(v_list))
    end,
    jsonb_build_object('before', v_old, 'after', v_new));
  return v_new;
end;
$$;

-- The allow-list holds staff addresses: only admins read the full setting.
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (public.is_active_user()
         and (key <> 'rate_card' or public.has_role('manager'))
         and (key <> 'test_mode' or public.has_role('admin')));

-- Whether sending is limited to the allow-list (anyone signed in may know this).
create or replace function public.test_mode_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((public.setting('test_mode') ->> 'enabled')::boolean, true)
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.protect_delivery() from public, anon, authenticated;
revoke all on function public.start_delivery(uuid, text, text) from public, anon;
grant execute on function public.start_delivery(uuid, text, text) to authenticated;
revoke all on function public.finish_delivery(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_delivery(uuid, text, text, text) to service_role;
revoke all on function public.admin_set_test_mode(boolean, text[]) from public, anon;
grant execute on function public.admin_set_test_mode(boolean, text[]) to authenticated;
revoke all on function public.test_mode_enabled() from public, anon;
grant execute on function public.test_mode_enabled() to authenticated, service_role;
