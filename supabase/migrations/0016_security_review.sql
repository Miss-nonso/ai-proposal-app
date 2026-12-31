-- Stage 2 security review fixes.
--
-- * Lock order: finish_delivery, record_bounce and resolve_delivery lock the proposal
--   before the delivery, as start_delivery does, so concurrent requests can't deadlock.
-- * readdress_version checks the corrected address with the same strict rule as the
--   intake (no commas, semicolons, quotes or angle brackets).
-- Function bodies are otherwise unchanged from 0012/0013.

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
  -- Lock order: proposal first, then delivery (as start_delivery does), so two requests can't deadlock.
  perform 1 from public.proposals where id = (select proposal_id from public.deliveries where id = p_delivery_id) for update;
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
  -- Lock order: proposal first, then delivery (as start_delivery does), so two requests can't deadlock.
  perform 1 from public.proposals where id = (select proposal_id from public.deliveries where id = p_delivery_id) for update;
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
  -- Lock order: proposal first, then delivery (as start_delivery does), so two requests can't deadlock.
  perform 1 from public.proposals where id = (select proposal_id from public.deliveries where id = p_delivery_id) for update;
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

-- Hygiene: the new-user trigger function is never called directly.
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
