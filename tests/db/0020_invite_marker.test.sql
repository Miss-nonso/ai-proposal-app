-- The invite marker written after the insert (as Supabase Auth does) makes the account inert (0020). Rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data, aud, role)
values
  ('00000000-0000-4000-8000-0000000c2001', 'test.admin20@example.test', '{"full_name":"Test Admin Twenty"}', '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2002', 'test.new20@example.test', '{"full_name":"Test New Twenty"}', '{"provider":"email","providers":["email"]}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000c2003', 'test.other20@example.test', '{"full_name":"Test Other Twenty"}', '{"provider":"email"}', 'authenticated', 'authenticated');
update public.profiles set roles = '{admin}' where id = '00000000-0000-4000-8000-0000000c2001';
update public.app_settings set value = '{"targets": [], "expires_at": null}' where key = 'failure_switch';

create or replace function pg_temp.act_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

do $$
declare v public.profiles;
begin
  -- Like createUser: insert first (active by default), then app_metadata in a second statement.
  update auth.users set raw_app_meta_data = raw_app_meta_data || '{"app_invite": true}'
   where id = '00000000-0000-4000-8000-0000000c2002';
  -- Other metadata changes leave accounts alone.
  update auth.users set raw_app_meta_data = raw_app_meta_data || '{"providers":["email"]}'
   where id = '00000000-0000-4000-8000-0000000c2003';

  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c2002';
  if v.is_active or not v.must_change_password then
    raise exception 'FAIL: the marker update did not make the account inert (%, %)', v.is_active, v.must_change_password;
  end if;
  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c2003';
  if not v.is_active or v.must_change_password then
    raise exception 'FAIL: an unrelated metadata change touched an account';
  end if;

  perform pg_temp.act_as('00000000-0000-4000-8000-0000000c2001');
  perform public.admin_finish_invite('00000000-0000-4000-8000-0000000c2002', '{salesperson}', 'New Twenty', '');
  perform set_config('role', 'postgres', true);
  select * into v from public.profiles where id = '00000000-0000-4000-8000-0000000c2002';
  if not v.is_active or not v.must_change_password or v.invited_at is null then
    raise exception 'FAIL: invite could not be finished after the marker update';
  end if;

  -- Writing the marker again after the invite changes nothing.
  update auth.users set raw_app_meta_data = raw_app_meta_data - 'app_invite' where id = '00000000-0000-4000-8000-0000000c2002';
  update auth.users set raw_app_meta_data = raw_app_meta_data || '{"app_invite": true}' where id = '00000000-0000-4000-8000-0000000c2002';
  if not (select is_active from public.profiles where id = '00000000-0000-4000-8000-0000000c2002') then
    raise exception 'FAIL: a repeated marker disabled an invited account';
  end if;
  raise notice 'PASS: the invite marker written after the insert makes the account inert until the invite is finished; other metadata changes and repeats change nothing';
end $$;

rollback;
