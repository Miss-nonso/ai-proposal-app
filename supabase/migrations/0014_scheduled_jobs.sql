-- Checkpoint 2.3: scheduled jobs and alerts.
--
-- Vercel Hobby cron runs at most once a day, so the frequent checks run inside
-- the database (pg_cron, every 5 minutes):
--   * sends stuck in "sending" for 10+ minutes become "not confirmed" (+ alert),
--   * approved-but-unsent proposals past their validity become "expired" (+ alert),
--   * approval reminders (after N hours, then every M hours; the backup approver
--     is added after D days).
-- Alerts are emailed by the app (SMTP lives there): when alert emails are
-- waiting, the database calls a protected app endpoint with pg_net. The app URL
-- and the shared secret live in Supabase Vault, never in this repository.
-- A daily Vercel cron runs the same checks as a fallback.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Approval reminder settings (admin Settings; validated; changes logged)
-- ---------------------------------------------------------------------------

insert into public.app_settings (key, value)
values ('approval_reminders',
        '{"enabled": true, "first_after_hours": 24, "repeat_every_hours": 24, "backup_after_days": 2,
          "approver_id": null, "backup_approver_id": null}'::jsonb)
on conflict (key) do nothing;

alter function public.validate_setting(text, jsonb) rename to validate_setting_base;

create or replace function public.validate_setting(p_key text, v jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare f text;
begin
  if p_key <> 'approval_reminders' then
    perform public.validate_setting_base(p_key, v);
    return;
  end if;
  if jsonb_typeof(v -> 'enabled') <> 'boolean' then
    raise exception 'enabled must be true or false' using errcode = '22023';
  end if;
  perform public.check_int(v, 'first_after_hours', 1, 336);
  perform public.check_int(v, 'repeat_every_hours', 1, 336);
  perform public.check_int(v, 'backup_after_days', 1, 30);
  foreach f in array array['approver_id', 'backup_approver_id'] loop
    if jsonb_typeof(v -> f) = 'null' then
      continue;
    end if;
    if jsonb_typeof(v -> f) <> 'string' or (v ->> f) !~ '^[0-9a-f-]{36}$'
       or not exists (select 1 from public.profiles p
                       where p.id = (v ->> f)::uuid and p.is_active
                         and ('manager' = any (p.roles) or 'admin' = any (p.roles))) then
      raise exception 'The % must be an active manager', replace(f, '_id', '') using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(v -> 'approver_id') = 'string' and v ->> 'approver_id' = v ->> 'backup_approver_id' then
    raise exception 'The backup approver must be a different person' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.validate_setting_base(text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Alert emails: claimed by the app, outcome recorded. Never retried when unclear.
-- ---------------------------------------------------------------------------

alter table public.alerts drop constraint alerts_email_state_check;
alter table public.alerts
  add constraint alerts_email_state_check check (email_state in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  add column email_claimed_at timestamptz,
  add column email_done_at    timestamptz,
  add column email_error      text not null default '' check (char_length(email_error) <= 500);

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
              or (old.email_state = 'sending' and new.email_state in ('sent', 'failed', 'skipped'))) then
    raise exception 'An alert email cannot go from % to %', old.email_state, new.email_state using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

-- Alerts raised before alert emails existed are not emailed now.
update public.alerts set email_state = 'skipped', email_error = 'Raised before alert emails were switched on'
 where email_state = 'pending';

-- The app (service role) claims up to p_limit waiting alert emails.
create or replace function public.claim_alert_emails(p_limit integer)
returns table (id uuid, kind text, title text, body text, created_at timestamptz, proposal_id uuid,
               reference text, recipient_email text, recipient_name text)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select a.id from public.alerts a
     where a.email_state = 'pending'
     order by a.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked
  ), claimed as (
    update public.alerts a set email_state = 'sending', email_claimed_at = now()
      from picked where a.id = picked.id
    returning a.*
  )
  select c.id, c.kind, c.title, c.body, c.created_at, c.proposal_id, p.reference, pr.email, pr.full_name
    from claimed c
    join public.profiles pr on pr.id = c.user_id
    left join public.proposals p on p.id = c.proposal_id
   order by c.created_at;
end;
$$;

create or replace function public.finish_alert_email(p_alert_id uuid, p_outcome text, p_error text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome not in ('sent', 'failed', 'skipped') then
    raise exception 'Unknown outcome' using errcode = '22023';
  end if;
  update public.alerts
     set email_state = p_outcome, email_done_at = now(), email_error = left(coalesce(p_error, ''), 500)
   where id = p_alert_id and email_state = 'sending';
  if not found then
    raise exception 'This alert email is not being sent' using errcode = 'PX409';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- An expired approved proposal can be reopened to resubmit with new dates.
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
          or (v.state = 'approved' and p.status in ('approved', 'accepted_by_provider', 'bounced', 'expired'))) then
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
      when p.status = 'expired' then format('Expired version %s of %s reopened to resubmit with new dates', v.number, p.reference)
      else format('Approved version %s of %s reopened for changes; its approval no longer applies', v.number, p.reference)
    end,
    jsonb_build_object('version_id', v.id, 'number', v.number, 'previous_state', v.state, 'proposal_status_before', p.status),
    p.id);
  return v_new;
end;
$$;

-- ---------------------------------------------------------------------------
-- The scheduled checks (pg_cron every 5 minutes; also the daily Vercel cron)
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
                    case when v_hours >= 48 then format('%s days', v_hours / 24) else format('%s hours', v_hours) end),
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

-- pg_cron entry point: run the checks, then ask the app to send waiting alert emails.
-- The app URL and secret come from Vault (names: app_base_url, cron_secret).
create or replace function public.cron_tick()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_url text;
  v_secret text;
  v_request bigint;
begin
  v_result := public.run_scheduled_checks();
  if (v_result ->> 'pending_alert_emails')::integer > 0 then
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'app_base_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'cron_secret';
    if v_url is null or v_secret is null then
      return v_result || '{"email_call": "not configured"}'::jsonb;
    end if;
    select net.http_post(
             url := rtrim(v_url, '/') || '/api/cron/alerts',
             headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'Content-Type', 'application/json'),
             body := '{}'::jsonb,
             timeout_milliseconds := 60000)
      into v_request;
    v_result := v_result || jsonb_build_object('email_call', v_request);
  end if;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants and schedule
-- ---------------------------------------------------------------------------

revoke all on function public.claim_alert_emails(integer) from public, anon, authenticated;
grant execute on function public.claim_alert_emails(integer) to service_role;
revoke all on function public.finish_alert_email(uuid, text, text) from public, anon, authenticated;
grant execute on function public.finish_alert_email(uuid, text, text) to service_role;
revoke all on function public.run_scheduled_checks() from public, anon, authenticated;
grant execute on function public.run_scheduled_checks() to service_role;
revoke all on function public.cron_tick() from public, anon, authenticated, service_role;
revoke all on function public.withdraw_version(uuid) from public, anon;
grant execute on function public.withdraw_version(uuid) to authenticated;

select cron.schedule('proposal-scheduled-checks', '*/5 * * * *', 'select public.cron_tick()');
