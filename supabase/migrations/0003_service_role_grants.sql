-- 0003_service_role_grants.sql
-- This Supabase project does not grant table privileges to service_role by
-- default, so the server could not record errors, check rate limits or answer
-- the health check ("permission denied"). Grant them explicitly.
-- service_role bypasses row-level security; it is used only on the server.
-- The append-only trigger on events still blocks updates and deletes.

grant usage on schema public to service_role;

grant select, insert, update, delete on
  public.profiles,
  public.app_settings,
  public.errors,
  public.rate_limits
to service_role;

-- Events: read and append only.
grant select, insert on public.events to service_role;

grant usage, select on all sequences in schema public to service_role;

-- Future tables and sequences created by migrations get the same default.
-- (Tables needing stricter rules, like events, revoke explicitly in their migration.)
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
