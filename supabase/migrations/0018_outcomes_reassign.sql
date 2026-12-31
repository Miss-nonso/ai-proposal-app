-- Checkpoint 3.2: outcomes, follow-up and reassignment (DECISIONS rows 30–33).
--
-- * The sales outcome (Won / Lost / No response) and the follow-up date live in their own
--   columns on proposals, apart from the delivery status, so the send history is unchanged.
-- * Every change goes through a function here that checks role and state and logs in the
--   same transaction. Changing an outcome logs the previous values.
-- * Follow-up reminders run in the 5-minute scheduled checks (step 5).
-- * Managers reassign one proposal or all of a salesperson's proposals. Frozen versions are
--   never touched.

alter table public.proposals
  add column outcome                text check (outcome in ('won', 'lost', 'no_response')),
  add column outcome_reason         text,
  add column outcome_note           text not null default '' check (char_length(outcome_note) <= 1000),
  add column outcome_at             timestamptz,
  add column outcome_by             uuid references public.profiles (id),
  add column follow_up_on           date,
  add column follow_up_reminded_on  date,
  add column follow_up_escalated_on date,
  add constraint proposals_outcome_reason_check check (
    (outcome is null and outcome_reason is null)
    or (outcome = 'won' and outcome_reason is null)
    or (outcome = 'lost' and outcome_reason in ('price', 'timing', 'other_supplier', 'no_budget', 'scope_changed', 'other'))
    or (outcome = 'no_response' and outcome_reason in ('went_quiet', 'contact_left', 'other'))),
  add constraint proposals_follow_up_check check (follow_up_on is null or outcome is null or outcome = 'no_response');

create index proposals_follow_up_idx on public.proposals (follow_up_on) where follow_up_on is not null;

-- Labels used in log summaries (the app has the same list).
create or replace function public.outcome_reason_label(p_reason text)
returns text language sql immutable set search_path = '' as $$
  select case p_reason
    when 'price' then 'price'
    when 'timing' then 'timing'
    when 'other_supplier' then 'chose another supplier'
    when 'no_budget' then 'no budget'
    when 'scope_changed' then 'scope changed'
    when 'went_quiet' then 'went quiet'
    when 'contact_left' then 'contact left'
    when 'other' then 'other'
    else coalesce(p_reason, '')
  end
$$;

-- ---------------------------------------------------------------------------
-- Outcome
-- ---------------------------------------------------------------------------

create or replace function public.set_outcome(p_proposal_id uuid, p_outcome text, p_reason text, p_note text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note text := btrim(coalesce(p_note, ''));
  v_label text;
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or not public.can_view_proposal(p_proposal_id) then
    raise exception 'Proposal not found' using errcode = 'insufficient_privilege';
  end if;
  if not ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager')) then
    raise exception 'Only the salesperson who owns this proposal or a manager can record the outcome' using errcode = 'insufficient_privilege';
  end if;
  if p.status not in ('accepted_by_provider', 'delivered') then
    raise exception 'Only a sent proposal can get an outcome. Reload the page.' using errcode = 'PX409';
  end if;
  if p_outcome is null or p_outcome not in ('won', 'lost', 'no_response') then
    raise exception 'Choose Won, Lost or No response.' using errcode = '22023';
  end if;
  if p_outcome = 'won' then
    v_reason := null;
  elsif p_outcome = 'lost' and (v_reason is null or v_reason not in ('price', 'timing', 'other_supplier', 'no_budget', 'scope_changed', 'other')) then
    raise exception 'Choose why it was lost.' using errcode = '22023';
  elsif p_outcome = 'no_response' and (v_reason is null or v_reason not in ('went_quiet', 'contact_left', 'other')) then
    raise exception 'Choose why there was no response.' using errcode = '22023';
  end if;
  if char_length(v_note) > 1000 then
    raise exception 'The note is too long (1,000 characters at most).' using errcode = '22023';
  end if;
  if v_reason = 'other' and char_length(v_note) < 3 then
    raise exception 'Say what the other reason was in the note.' using errcode = '22023';
  end if;
  if p.outcome is not distinct from p_outcome and p.outcome_reason is not distinct from v_reason and p.outcome_note = v_note then
    raise exception 'Nothing changed.' using errcode = '22023';
  end if;

  update public.proposals
     set outcome = p_outcome, outcome_reason = v_reason, outcome_note = v_note,
         outcome_at = now(), outcome_by = auth.uid(),
         -- Won or Lost ends the follow-up.
         follow_up_on = case when p_outcome = 'no_response' then follow_up_on end,
         follow_up_reminded_on = case when p_outcome = 'no_response' then follow_up_reminded_on end,
         follow_up_escalated_on = case when p_outcome = 'no_response' then follow_up_escalated_on end,
         updated_at = now()
   where id = p.id;

  v_label := case p_outcome when 'won' then 'Won' when 'lost' then 'Lost' else 'No response' end
             || case when v_reason is not null then format(' (%s)', public.outcome_reason_label(v_reason)) else '' end;
  perform public.log_event(
    case when p.outcome is null then 'proposal.outcome_set' else 'proposal.outcome_changed' end,
    case when p.outcome is null then format('%s marked %s', p.reference, v_label)
         else format('%s outcome changed from %s to %s', p.reference,
                     case p.outcome when 'won' then 'Won' when 'lost' then 'Lost' else 'No response' end
                     || case when p.outcome_reason is not null then format(' (%s)', public.outcome_reason_label(p.outcome_reason)) else '' end,
                     v_label) end,
    jsonb_build_object('outcome', p_outcome, 'reason', v_reason, 'note', v_note,
                       'previous', case when p.outcome is null then null else jsonb_build_object(
                         'outcome', p.outcome, 'reason', p.outcome_reason, 'note', p.outcome_note,
                         'at', p.outcome_at, 'by', p.outcome_by) end,
                       'follow_up_cleared', p_outcome <> 'no_response' and p.follow_up_on is not null,
                       'follow_up_was', p.follow_up_on),
    p.id);
  return p_outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- Follow-up date (null clears it)
-- ---------------------------------------------------------------------------

create or replace function public.set_follow_up(p_proposal_id uuid, p_date date)
returns date
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_today date := public.business_today();
begin
  if not public.is_active_user() then
    raise exception 'Account is disabled or has no profile' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or not public.can_view_proposal(p_proposal_id) then
    raise exception 'Proposal not found' using errcode = 'insufficient_privilege';
  end if;
  if not ((p.owner_id = auth.uid() and public.has_role('salesperson')) or public.has_role('manager')) then
    raise exception 'Only the salesperson who owns this proposal or a manager can set the follow-up date' using errcode = 'insufficient_privilege';
  end if;
  if p.status not in ('accepted_by_provider', 'delivered') then
    raise exception 'Only a sent proposal can have a follow-up date. Reload the page.' using errcode = 'PX409';
  end if;
  if p.outcome in ('won', 'lost') then
    raise exception 'This proposal is marked %; change the outcome to No response first.',
      case p.outcome when 'won' then 'Won' else 'Lost' end using errcode = 'PX409';
  end if;
  if p_date is not null and (p_date < v_today or p_date > v_today + 365) then
    raise exception 'Choose a date from today to a year ahead.' using errcode = '22023';
  end if;
  if p.follow_up_on is not distinct from p_date then
    raise exception 'Nothing changed.' using errcode = '22023';
  end if;

  update public.proposals
     set follow_up_on = p_date, follow_up_reminded_on = null, follow_up_escalated_on = null, updated_at = now()
   where id = p.id;

  perform public.log_event(
    case when p_date is null then 'proposal.follow_up_cleared' else 'proposal.follow_up_set' end,
    case when p_date is null then format('Follow-up date for %s cleared', p.reference)
         else format('Follow-up for %s set to %s', p.reference, to_char(p_date, 'FMDD Mon YYYY')) end,
    jsonb_build_object('follow_up_on', p_date, 'previous', p.follow_up_on),
    p.id);
  return p_date;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reassignment (managers)
-- ---------------------------------------------------------------------------

-- Moves one locked proposal; the caller has checked the manager and the target.
create or replace function public.move_proposal_owner(p public.proposals, p_to uuid, p_note text, p_bulk boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_from_name text;
  v_to_name text;
begin
  select full_name into v_from_name from public.profiles where id = p.owner_id;
  select full_name into v_to_name from public.profiles where id = p_to;
  update public.proposals set owner_id = p_to, updated_at = now() where id = p.id;
  perform public.log_event('proposal.reassigned',
    format('%s reassigned from %s to %s', p.reference, coalesce(v_from_name, 'unknown'), coalesce(v_to_name, 'unknown')),
    jsonb_build_object('from', p.owner_id, 'to', p_to, 'status', p.status, 'note', p_note, 'bulk', p_bulk),
    p.id);
  if p_to is distinct from auth.uid() then
    insert into public.alerts (user_id, kind, proposal_id, title, body)
    values (p_to, 'proposal.reassigned', p.id,
            left(format('%s is now yours', p.reference), 300),
            left(format('A manager reassigned %s%s to you from %s.%s', p.reference,
                        case when p.company_name <> '' then format(' (%s)', p.company_name) else '' end,
                        coalesce(v_from_name, 'another salesperson'),
                        case when p_note <> '' then format(' Note: %s', p_note) else '' end), 2000));
  end if;
end;
$$;
revoke all on function public.move_proposal_owner(public.proposals, uuid, text, boolean) from public, anon, authenticated;

create or replace function public.check_reassign_target(p_to uuid)
returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where id = p_to and is_active and 'salesperson' = any (roles)) then
    raise exception 'Choose an active salesperson to receive the proposals.' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.check_reassign_target(uuid) from public, anon, authenticated;

create or replace function public.reassign_proposal(p_proposal_id uuid, p_to uuid, p_note text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if not public.has_role('manager') or not public.is_active_user() then
    raise exception 'Only a manager can reassign proposals' using errcode = 'insufficient_privilege';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most).' using errcode = '22023';
  end if;
  perform public.check_reassign_target(p_to);
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found then
    raise exception 'Proposal not found' using errcode = 'insufficient_privilege';
  end if;
  if p.owner_id = p_to then
    raise exception 'This proposal already belongs to that salesperson.' using errcode = '22023';
  end if;
  if p.status in ('sending', 'delivery_not_confirmed') then
    raise exception 'A send of this proposal is in progress or unconfirmed. Resolve it before reassigning.' using errcode = 'PX409';
  end if;
  perform public.move_proposal_owner(p, p_to, v_note, false);
  return p.id;
end;
$$;

create or replace function public.reassign_all_proposals(p_from uuid, p_to uuid, p_note text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_note text := btrim(coalesce(p_note, ''));
  v_moved integer := 0;
  v_skipped integer := 0;
begin
  if not public.has_role('manager') or not public.is_active_user() then
    raise exception 'Only a manager can reassign proposals' using errcode = 'insufficient_privilege';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most).' using errcode = '22023';
  end if;
  if p_from is null or p_from = p_to then
    raise exception 'Choose two different people.' using errcode = '22023';
  end if;
  perform public.check_reassign_target(p_to);
  for p in select * from public.proposals where owner_id = p_from order by created_at for update loop
    if p.status in ('sending', 'delivery_not_confirmed') then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    perform public.move_proposal_owner(p, p_to, v_note, true);
    v_moved := v_moved + 1;
  end loop;
  if v_moved = 0 and v_skipped = 0 then
    raise exception 'That person has no proposals to reassign.' using errcode = '22023';
  end if;
  perform public.log_event('proposals.reassigned_all',
    format('%s proposal%s reassigned from %s to %s%s', v_moved, case when v_moved = 1 then '' else 's' end,
           coalesce((select full_name from public.profiles where id = p_from), 'unknown'),
           coalesce((select full_name from public.profiles where id = p_to), 'unknown'),
           case when v_skipped > 0 then format('; %s skipped (send in progress or unconfirmed)', v_skipped) else '' end),
    jsonb_build_object('from', p_from, 'to', p_to, 'moved', v_moved, 'skipped', v_skipped, 'note', v_note));
  return jsonb_build_object('moved', v_moved, 'skipped', v_skipped);
end;
$$;

-- ---------------------------------------------------------------------------
-- Register rows: adds the outcome and follow-up date (shape change: drop and recreate)
-- ---------------------------------------------------------------------------

drop function public.register_rows(integer);
create function public.register_rows(p_limit integer default 500)
returns table (
  id uuid,
  reference text,
  company_name text,
  status text,
  is_test boolean,
  owner_id uuid,
  created_at timestamptz,
  updated_at timestamptz,
  pricing_type text,
  items jsonb,
  latest_version jsonb,
  outcome text,
  outcome_reason text,
  follow_up_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    p.id,
    p.reference,
    p.company_name,
    p.status,
    p.is_test,
    p.owner_id,
    p.created_at,
    p.updated_at,
    i.pricing_type,
    coalesce(
      (select jsonb_agg(jsonb_build_object(
                'kind', li.kind,
                'description', li.description,
                'quantity_centi', li.quantity_centi,
                'unit', li.unit,
                'unit_price_cents', li.unit_price_cents,
                'unit_price_max_cents', li.unit_price_max_cents,
                'billing', li.billing,
                'is_optional', li.is_optional) order by li.position)
         from public.proposal_line_items li
        where li.proposal_id = p.id),
      '[]'::jsonb),
    (select jsonb_build_object('number', v.number, 'state', v.state, 'submitted_at', v.created_at, 'totals', v.totals)
       from public.proposal_versions v
      where v.proposal_id = p.id
      order by v.number desc
      limit 1),
    p.outcome,
    p.outcome_reason,
    p.follow_up_on
  from public.proposals p
  left join public.proposal_intakes i on i.proposal_id = p.id
  order by p.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 500), 500))
$$;

-- ---------------------------------------------------------------------------
-- Scheduled checks: 0015's version plus step 5 (follow-up reminders)
-- ---------------------------------------------------------------------------

create or replace function public.run_scheduled_checks()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_cfg jsonb := coalesce(public.setting('approval_reminders'), '{}'::jsonb);
  v_self boolean := coalesce((public.setting('self_approval') ->> 'enabled')::boolean, false);
  v_first integer := coalesce((v_cfg ->> 'first_after_hours')::integer, 24);
  v_repeat integer := coalesce((v_cfg ->> 'repeat_every_hours')::integer, 24);
  v_backup_days integer := coalesce((v_cfg ->> 'backup_after_days')::integer, 2);
  v_approver uuid := nullif(v_cfg ->> 'approver_id', '')::uuid;
  v_backup uuid := nullif(v_cfg ->> 'backup_approver_id', '')::uuid;
  v_today date := public.business_today();
  v_stuck integer := 0;
  v_expired integer := 0;
  v_reminded integer := 0;
  v_stale integer := 0;
  v_followups integer := 0;
  v_escalated integer := 0;
  v_local_time time := (now() at time zone public.business_timezone())::time;
  v_people uuid[];
  v_hours integer;
  v_n integer;
begin
  if auth.uid() is not null then
    raise exception 'Scheduled checks run only from the scheduler or the server' using errcode = 'insufficient_privilege';
  end if;

  -- 1. Sends with no outcome after 10 minutes: the outcome is unknown, never resent.
  for r in
    select d.*, v.number, p.reference, p.status as p_status
      from public.deliveries d
      join public.proposal_versions v on v.id = d.version_id
      join public.proposals p on p.id = d.proposal_id
     where d.state = 'sending' and d.updated_at < now() - interval '10 minutes'
     for update of d, p skip locked
  loop
    update public.deliveries
       set state = 'delivery_not_confirmed', error = 'No outcome was recorded within 10 minutes (stuck send)', updated_at = now()
     where id = r.id;
    if r.p_status = 'sending' then
      update public.proposals set status = 'delivery_not_confirmed', updated_at = now() where id = r.proposal_id;
    end if;
    perform public.log_event('delivery.not_confirmed',
      format('Sending version %s of %s had no outcome after 10 minutes; check the Sent folder before sending again', r.number, r.reference),
      jsonb_build_object('delivery_id', r.id, 'version_id', r.version_id, 'number', r.number, 'recipient', r.recipient_email,
                         'attempt', r.attempt, 'message_id', r.message_id, 'reason', 'stuck', 'started', r.updated_at),
      r.proposal_id);
    v_stuck := v_stuck + 1;
  end loop;

  -- 2. Approved but unsent past the price validity: expired (the send is already refused).
  for r in
    select p.id, p.reference, v.id as version_id, v.number, v.valid_until
      from public.proposals p
      join public.proposal_versions v on v.proposal_id = p.id and v.state = 'approved'
     where p.status = 'approved' and v.valid_until < v_today
     for update of p skip locked
  loop
    update public.proposals set status = 'expired', updated_at = now() where id = r.id;
    perform public.log_event('proposal.expired',
      format('%s expired: version %s was approved but not sent before its validity ended (%s)',
             r.reference, r.number, to_char(r.valid_until, 'FMDD Mon YYYY')),
      jsonb_build_object('version_id', r.version_id, 'number', r.number, 'valid_until', r.valid_until),
      r.id);
    perform public.add_proposal_alert('proposal.expired', r.id,
      format('%s v%s expired before it was sent', r.reference, r.number),
      format('The price validity ended on %s. The salesperson reopens it and submits a new version with new dates.',
             to_char(r.valid_until, 'FMDD Mon YYYY')));
    v_expired := v_expired + 1;
  end loop;

  -- 3. Approval reminders.
  if coalesce((v_cfg ->> 'enabled')::boolean, true) then
    for r in
      select v.id, v.number, v.created_at, v.created_by, p.id as proposal_id, p.reference, p.owner_id, p.company_name
        from public.proposal_versions v
        join public.proposals p on p.id = v.proposal_id
       where v.state = 'in_review' and p.status = 'awaiting_approval'
         and v.created_at <= now() - make_interval(hours => v_first)
         and not exists (select 1 from public.alerts a
                          where a.kind = 'approval.reminder' and a.proposal_id = p.id
                            and a.created_at > v.created_at
                            and a.created_at > now() - make_interval(hours => v_repeat))
    loop
      -- Who can approve this one: the named approver, or every manager; never the person
      -- who prepared it unless self-approval is on. The backup joins after the set number of days.
      select coalesce(array_agg(pr.id), '{}') into v_people
        from public.profiles pr
       where pr.is_active
         and ('manager' = any (pr.roles) or 'admin' = any (pr.roles))
         and (v_self or (pr.id <> r.owner_id and pr.id <> r.created_by))
         and (case when v_approver is null then true
                   else pr.id = v_approver
                        or (pr.id = v_backup and r.created_at <= now() - make_interval(days => v_backup_days)) end
              -- If the named approver can't act (disabled or prepared it), everyone who can is reminded.
              or (v_approver is not null and not exists (
                    select 1 from public.profiles x
                     where x.id = v_approver and x.is_active
                       and (v_self or (x.id <> r.owner_id and x.id <> r.created_by)))));
      if cardinality(v_people) = 0 then
        continue;
      end if;
      v_hours := floor(extract(epoch from now() - r.created_at) / 3600);
      insert into public.alerts (user_id, kind, proposal_id, title, body)
      select u, 'approval.reminder', r.proposal_id,
             format('%s v%s has waited %s for approval', r.reference, r.number,
                    case when v_hours >= 48 then format('%s days', v_hours / 24)
                         when v_hours = 1 then '1 hour'
                         else format('%s hours', v_hours) end),
             format('Version %s of %s (%s) was submitted %s and is still waiting for a decision.',
                    r.number, r.reference, coalesce(nullif(r.company_name, ''), 'no client name yet'),
                    to_char(r.created_at at time zone public.business_timezone(), 'FMDD Mon YYYY HH24:MI'))
        from unnest(v_people) u;
      get diagnostics v_n = row_count;
      perform public.log_event('approval.reminder',
        format('Approval reminder for version %s of %s sent to %s %s', r.number, r.reference, v_n,
               case when v_n = 1 then 'person' else 'people' end),
        jsonb_build_object('version_id', r.id, 'number', r.number, 'recipients', to_jsonb(v_people), 'hours_waiting', v_hours),
        r.proposal_id);
      v_reminded := v_reminded + 1;
    end loop;
  end if;

  -- 5. Follow-up reminders (DECISIONS row 33): the owner at 09:00 business time on the date
  --    (managers instead if the owner's account is disabled); managers 3 days later if nothing changed.
  for r in
    select p.id, p.reference, p.company_name, p.owner_id, p.follow_up_on, p.outcome,
           coalesce(o.is_active, false) as owner_active
      from public.proposals p
      left join public.profiles o on o.id = p.owner_id
     where p.follow_up_on is not null
       and p.status in ('accepted_by_provider', 'delivered')
       and (p.outcome is null or p.outcome = 'no_response')
       and p.follow_up_reminded_on is distinct from p.follow_up_on
       and (p.follow_up_on < v_today or (p.follow_up_on = v_today and v_local_time >= time '09:00'))
     for update of p skip locked
  loop
    if r.owner_active then
      v_people := array[r.owner_id];
    else
      select coalesce(array_agg(pr.id), '{}') into v_people
        from public.profiles pr
       where pr.is_active and ('manager' = any (pr.roles) or 'admin' = any (pr.roles));
    end if;
    insert into public.alerts (user_id, kind, proposal_id, title, body)
    select u, 'follow_up.due', r.id,
           left(format('%s: follow up with %s%s', r.reference, coalesce(nullif(r.company_name, ''), 'the client'),
                       case when r.follow_up_on = v_today then ' today' else format(' (due %s)', to_char(r.follow_up_on, 'FMDD Mon')) end), 300),
           left(format('The follow-up date for %s is %s.%s Record the outcome, or set a new follow-up date.',
                       r.reference, to_char(r.follow_up_on, 'FMDD Mon YYYY'),
                       case when r.owner_active then '' else ' The owner''s account is disabled, so managers are alerted; reassign it if needed.' end), 2000)
      from unnest(v_people) u;
    get diagnostics v_n = row_count;
    update public.proposals
       set follow_up_reminded_on = r.follow_up_on,
           follow_up_escalated_on = case when r.owner_active then follow_up_escalated_on else r.follow_up_on end
     where id = r.id;
    perform public.log_event('follow_up.reminder',
      format('Follow-up reminder for %s (due %s) sent to %s %s', r.reference, to_char(r.follow_up_on, 'FMDD Mon YYYY'), v_n,
             case when v_n = 1 then 'person' else 'people' end),
      jsonb_build_object('follow_up_on', r.follow_up_on, 'recipients', to_jsonb(v_people), 'owner_active', r.owner_active),
      r.id);
    v_followups := v_followups + 1;
  end loop;

  for r in
    select p.id, p.reference, p.company_name, p.owner_id, p.follow_up_on,
           (select full_name from public.profiles where id = p.owner_id) as owner_name
      from public.proposals p
     where p.follow_up_on is not null
       and p.status in ('accepted_by_provider', 'delivered')
       and (p.outcome is null or p.outcome = 'no_response')
       and p.follow_up_reminded_on = p.follow_up_on
       and p.follow_up_escalated_on is distinct from p.follow_up_on
       and p.follow_up_on <= v_today - 3
     for update of p skip locked
  loop
    select coalesce(array_agg(pr.id), '{}') into v_people
      from public.profiles pr
     where pr.is_active and ('manager' = any (pr.roles) or 'admin' = any (pr.roles)) and pr.id <> r.owner_id;
    insert into public.alerts (user_id, kind, proposal_id, title, body)
    select u, 'follow_up.overdue', r.id,
           left(format('%s: follow-up overdue since %s', r.reference, to_char(r.follow_up_on, 'FMDD Mon')), 300),
           left(format('%s (%s, owner %s) was due for a follow-up on %s. No outcome or new date has been recorded since.',
                       r.reference, coalesce(nullif(r.company_name, ''), 'no client name'), coalesce(r.owner_name, 'unknown'),
                       to_char(r.follow_up_on, 'FMDD Mon YYYY')), 2000)
      from unnest(v_people) u;
    get diagnostics v_n = row_count;
    update public.proposals set follow_up_escalated_on = r.follow_up_on where id = r.id;
    perform public.log_event('follow_up.escalated',
      format('Follow-up for %s overdue since %s; %s %s alerted', r.reference, to_char(r.follow_up_on, 'FMDD Mon YYYY'), v_n,
             case when v_n = 1 then 'manager' else 'managers' end),
      jsonb_build_object('follow_up_on', r.follow_up_on, 'recipients', to_jsonb(v_people)),
      r.id);
    v_escalated := v_escalated + 1;
  end loop;

  -- 4. Alert emails claimed but never finished: the outcome is unknown, not retried.
  update public.alerts
     set email_state = 'failed', email_done_at = now(), email_error = 'No outcome within 10 minutes; not retried'
   where email_state = 'sending' and email_claimed_at < now() - interval '10 minutes';
  get diagnostics v_stale = row_count;

  return jsonb_build_object('stuck_sends', v_stuck, 'expired', v_expired, 'reminders', v_reminded,
                            'stale_alert_emails', v_stale,
                            'follow_up_reminders', v_followups, 'follow_up_escalations', v_escalated,
                            'pending_alert_emails', (select count(*) from public.alerts where email_state = 'pending'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.outcome_reason_label(text) from public, anon;
grant execute on function public.outcome_reason_label(text) to authenticated, service_role;
revoke all on function public.set_outcome(uuid, text, text, text) from public, anon;
grant execute on function public.set_outcome(uuid, text, text, text) to authenticated;
revoke all on function public.set_follow_up(uuid, date) from public, anon;
grant execute on function public.set_follow_up(uuid, date) to authenticated;
revoke all on function public.reassign_proposal(uuid, uuid, text) from public, anon;
grant execute on function public.reassign_proposal(uuid, uuid, text) to authenticated;
revoke all on function public.reassign_all_proposals(uuid, uuid, text) from public, anon;
grant execute on function public.reassign_all_proposals(uuid, uuid, text) to authenticated;
revoke all on function public.register_rows(integer) from public, anon;
grant execute on function public.register_rows(integer) to authenticated;
revoke all on function public.run_scheduled_checks() from public, anon, authenticated;
grant execute on function public.run_scheduled_checks() to service_role;
