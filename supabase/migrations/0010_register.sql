-- 0010_register.sql
-- Stage 1 / Checkpoint 1.6: the proposal register.
--
-- One row per proposal the caller can see, with its line items and latest
-- submitted version attached, so the register needs one request (the API caps
-- plain selects at 1,000 rows, which line items alone could exceed).
--
-- SECURITY INVOKER: every table read here applies the caller's own row-level
-- security, so the register never shows more than the proposal pages do.
-- Totals are computed by the app from these fields (one money implementation).

create or replace function public.register_rows(p_limit integer default 500)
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
  latest_version jsonb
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
      limit 1)
  from public.proposals p
  left join public.proposal_intakes i on i.proposal_id = p.id
  order by p.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 500), 500))
$$;

revoke all on function public.register_rows(integer) from public, anon;
grant execute on function public.register_rows(integer) to authenticated;
