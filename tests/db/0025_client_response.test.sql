-- Client Accept / Decline on the proposal link (0025). Invented data only. Rolls back.
\set ON_ERROR_STOP on
begin;

-- c2501 salesperson A (owner), c2502 salesperson B, c2503 manager, c2504 admin.
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2501', 'test.sales25a@example.test', '{"full_name":"Test Sales TwentyFive A"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2502', 'test.sales25b@example.test', '{"full_name":"Test Sales TwentyFive B"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2503', 'test.manager25@example.test', '{"full_name":"Test Manager TwentyFive"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2504', 'test.admin25@example.test', '{"full_name":"Test Admin TwentyFive"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{salesperson}'
 where id in ('00000000-0000-4000-8000-0000000c2501', '00000000-0000-4000-8000-0000000c2502');
update public.profiles set roles = '{manager}' where id = '00000000-0000-4000-8000-0000000c2503';
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c2504';
update public.app_settings set value = '{"enabled": false}' where key = 'self_approval';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
update public.app_settings set value = value || '{"daily_spend_cap_micro_usd": 1000000000}'::jsonb where key = 'ai_settings';
update public.app_settings set value = '{"enabled": true, "allowlist": ["client@invented.example"]}' where key = 'test_mode';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function pg_temp.as_server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;
grant execute on function pg_temp.err(text) to authenticated, service_role;
create or replace function pg_temp.h(p_key text) returns text language sql as $$
  select encode(sha256(convert_to('tok25-' || p_key, 'UTF8')), 'hex')
$$;

create temp table t (k text primary key, v text);
grant all on t to authenticated, service_role;

-- A proposal of salesperson A with one version submitted (p_decide: approved by the manager).
-- p_existing: add another version to an existing proposal (its earlier version must be closed first).
create or replace function pg_temp.make_version(p_key text, p_decide boolean default true, p_existing uuid default null)
returns void language plpgsql as $$
declare v_p uuid; v_a uuid; v_run uuid; v_ar uuid; v_b uuid; v_v uuid; v_n integer;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  if p_existing is null then
    select id into v_p from public.create_proposal(false);
    v_ar := public.ai_reserve_run(v_p, 'analysis', 'claude-sonnet-5-5', 50000, 1);
    perform set_config('role', 'postgres', true);
    perform public.ai_finish_run(v_ar, 'succeeded', 'claude-sonnet-5-5', 100, 100, 0, 0, 1000, 500, 'end_turn', null, null);
    update public.proposal_intakes set client_email = 'Client@Invented.example', company_name = 'Invented Answer Co ' || p_key,
           call_date = public.business_today() - 10
     where proposal_id = v_p;
    update public.proposals set company_name = 'Invented Answer Co ' || p_key where id = v_p;
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
    v_a := public.save_analysis(v_p, v_ar, 1, 'Test', '[]'::jsonb);
    v_run := public.ai_reserve_run(v_p, 'draft', 'claude-sonnet-5-5', 200000, 1);
    perform set_config('role', 'postgres', true);
    perform public.ai_finish_run(v_run, 'succeeded', 'claude-sonnet-5-5', 1000, 2000, 0, 0, 22000, 1500, 'end_turn', null, null);
    update public.ai_runs set status = 'failed' where actor_id = '00000000-0000-4000-8000-0000000c2501' and status = 'reserved';
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
    perform public.save_draft(v_p, v_run, v_a,
      '[{"key":"introduction","title":"Introduction","blocks":[{"type":"paragraph","text":"Hello"}]}]'::jsonb);
  else
    v_p := p_existing;
  end if;
  perform set_config('role', 'postgres', true);
  v_n := coalesce((select max(number) from public.proposal_versions where proposal_id = v_p), 0) + 1;
  insert into public.version_builds (proposal_id, built_for, number, intake_revision, draft_state, snapshot,
    pdf_path, pdf_sha256, pdf_bytes, recipient_email, recipient_name, reply_to, email_subject, email_body,
    issue_date, valid_until, totals, warnings, review_flags, link_token_hash)
  values (v_p, '00000000-0000-4000-8000-0000000c2501', v_n,
    (select revision from public.proposal_intakes where proposal_id = v_p), public.draft_state(v_p), '{}'::jsonb,
    v_p || '/' || p_key || '.pdf', repeat('ef', 32), 1234,
    'client@invented.example', 'Ada', 'sales@invented.example', 'Proposal for Invented Ltd', 'Hi Ada,',
    public.business_today(), public.business_today() + 30, '[{"billing":"one_off","total_cents":100000}]', '[]', '[]',
    pg_temp.h(p_key))
  returning id into v_b;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  v_v := public.submit_version(v_b, true);
  if p_decide then
    perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2503');
    perform public.decide_version(v_v, 'approved', '', false);
  end if;
  perform set_config('role', 'postgres', true);
  insert into t values (p_key, v_v::text), (p_key || '_p', v_p::text)
  on conflict (k) do update set v = excluded.v;
end $$;

create or replace function pg_temp.send(p_key text) returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  select * into r from public.start_delivery((select v::uuid from t where k = p_key), repeat('ef', 32), 'invented.example');
  if not r.ok then raise exception 'setup: send of % not started (%)', p_key, r.reason; end if;
  perform pg_temp.as_server();
  perform public.finish_delivery(r.delivery_id, 'accepted', '250 OK', '');
  perform set_config('role', 'postgres', true);
end $$;


select pg_temp.make_version('acc');
select pg_temp.make_version('dec');
select pg_temp.make_version('rev');
select pg_temp.make_version('pur');
reset role;

-- 1. Before the email is accepted the link can't take an answer; only the server can call it.
do $$
declare v_e text;
begin
  perform pg_temp.as_server();
  if public.respond_to_link(pg_temp.h('acc'), 'accepted', 'Ada Client', null, '', 'Test') <> 'not_available' then
    raise exception 'FAIL: an answer was taken before the email was sent';
  end if;
  if public.respond_to_link(repeat('0', 64), 'accepted', 'Ada Client', null, '', 'Test') <> 'not_found'
     or public.respond_to_link('nonsense', 'accepted', 'Ada Client', null, '', 'Test') <> 'not_found' then
    raise exception 'FAIL: an unknown link did not say not_found';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  v_e := pg_temp.err(format('select public.respond_to_link(%L, %L, %L, null, %L, %L)', pg_temp.h('acc'), 'accepted', 'Me', '', 'x'));
  if v_e <> '42501' then raise exception 'FAIL: a signed-in user called respond_to_link (%)', v_e; end if;
  perform set_config('role', 'postgres', true);
  raise notice 'PASS: no answer before the send; unknown links say not found; only the server can record an answer';
end $$;
reset role;

select pg_temp.send('acc');
select pg_temp.send('dec');
select pg_temp.send('rev');
select pg_temp.send('pur');
reset role;

-- 2. Accept: needs a name; recorded once; alerts and logs; does not set Won; the page shows it.
do $$
declare v_p uuid := (select v::uuid from t where k = 'acc_p'); j jsonb;
begin
  perform pg_temp.as_server();
  if public.respond_to_link(pg_temp.h('acc'), 'accepted', ' A ', null, '', 'Test') <> 'invalid' then
    raise exception 'FAIL: accepted without a name';
  end if;
  if public.respond_to_link(pg_temp.h('acc'), 'maybe', 'Ada Client', null, '', 'Test') <> 'invalid' then
    raise exception 'FAIL: an unknown answer was accepted';
  end if;
  if public.respond_to_link(pg_temp.h('acc'), 'accepted', '  Ada   Client (invented) ', 'price', '', 'Test') <> 'recorded' then
    raise exception 'FAIL: a valid acceptance was not recorded';
  end if;
  if public.respond_to_link(pg_temp.h('acc'), 'declined', 'Ada', 'price', '', 'Test') <> 'already' then
    raise exception 'FAIL: the answer could be changed on the link';
  end if;
  j := public.open_link(pg_temp.h('acc'), 'page', 'Test');
  perform set_config('role', 'postgres', true);
  if j -> 'response' ->> 'decision' <> 'accepted' or (j -> 'response' ->> 'responded_on') is null then
    raise exception 'FAIL: the page does not show the answer and its date (%)', j;
  end if;
  if (select signer_name || '|' || coalesce(reason, '-') from public.client_responses where proposal_id = v_p) <> 'Ada Client (invented)|-' then
    raise exception 'FAIL: name not tidied or reason kept on an acceptance';
  end if;
  if not exists (select 1 from public.alerts where proposal_id = v_p and kind = 'client.accepted' and user_id = '00000000-0000-4000-8000-0000000c2501')
     or not exists (select 1 from public.events where proposal_id = v_p and event_type = 'client.accepted') then
    raise exception 'FAIL: acceptance not alerted to the salesperson or not logged';
  end if;
  if (select outcome from public.proposals where id = v_p) is not null then
    raise exception 'FAIL: the client''s answer set the outcome (the salesperson records it)';
  end if;
  raise notice 'PASS: accept needs a name, is recorded once, alerts the salesperson, is logged, shows on the page and leaves Won / Lost to the salesperson';
end $$;
reset role;

-- 3. Decline: needs a reason from the list; "other" needs a note.
do $$
declare v_p uuid := (select v::uuid from t where k = 'dec_p');
begin
  perform pg_temp.as_server();
  if public.respond_to_link(pg_temp.h('dec'), 'declined', '', null, '', 'Test') <> 'invalid'
     or public.respond_to_link(pg_temp.h('dec'), 'declined', '', 'cheaper', '', 'Test') <> 'invalid'
     or public.respond_to_link(pg_temp.h('dec'), 'declined', '', 'other', '', 'Test') <> 'invalid' then
    raise exception 'FAIL: a decline without a valid reason was accepted';
  end if;
  if public.respond_to_link(pg_temp.h('dec'), 'declined', '', 'other', 'Project postponed to next year (invented)', 'Test') <> 'recorded' then
    raise exception 'FAIL: a valid decline was not recorded';
  end if;
  perform set_config('role', 'postgres', true);
  if (select reason from public.client_responses where proposal_id = v_p) <> 'other'
     or not exists (select 1 from public.alerts where proposal_id = v_p and kind = 'client.declined' and body like '%postponed%')
     or (select outcome from public.proposals where id = v_p) is not null then
    raise exception 'FAIL: decline not recorded or alerted as expected, or the outcome was set';
  end if;
  raise notice 'PASS: decline needs a reason from the list ("other" needs a note), is recorded, alerted with the reason, and leaves Won / Lost alone';
end $$;
reset role;

-- 4. A revoked link takes no answer; answers can't be edited; other salespeople can't read them.
do $$
declare v_e text;
begin
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  perform public.revoke_link((select id from public.proposal_links where token_hash = pg_temp.h('rev')));
  perform pg_temp.as_server();
  if public.respond_to_link(pg_temp.h('rev'), 'accepted', 'Ada Client', null, '', 'Test') <> 'revoked' then
    raise exception 'FAIL: a revoked link took an answer';
  end if;
  perform set_config('role', 'postgres', true);
  v_e := pg_temp.err(format('update public.client_responses set decision = %L where proposal_id = %L', 'declined', (select v from t where k = 'acc_p')));
  if v_e <> '42501' then raise exception 'FAIL: a client answer was changed (%)', v_e; end if;
  v_e := pg_temp.err(format('delete from public.client_responses where proposal_id = %L', (select v from t where k = 'acc_p')));
  if v_e <> '42501' then raise exception 'FAIL: a client answer was deleted (%)', v_e; end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2502');
  if exists (select 1 from public.client_responses) then
    raise exception 'FAIL: another salesperson can read client answers';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2501');
  if (select count(*) from public.client_responses) <> 2 then
    raise exception 'FAIL: the owner can''t read their client answers';
  end if;
  perform set_config('role', 'postgres', true);
  raise notice 'PASS: revoked links take no answer; answers can''t be changed or deleted; only people who can see the proposal read them';
end $$;
reset role;

-- 5. With logging failing, an answer is not recorded.
do $$
declare v_r text;
begin
  update public.app_settings set value = jsonb_build_object('targets', '["logging"]'::jsonb, 'expires_at', now() + interval '10 minutes')
   where key = 'failure_switch';
  perform pg_temp.as_server();
  begin
    v_r := public.respond_to_link(pg_temp.h('pur'), 'accepted', 'Ada Client', null, '', 'Test');
  exception when others then
    v_r := 'error';
  end;
  perform set_config('role', 'postgres', true);
  update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';
  if v_r <> 'error' or exists (select 1 from public.client_responses where proposal_id = (select v::uuid from t where k = 'pur_p')) then
    raise exception 'FAIL: an answer was recorded while logging was failing (%)', v_r;
  end if;
  raise notice 'PASS: with logging failing, the answer is not recorded';
end $$;
reset role;

-- 6. Permanent deletion removes the answer with the proposal's links.
do $$
declare v_p uuid := (select v::uuid from t where k = 'pur_p');
begin
  perform pg_temp.as_server();
  if public.respond_to_link(pg_temp.h('pur'), 'accepted', 'Ada Client', null, '', 'Test') <> 'recorded' then
    raise exception 'setup: answer not recorded';
  end if;
  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2504');
  perform public.admin_remove_proposal(v_p, 'Taken out (invented)');
  perform set_config('role', 'postgres', true);
  update public.proposals set purge_after = now() - interval '1 minute' where id = v_p;
  perform pg_temp.as_server();
  perform public.purge_removed_proposal(v_p);
  perform set_config('role', 'postgres', true);
  if exists (select 1 from public.client_responses where proposal_id = v_p) then
    raise exception 'FAIL: the client answer survived permanent deletion';
  end if;
  raise notice 'PASS: permanent deletion removes the client answer too';
end $$;
reset role;

rollback;
