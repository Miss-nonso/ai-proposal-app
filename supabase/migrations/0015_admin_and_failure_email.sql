-- Checkpoint 2.4: failure switch for email after hand-over, and the admin page.
--
-- * New failure-switch target "email_unconfirmed": the email really goes out but
--   the app does not record the outcome (as if the server died after hand-over).
--   The send stays "sending" until the 5-minute check marks it "not confirmed"
--   and alerts people; a manager then resolves it from the Sent folder.
-- * Admins can mark an error resolved and send a failed alert email again.
-- * Reminder wording: "1 hour", not "1 hours".

create or replace function public.admin_set_failure_switch(p_targets text[], p_minutes integer default 15)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed constant text[] := array['ai', 'pdf', 'approval', 'logging', 'email', 'email_unconfirmed', 'webhook'];
  v_value jsonb;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can change the failure switch'
      using errcode = 'insufficient_privilege';
  end if;
  if p_targets is null or not (p_targets <@ v_allowed) then
    raise exception 'Unknown failure target';
  end if;
  if 'email' = any (p_targets) and 'email_unconfirmed' = any (p_targets) then
    raise exception 'Choose either "email fails" or "email fails after hand-over", not both' using errcode = '22023';
  end if;
  if p_minutes < 1 or p_minutes > 15 then
    raise exception 'The failure switch can be on for 1 to 15 minutes';
  end if;

  v_value := jsonb_build_object(
    'targets', to_jsonb(p_targets),
    'expires_at', case when cardinality(p_targets) = 0 then null
                       else to_jsonb(now() + make_interval(mins => p_minutes)) end
  );

  -- Log first, while the switch is still in its previous state, so that
  -- turning on "logging" failures does not block its own audit entry.
  insert into public.events (actor_id, event_type, summary, details)
  values (
    auth.uid(),
    'admin.failure_switch',
    case when cardinality(p_targets) = 0 then 'Failure switch turned off'
         else 'Failure switch turned on: ' || array_to_string(p_targets, ', ') end,
    v_value
  );

  update public.app_settings
     set value = v_value, updated_by = auth.uid(), updated_at = now()
   where key = 'failure_switch';

  return v_value;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin: mark an error resolved; send a failed alert email again
-- ---------------------------------------------------------------------------

create or replace function public.admin_resolve_error(p_reference text)
returns void
language plpgsql security definer set search_path = '' as $$
declare e public.errors;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can resolve errors' using errcode = 'insufficient_privilege';
  end if;
  select * into e from public.errors where reference = p_reference for update;
  if not found then
    raise exception 'Error not found' using errcode = '22023';
  end if;
  if e.resolved_at is not null then
    raise exception 'This error is already marked resolved' using errcode = 'PX409';
  end if;
  update public.errors set resolved_at = now(), resolved_by = auth.uid() where reference = p_reference;
  perform public.log_event('admin.error_resolved', format('Error %s (%s) marked resolved', e.reference, e.area),
    jsonb_build_object('reference', e.reference, 'area', e.area));
end;
$$;

create or replace function public.protect_alert()
returns trigger language plpgsql as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'Alerts cannot be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (to_jsonb(new) - array['read_at', 'email_state', 'email_claimed_at', 'email_done_at', 'email_error'])
     is distinct from (to_jsonb(old) - array['read_at', 'email_state', 'email_claimed_at', 'email_done_at', 'email_error']) then
    raise exception 'An alert cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  if new.email_state is distinct from old.email_state
     and not ((old.email_state = 'pending' and new.email_state in ('sending', 'skipped'))
              or (old.email_state = 'sending' and new.email_state in ('sent', 'failed', 'skipped'))
              -- Only an admin, on purpose (admin_retry_alert_email), sends a failed one again.
              or (old.email_state = 'failed' and new.email_state = 'pending'
                  and coalesce(current_setting('app.alert_retry', true), '') = 'on')) then
    raise exception 'An alert email cannot go from % to %', old.email_state, new.email_state using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

create or replace function public.admin_retry_alert_email(p_alert_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare a public.alerts;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can send an alert email again' using errcode = 'insufficient_privilege';
  end if;
  select * into a from public.alerts where id = p_alert_id for update;
  if not found or a.email_state <> 'failed' then
    raise exception 'Only an alert email that was not sent can be sent again. Reload the page.' using errcode = 'PX409';
  end if;
  perform set_config('app.alert_retry', 'on', true);
  update public.alerts set email_state = 'pending', email_claimed_at = null, email_done_at = null, email_error = ''
   where id = a.id;
  perform set_config('app.alert_retry', 'off', true);
  perform public.log_event('admin.alert_email_retry', format('Alert email sent again: %s', a.title),
    jsonb_build_object('alert_id', a.id, 'kind', a.kind, 'user_id', a.user_id, 'previous_error', a.email_error),
    a.proposal_id);
end;
$$;

-- Failed alert emails, for the admin page (all users).
create or replace function public.admin_failed_alert_emails(p_limit integer default 50)
returns table (id uuid, created_at timestamptz, kind text, title text, recipient text, email_error text, proposal_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can see this' using errcode = 'insufficient_privilege';
  end if;
  return query
    select a.id, a.created_at, a.kind, a.title, pr.full_name, a.email_error, a.proposal_id
      from public.alerts a join public.profiles pr on pr.id = a.user_id
     where a.email_state = 'failed'
     order by a.created_at desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;

-- ---------------------------------------------------------------------------
-- Scheduled checks (same as 0014; reminder wording fixed)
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

  -- 4. Alert emails claimed but never finished: the outcome is unknown, not retried.
  update public.alerts
     set email_state = 'failed', email_done_at = now(), email_error = 'No outcome within 10 minutes; not retried'
   where email_state = 'sending' and email_claimed_at < now() - interval '10 minutes';
  get diagnostics v_stale = row_count;

  return jsonb_build_object('stuck_sends', v_stuck, 'expired', v_expired, 'reminders', v_reminded,
                            'stale_alert_emails', v_stale,
                            'pending_alert_emails', (select count(*) from public.alerts where email_state = 'pending'));
end;
$$;


-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.admin_resolve_error(text) from public, anon;
grant execute on function public.admin_resolve_error(text) to authenticated;
revoke all on function public.admin_retry_alert_email(uuid) from public, anon;
grant execute on function public.admin_retry_alert_email(uuid) to authenticated;
revoke all on function public.admin_failed_alert_emails(integer) from public, anon;
grant execute on function public.admin_failed_alert_emails(integer) to authenticated;
revoke all on function public.run_scheduled_checks() from public, anon, authenticated;
grant execute on function public.run_scheduled_checks() to service_role;
