-- Checkpoint 4.3: metrics against the baseline, and a date filter on the register.
--
-- * version_effort: the optional "about how long did this take?" answer, one per version, recorded only by the person
--   who submitted it, within a day of submitting. Logged. Deleted with its version (permanent deletion cascades).
-- * metrics_facts(from, to): managers and admins. One row per non-test proposal created or first sent in the period
--   (business time zone), with no client name, email or amount: only dates, counts, the outcome and the time answers.
--   Removed proposals are returned with removed = true so the page counts them apart from every measure.
-- * register_rows gains first_sent_at (the first time the mail server accepted a send) for the "sent between" filter.
-- * Setting 'baseline': the owner's numbers from before the app (admin only, validated, logged like every setting).

-- ---------------------------------------------------------------------------
-- 1. Time spent per version
-- ---------------------------------------------------------------------------

create table public.version_effort (
  id           uuid primary key default gen_random_uuid(),
  version_id   uuid not null unique references public.proposal_versions (id) on delete cascade,
  proposal_id  uuid not null references public.proposals (id) on delete cascade,
  minutes      integer not null check (minutes between 5 and 12000),
  recorded_by  uuid not null references public.profiles (id),
  recorded_at  timestamptz not null default now()
);
create index version_effort_proposal_idx on public.version_effort (proposal_id);

alter table public.version_effort enable row level security;
create policy version_effort_select on public.version_effort
  for select to authenticated
  using (public.can_view_proposal(proposal_id));
revoke all on public.version_effort from anon;
revoke insert, update, delete, truncate on public.version_effort from authenticated;
grant select on public.version_effort to authenticated;
grant all on public.version_effort to service_role;

create or replace function public.record_version_effort(p_version_id uuid, p_minutes integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v record;
begin
  if not public.is_active_user() then
    raise exception 'Your account has no access' using errcode = 'insufficient_privilege';
  end if;
  select pv.id, pv.number, pv.created_by, pv.created_at, pv.proposal_id into v
    from public.proposal_versions pv
   where pv.id = p_version_id;
  if not found or not public.can_view_proposal(v.proposal_id) then
    raise exception 'Version not found' using errcode = 'insufficient_privilege';
  end if;
  if v.created_by is distinct from auth.uid() then
    raise exception 'Only the person who submitted this version can record its time' using errcode = 'insufficient_privilege';
  end if;
  if v.created_at < now() - interval '1 day' then
    raise exception 'The time can only be recorded within a day of submitting' using errcode = '22023';
  end if;
  if p_minutes is null or p_minutes < 5 or p_minutes > 12000 then
    raise exception 'Enter between 5 minutes and 200 hours' using errcode = '22023';
  end if;
  begin
    insert into public.version_effort (version_id, proposal_id, minutes, recorded_by)
    values (v.id, v.proposal_id, p_minutes, auth.uid());
  exception when unique_violation then
    raise exception 'The time for this version is already recorded' using errcode = 'PX409';
  end;
  perform public.log_event('version.effort_recorded',
    format('About %s hours recorded for version %s', trim(to_char(p_minutes / 60.0, 'FM9990.0')), v.number),
    jsonb_build_object('version_id', v.id, 'minutes', p_minutes),
    v.proposal_id);
end;
$$;
revoke all on function public.record_version_effort(uuid, integer) from public, anon;
grant execute on function public.record_version_effort(uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Facts for the metrics page (no names, emails or amounts)
-- ---------------------------------------------------------------------------

create or replace function public.metrics_facts(p_from date, p_to date)
returns table (
  proposal_id         uuid,
  created_on          date,
  call_date           date,
  first_sent_on       date,
  versions_before_send integer,
  outcome             text,
  effort_minutes      integer,
  removed             boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text := public.business_timezone();
begin
  if not public.is_active_user() or not public.has_role('manager') then
    raise exception 'Only managers and admins can see metrics' using errcode = 'insufficient_privilege';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 800 then
    raise exception 'Choose a period of up to about two years' using errcode = '22023';
  end if;
  return query
  with first_send as (
    select distinct on (d.proposal_id) d.proposal_id, d.accepted_at, pv.number
      from public.deliveries d
      join public.proposal_versions pv on pv.id = d.version_id
     where d.accepted_at is not null
     order by d.proposal_id, d.accepted_at
  ), base as (
    select p.id, p.status, p.removed_at, p.purged_at, p.outcome,
           (p.created_at at time zone v_tz)::date as created_on,
           i.call_date,
           (fs.accepted_at at time zone v_tz)::date as first_sent_on,
           fs.number as sent_number
      from public.proposals p
      left join public.proposal_intakes i on i.proposal_id = p.id
      left join first_send fs on fs.proposal_id = p.id
     where not p.is_test
  )
  select b.id,
         b.created_on,
         b.call_date,
         b.first_sent_on,
         case when b.sent_number is null then null
              else (select count(*)::integer from public.proposal_versions v2
                     where v2.proposal_id = b.id and v2.number < b.sent_number and v2.readdressed_from is null) end,
         b.outcome,
         (select sum(e.minutes)::integer
            from public.version_effort e
            join public.proposal_versions v3 on v3.id = e.version_id
           where e.proposal_id = b.id and (b.sent_number is null or v3.number <= b.sent_number)),
         (b.status = 'removed' or b.removed_at is not null or b.purged_at is not null)
    from base b
   where b.created_on between p_from and p_to
      or b.first_sent_on between p_from and p_to;
end;
$$;
revoke all on function public.metrics_facts(date, date) from public, anon;
grant execute on function public.metrics_facts(date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Register: when each proposal was first sent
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
  follow_up_on date,
  first_sent_at timestamptz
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
    p.follow_up_on,
    (select min(d.accepted_at) from public.deliveries d where d.proposal_id = p.id)
  from public.proposals p
  left join public.proposal_intakes i on i.proposal_id = p.id
  order by p.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 500), 500))
$$;
revoke all on function public.register_rows(integer) from public, anon;
grant execute on function public.register_rows(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Baseline setting (0014's validate_setting plus the 'baseline' key)
-- ---------------------------------------------------------------------------

insert into public.app_settings (key, value)
values ('baseline', '{"hours_per_proposal": null, "correction_rounds": null, "days_call_to_send": null,
                      "proposals_per_month": null, "win_rate_pct": null, "note": ""}'::jsonb)
on conflict (key) do nothing;

create or replace function public.validate_setting(p_key text, v jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare f text; k text; v_max integer;
begin
  if p_key = 'baseline' then
    if jsonb_typeof(v) <> 'object' then
      raise exception 'The baseline must be a set of numbers' using errcode = '22023';
    end if;
    for k in select jsonb_object_keys(v) loop
      if k not in ('hours_per_proposal', 'correction_rounds', 'days_call_to_send', 'proposals_per_month', 'win_rate_pct', 'note') then
        raise exception 'Unknown baseline field %', k using errcode = '22023';
      end if;
    end loop;
    foreach f in array array['hours_per_proposal', 'correction_rounds', 'days_call_to_send', 'proposals_per_month', 'win_rate_pct'] loop
      if jsonb_typeof(v -> f) is null or jsonb_typeof(v -> f) = 'null' then
        continue;
      end if;
      v_max := case when f = 'win_rate_pct' then 100 else 10000 end;
      if jsonb_typeof(v -> f) <> 'number' or (v ->> f)::numeric < 0 or (v ->> f)::numeric > v_max then
        raise exception 'The % must be a number from 0 to %', replace(f, '_', ' '), v_max using errcode = '22023';
      end if;
    end loop;
    if jsonb_typeof(v -> 'note') is not null and (jsonb_typeof(v -> 'note') <> 'string' or char_length(v ->> 'note') > 300) then
      raise exception 'The note must be text of up to 300 characters' using errcode = '22023';
    end if;
    return;
  end if;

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
