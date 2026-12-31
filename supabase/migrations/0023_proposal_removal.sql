-- Checkpoint 4.2: removal requests, 30-day restore, permanent deletion (DECISIONS 41–43).
--
-- * Anyone who can see a proposal asks for its removal with a reason; an admin approves or refuses (or removes
--   directly, with a reason). Requests and decisions alert the owner and the admins.
-- * Removed = status 'removed': hidden from everyone (can_view_proposal), so every list, export and child table
--   hides it through row-level security; every status-checked action (edit, submit, approve, send) refuses it.
--   A version in review is withdrawn and an approved, unsent version loses its approval (as when it is withdrawn
--   or reopened); open private links are revoked. Refused while a send is in progress or unconfirmed.
-- * An admin restores it within 30 days (to its earlier status, or to Draft when a review or approval was cancelled).
-- * After 30 days the daily job deletes its files (app code, Storage API) and then calls purge_removed_proposal, which
--   deletes every row about it except a stub in public.proposals (ID, reference, removal details). The event log is
--   untouched (DECISIONS 43) and still points at the stub; reference numbers are never reused.
-- * The append-only guards allow a delete only inside the purge: the row must belong to a proposal that is removed,
--   past its 30 days, not yet purged, and named in the transaction-local setting app.purge_proposal.

-- ---------------------------------------------------------------------------
-- 1. Columns and status
-- ---------------------------------------------------------------------------

alter table public.proposals drop constraint proposals_status_check;
alter table public.proposals add constraint proposals_status_check check (status in (
  'needs_information', 'draft', 'awaiting_approval', 'changes_requested',
  'approved', 'sending', 'accepted_by_provider', 'delivered',
  'bounced', 'delivery_not_confirmed', 'expired', 'superseded', 'archived', 'removed'));

alter table public.proposals
  add column removal_requested_at   timestamptz,
  add column removal_requested_by   uuid references public.profiles (id),
  add column removal_request_reason text check (char_length(removal_request_reason) between 3 and 500),
  add column removed_at             timestamptz,
  add column removed_by             uuid references public.profiles (id),
  add column removal_reason         text check (char_length(removal_reason) between 3 and 500),
  add column removed_status         text,
  add column purge_after            timestamptz,
  add column purged_at              timestamptz;

alter table public.proposals add constraint proposals_removal_check check (
  ((status = 'removed') = (removed_at is not null))
  and ((removed_at is null) = (purge_after is null))
  and ((removed_at is null) = (removed_status is null))
  and (purged_at is null or status = 'removed')
  and ((removal_requested_at is null) = (removal_requested_by is null))
  and ((removal_requested_at is null) = (removal_request_reason is null)));

create index proposals_removal_requested_idx on public.proposals (removal_requested_at) where removal_requested_at is not null;
create index proposals_purge_idx on public.proposals (purge_after) where status = 'removed' and purged_at is null;

-- Removed proposals are hidden from everyone, admins included (they use admin_removed_proposals()).
create or replace function public.can_view_proposal(p_proposal_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.proposals pr
    where pr.id = p_proposal_id
      and pr.status <> 'removed'
      and (
        (pr.owner_id = auth.uid() and public.is_active_user())
        or public.has_role('manager')
      )
  )
$$;

-- ---------------------------------------------------------------------------
-- 2. The append-only guards allow deletes inside the purge only
-- ---------------------------------------------------------------------------

create or replace function public.purge_in_progress(p_proposal_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_proposal_id is not null
     and coalesce(current_setting('app.purge_proposal', true), '') = p_proposal_id::text
     and exists (select 1 from public.proposals
                  where id = p_proposal_id and status = 'removed' and purged_at is null and purge_after <= now())
$$;

create or replace function public.prevent_mutation()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress((to_jsonb(old) ->> 'proposal_id')::uuid) then
      return old;
    end if;
  end if;
  raise exception '% rows are append-only; % is not allowed', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

create or replace function public.prevent_history_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress((select d.proposal_id from public.drafts d where d.id = old.draft_id)) then
      return old;
    end if;
  end if;
  raise exception 'Section history is append-only' using errcode = 'insufficient_privilege';
end;
$$;

create or replace function public.protect_link_visit()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress((select l.proposal_id from public.proposal_links l where l.id = old.link_id)) then
      return old;
    end if;
  end if;
  raise exception 'Link visits cannot be changed or deleted' using errcode = 'insufficient_privilege';
end;
$$;

create or replace function public.protect_alert()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress(old.proposal_id) then
      return old;
    end if;
  end if;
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

create or replace function public.protect_delivery()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress(old.proposal_id) then
      return old;
    end if;
  end if;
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

create or replace function public.protect_link()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress(old.proposal_id) then
      return old;
    end if;
  end if;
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

create or replace function public.protect_version()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if public.purge_in_progress(old.proposal_id) then
      return old;
    end if;
  end if;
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

revoke all on function public.purge_in_progress(uuid) from public, anon;
-- Read-only; called by the guards whichever role is deleting.
grant execute on function public.purge_in_progress(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Requests and decisions
-- ---------------------------------------------------------------------------

create or replace function public.removal_text(p_text text, p_what text)
returns text language plpgsql immutable set search_path = '' as $$
declare v text := btrim(coalesce(p_text, ''));
begin
  if char_length(v) < 3 or char_length(v) > 500 then
    raise exception '% must be 3 to 500 characters', p_what using errcode = '22023';
  end if;
  return v;
end;
$$;

create or replace function public.request_proposal_removal(p_proposal_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_reason text := public.removal_text(p_reason, 'The reason');
begin
  if not public.is_active_user() or not public.can_view_proposal(p_proposal_id) then
    raise exception 'Only someone who can see this proposal can ask for its removal' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if p.removal_requested_at is not null then
    raise exception 'A removal request for this proposal is already waiting for an admin. Reload the page.' using errcode = 'PX409';
  end if;
  update public.proposals
     set removal_requested_at = now(), removal_requested_by = auth.uid(), removal_request_reason = v_reason
   where id = p.id;
  perform public.log_event('proposal.removal_requested', format('Removal of %s requested: %s', p.reference, v_reason),
    jsonb_build_object('reason', v_reason, 'status', p.status), p.id);
  perform public.add_proposal_alert('proposal.removal_requested', p.id,
    format('Removal requested: %s', p.reference),
    format('Reason: %s An admin approves or refuses it on the Admin → Removals page.', v_reason));
end;
$$;

create or replace function public.cancel_proposal_removal_request(p_proposal_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare p public.proposals;
begin
  if not public.is_active_user() or not public.can_view_proposal(p_proposal_id) then
    raise exception 'Only the person who asked can cancel the request' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if p.removal_requested_at is null then
    raise exception 'There is no removal request to cancel. Reload the page.' using errcode = 'PX409';
  end if;
  if p.removal_requested_by <> auth.uid() then
    raise exception 'Only the person who asked can cancel the request' using errcode = 'insufficient_privilege';
  end if;
  update public.proposals set removal_requested_at = null, removal_requested_by = null, removal_request_reason = null
   where id = p.id;
  perform public.log_event('proposal.removal_request_cancelled', format('Removal request for %s cancelled', p.reference),
    jsonb_build_object('reason', p.removal_request_reason), p.id);
end;
$$;

-- Removes a locked proposal. Callers check that the user is an admin.
create or replace function public.remove_proposal_row(p_proposal_id uuid, p_reason text, p_note text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_restore text;
  v_versions integer := 0;
  v_links integer;
begin
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or p.status = 'removed' then
    raise exception 'This proposal is already removed. Reload the page.' using errcode = 'PX409';
  end if;
  if p.status in ('sending', 'delivery_not_confirmed') then
    raise exception 'A send is in progress or unconfirmed. Resolve it first, then remove the proposal.' using errcode = 'PX409';
  end if;
  v_restore := p.status;
  if p.status = 'awaiting_approval' then
    update public.proposal_versions set state = 'withdrawn', closed_at = now(), closed_by = auth.uid()
     where proposal_id = p.id and state = 'in_review';
    get diagnostics v_versions = row_count;
    v_restore := 'draft';
  elsif p.status = 'approved' then
    update public.proposal_versions set state = 'superseded', closed_at = now(), closed_by = auth.uid()
     where proposal_id = p.id and state = 'approved';
    get diagnostics v_versions = row_count;
    v_restore := 'draft';
  end if;
  update public.proposal_links set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'manual'
   where proposal_id = p.id and revoked_at is null;
  get diagnostics v_links = row_count;

  update public.proposals
     set status = 'removed', removed_status = v_restore, removed_at = now(), removed_by = auth.uid(),
         removal_reason = p_reason, purge_after = now() + interval '30 days', updated_at = now()
   where id = p.id;

  perform public.log_event('proposal.removed',
    format('%s removed: %s', p.reference, p_reason),
    jsonb_build_object('reason', p_reason, 'note', nullif(p_note, ''), 'requested_by', p.removal_requested_by,
                       'status_before', p.status, 'restores_to', v_restore, 'versions_closed', v_versions,
                       'links_revoked', v_links, 'deleted_after', now() + interval '30 days'),
    p.id);
  perform public.add_proposal_alert('proposal.removed', p.id,
    format('Removed: %s', p.reference),
    format('Reason: %s It is hidden everywhere. An admin can restore it until %s; after that it is deleted permanently.',
           p_reason, to_char((now() + interval '30 days') at time zone public.business_timezone(), 'DD Mon YYYY')));
end;
$$;

create or replace function public.admin_decide_proposal_removal(p_proposal_id uuid, p_approve boolean, p_note text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_note text;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can decide on a removal request' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or p.status = 'removed' or p.removal_requested_at is null then
    raise exception 'There is no removal request waiting for this proposal. Reload the page.' using errcode = 'PX409';
  end if;
  if coalesce(p_approve, false) then
    perform public.remove_proposal_row(p.id, p.removal_request_reason, btrim(coalesce(p_note, '')));
  else
    v_note := public.removal_text(p_note, 'The reason for refusing');
    update public.proposals set removal_requested_at = null, removal_requested_by = null, removal_request_reason = null
     where id = p.id;
    perform public.log_event('proposal.removal_refused', format('Removal of %s refused: %s', p.reference, v_note),
      jsonb_build_object('request_reason', p.removal_request_reason, 'requested_by', p.removal_requested_by, 'note', v_note), p.id);
    perform public.add_proposal_alert('proposal.removal_refused', p.id,
      format('Removal refused: %s', p.reference), format('Admin’s reason: %s', v_note));
  end if;
end;
$$;

create or replace function public.admin_remove_proposal(p_proposal_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_reason text := public.removal_text(p_reason, 'The reason');
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can remove a proposal' using errcode = 'insufficient_privilege';
  end if;
  perform public.remove_proposal_row(p_proposal_id, v_reason, '');
end;
$$;

create or replace function public.admin_restore_proposal(p_proposal_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare p public.proposals;
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can restore a proposal' using errcode = 'insufficient_privilege';
  end if;
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or p.status <> 'removed' or p.purged_at is not null then
    raise exception 'This proposal is not waiting in Removed. Reload the page.' using errcode = 'PX409';
  end if;
  if p.purge_after <= now() then
    raise exception 'The 30 days have passed; this proposal is being deleted and can’t be restored.' using errcode = 'PX409';
  end if;
  update public.proposals
     set status = p.removed_status, removed_status = null, removed_at = null, removed_by = null, removal_reason = null,
         purge_after = null, removal_requested_at = null, removal_requested_by = null, removal_request_reason = null,
         updated_at = now()
   where id = p.id;
  perform public.log_event('proposal.restored', format('%s restored', p.reference),
    jsonb_build_object('status', p.removed_status, 'removed_at', p.removed_at, 'removal_reason', p.removal_reason), p.id);
  perform public.add_proposal_alert('proposal.restored', p.id, format('Restored: %s', p.reference),
    'It is back in the register. Its private link stays off; send a new version if the client needs one.');
  return p.removed_status;
end;
$$;

-- The Removed list (admins only): waiting ones, and those deleted in the last 90 days.
create or replace function public.admin_removed_proposals()
returns table (
  id uuid, reference text, company_name text, is_test boolean, owner_name text,
  removed_at timestamptz, removed_by_name text, removal_reason text, requested_by_name text,
  restores_to text, purge_after timestamptz, purged_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can see removed proposals' using errcode = 'insufficient_privilege';
  end if;
  return query
    select p.id, p.reference, p.company_name, p.is_test, o.full_name, p.removed_at, rb.full_name, p.removal_reason,
           q.full_name, p.removed_status, p.purge_after, p.purged_at
      from public.proposals p
      join public.profiles o on o.id = p.owner_id
      left join public.profiles rb on rb.id = p.removed_by
      left join public.profiles q on q.id = p.removal_requested_by
     where p.status = 'removed' and (p.purged_at is null or p.purged_at > now() - interval '90 days')
     order by p.purged_at nulls first, p.purge_after;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Permanent deletion (daily job, server only)
-- ---------------------------------------------------------------------------

-- Proposals past their 30 days, with every stored file to delete first.
create or replace function public.purge_due_proposals()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'reference', p.reference,
           'files', (
             select coalesce(jsonb_agg(distinct f), '[]'::jsonb) from (
               select jsonb_build_object('bucket', 'proposal-files', 'path', a.storage_path) f
                 from public.attachments a where a.proposal_id = p.id and a.storage_path is not null
               union
               select jsonb_build_object('bucket', 'proposal-versions', 'path', v.pdf_path)
                 from public.proposal_versions v where v.proposal_id = p.id and v.pdf_path is not null
               union
               select jsonb_build_object('bucket', 'proposal-versions', 'path', b.pdf_path)
                 from public.version_builds b where b.proposal_id = p.id and b.pdf_path is not null
             ) x)
         ) order by p.purge_after), '[]'::jsonb)
    from public.proposals p
   where p.status = 'removed' and p.purged_at is null and p.purge_after <= now()
$$;

create or replace function public.purge_removed_proposal(p_proposal_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p public.proposals;
  v_counts jsonb := '{}'::jsonb;
  v_n integer;
begin
  select * into p from public.proposals where id = p_proposal_id for update;
  if not found or p.status <> 'removed' or p.purged_at is not null or p.purge_after > now() then
    raise exception 'This proposal is not due for permanent deletion' using errcode = 'PX409';
  end if;
  perform set_config('app.purge_proposal', p.id::text, true);

  delete from public.link_visits where link_id in (select l.id from public.proposal_links l where l.proposal_id = p.id);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('link_visits', v_n);
  delete from public.proposal_links where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('links', v_n);
  delete from public.deliveries where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('deliveries', v_n);
  delete from public.approvals where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('approvals', v_n);
  delete from public.alerts where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('alerts', v_n);
  delete from public.draft_section_history where draft_id in (select d.id from public.drafts d where d.proposal_id = p.id);
  delete from public.section_runs where draft_id in (select d.id from public.drafts d where d.proposal_id = p.id);
  delete from public.drafts where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('drafts', v_n);
  delete from public.intake_fill_runs where proposal_id = p.id;
  delete from public.intake_analyses where proposal_id = p.id;
  delete from public.ai_runs where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('ai_runs', v_n);
  delete from public.version_builds where proposal_id = p.id;
  delete from public.proposal_versions where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('versions', v_n);
  delete from public.attachments where proposal_id = p.id;
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('files', v_n);
  delete from public.proposal_line_items where proposal_id = p.id;
  delete from public.proposal_intakes where proposal_id = p.id;

  -- The stub keeps the ID, reference, removal details and the outcome (for win rates); client details and notes go.
  update public.proposals
     set company_name = '', company_key = '', outcome_note = '', follow_up_on = null,
         purged_at = now(), updated_at = now()
   where id = p.id;
  perform set_config('app.purge_proposal', '', true);

  perform public.log_event('proposal.deleted_permanently',
    format('%s deleted permanently (removed %s days earlier)', p.reference, (current_date - (p.removed_at at time zone 'UTC')::date)),
    v_counts || jsonb_build_object('removed_at', p.removed_at, 'removal_reason', p.removal_reason), p.id);
  return v_counts;
end;
$$;

-- Reassigning all of someone's proposals skips removed ones (hidden from everyone).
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
  -- Removed proposals stay with their owner (4.2); an admin reassigns one after restoring it.
  for p in select * from public.proposals where owner_id = p_from and status <> 'removed' order by created_at for update loop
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
-- 5. Grants
-- ---------------------------------------------------------------------------

revoke all on function public.removal_text(text, text) from public, anon, authenticated;
revoke all on function public.remove_proposal_row(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.request_proposal_removal(uuid, text) from public, anon;
grant execute on function public.request_proposal_removal(uuid, text) to authenticated;
revoke all on function public.cancel_proposal_removal_request(uuid) from public, anon;
grant execute on function public.cancel_proposal_removal_request(uuid) to authenticated;
revoke all on function public.admin_decide_proposal_removal(uuid, boolean, text) from public, anon;
grant execute on function public.admin_decide_proposal_removal(uuid, boolean, text) to authenticated;
revoke all on function public.admin_remove_proposal(uuid, text) from public, anon;
grant execute on function public.admin_remove_proposal(uuid, text) to authenticated;
revoke all on function public.admin_restore_proposal(uuid) from public, anon;
grant execute on function public.admin_restore_proposal(uuid) to authenticated;
revoke all on function public.admin_removed_proposals() from public, anon;
grant execute on function public.admin_removed_proposals() to authenticated;
revoke all on function public.purge_due_proposals() from public, anon, authenticated;
grant execute on function public.purge_due_proposals() to service_role;
revoke all on function public.purge_removed_proposal(uuid) from public, anon, authenticated;
grant execute on function public.purge_removed_proposal(uuid) to service_role;
