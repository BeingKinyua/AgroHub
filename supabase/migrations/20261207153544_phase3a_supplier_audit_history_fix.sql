-- Phase 3A corrective migration: capture supplier and offering state in audit history.
-- Existing migration files are intentionally left unchanged.
begin;

create or replace function public.save_supplier_master_data(
  p_supplier_id text,
  p_supplier jsonb,
  p_offerings jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  actor_name text;
  actor_role text;
  supplier_row public.suppliers%rowtype;
  before_supplier_row public.suppliers%rowtype;
  offering jsonb;
  offering_row public.supplier_offerings%rowtype;
  previous_cost numeric(14,2);
  previous_unit text;
  generated_number bigint;
  generated_id text;
  generated_code text;
  before_offerings jsonb := '[]'::jsonb;
  after_offerings jsonb := '[]'::jsonb;
  before_snapshot jsonb;
  after_snapshot jsonb;
  is_create boolean := coalesce(p_supplier_id, '') = '';
begin
  if actor_id is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;

  if jsonb_typeof(p_supplier) <> 'object' or jsonb_typeof(coalesce(p_offerings, '[]'::jsonb)) <> 'array' then
    raise exception using errcode = '22023', message = 'Invalid supplier payload.';
  end if;

  if is_create then
    if not private.has_permission('suppliers.create') then
      raise exception using errcode = '42501', message = 'Missing suppliers.create permission.';
    end if;
  elsif not private.has_permission('suppliers.edit') then
    raise exception using errcode = '42501', message = 'Missing suppliers.edit permission.';
  end if;

  select u.full_name, r.name
    into actor_name, actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = actor_id;

  if is_create then
    generated_number := nextval('public.supplier_master_id_seq');
    generated_id := 'SUP-' || lpad(generated_number::text, 4, '0');
    generated_code := 'VND-' || coalesce(nullif(upper(left(regexp_replace(coalesce(p_supplier->>'name', ''), '[^A-Za-z]', '', 'g'), 3)), ''), 'SUP')
      || '-' || lpad(generated_number::text, 3, '0');

    insert into public.suppliers (
      id, supplier_code, name, category, region, contact_person, phone, email,
      lead_time_days, payment_terms, payment_details, payable_balance_kes,
      reliability_score, quality_score_pct, recent_price_trend, status
    ) values (
      generated_id, generated_code, trim(p_supplier->>'name'),
      trim(p_supplier->>'category'), trim(p_supplier->>'region'),
      trim(p_supplier->>'contactPerson'), trim(p_supplier->>'phone'),
      coalesce(p_supplier->>'email', ''), (p_supplier->>'leadTimeDays')::integer,
      trim(p_supplier->>'paymentTerms'), nullif(trim(coalesce(p_supplier->>'paymentDetails', '')), ''),
      0, 95, 95, 'Stable', 'Under Review'
    )
    returning * into supplier_row;
  else
    select * into supplier_row
    from public.suppliers
    where id = p_supplier_id
    for update;

    if not found then
      raise exception using errcode = 'P0002', message = 'Supplier not found.';
    end if;
    if supplier_row.archived_at is not null then
      raise exception using errcode = '55000', message = 'Archived suppliers cannot be edited.';
    end if;

    -- Capture the supplier and all its offerings before any mutation.
    before_supplier_row := supplier_row;

    select coalesce(
      jsonb_agg(to_jsonb(o) order by o.product_id, o.id),
      '[]'::jsonb
    )
    into before_offerings
    from public.supplier_offerings o
    where o.supplier_id = supplier_row.id;

    update public.suppliers set
      name = coalesce(nullif(trim(p_supplier->>'name'), ''), name),
      category = coalesce(nullif(trim(p_supplier->>'category'), ''), category),
      region = coalesce(nullif(trim(p_supplier->>'region'), ''), region),
      contact_person = coalesce(nullif(trim(p_supplier->>'contactPerson'), ''), contact_person),
      phone = coalesce(nullif(trim(p_supplier->>'phone'), ''), phone),
      email = coalesce(p_supplier->>'email', email),
      lead_time_days = coalesce((p_supplier->>'leadTimeDays')::integer, lead_time_days),
      payment_terms = coalesce(nullif(trim(p_supplier->>'paymentTerms'), ''), payment_terms),
      payment_details = case when p_supplier ? 'paymentDetails' then nullif(trim(coalesce(p_supplier->>'paymentDetails', '')), '') else payment_details end
    where id = p_supplier_id
    returning * into supplier_row;
  end if;

  if p_offerings is not null then
    for offering in select value from jsonb_array_elements(p_offerings)
    loop
      if nullif(offering->>'productId', '') is null
        or nullif(offering->>'unit', '') is null
        or coalesce((offering->>'currentCostKes')::numeric, 0) <= 0
        or coalesce((offering->>'minOrderQty')::numeric, 1) <= 0
        or coalesce((offering->>'leadTimeDays')::integer, supplier_row.lead_time_days) < 0 then
        raise exception using errcode = '22023', message = 'Invalid supplier product offering.';
      end if;

      if not exists (
        select 1 from public.products p
        where p.id = offering->>'productId'
          and p.unit = offering->>'unit'
          and p.status not in ('Archived', 'Discontinued')
      ) then
        raise exception using errcode = '22023', message = 'The selected product or unit is not available for sourcing.';
      end if;

      select * into offering_row
      from public.supplier_offerings
      where supplier_id = supplier_row.id and product_id = offering->>'productId'
      for update;

      previous_cost := offering_row.current_cost_kes;
      previous_unit := offering_row.unit;

      insert into public.supplier_offerings (
        supplier_id, product_id, product_name, unit, current_cost_kes,
        lead_time_days, min_order_qty, availability, preferred_supplier,
        notes, is_retired, updated_by
      ) values (
        supplier_row.id, offering->>'productId', offering->>'productName',
        offering->>'unit', (offering->>'currentCostKes')::numeric,
        coalesce((offering->>'leadTimeDays')::integer, supplier_row.lead_time_days),
        coalesce((offering->>'minOrderQty')::numeric, (offering->>'moq')::numeric, 1),
        coalesce(offering->>'availability', 'Available'),
        coalesce((offering->>'preferredSupplier')::boolean, false),
        nullif(trim(coalesce(offering->>'notes', '')), ''), false, actor_id
      )
      on conflict (supplier_id, product_id) do update set
        product_name = excluded.product_name,
        unit = excluded.unit,
        current_cost_kes = excluded.current_cost_kes,
        lead_time_days = excluded.lead_time_days,
        min_order_qty = excluded.min_order_qty,
        availability = excluded.availability,
        preferred_supplier = excluded.preferred_supplier,
        notes = excluded.notes,
        is_retired = false,
        updated_by = actor_id
      returning * into offering_row;

      -- Preserve the existing quote-history rule: record only new offerings
      -- or changes to the quoted cost/unit.
      if previous_cost is null or previous_cost <> offering_row.current_cost_kes or previous_unit is distinct from offering_row.unit then
        insert into public.supplier_quote_history (
          supplier_offering_id, price_kes, unit, reason, recorded_by, recorded_by_name
        ) values (
          offering_row.id, offering_row.current_cost_kes, offering_row.unit,
          nullif(trim(coalesce(offering->>'quoteReason', offering->>'priceChangeReason', '')), ''),
          actor_id, actor_name
        );
      end if;
    end loop;

    update public.supplier_offerings
    set is_retired = true, preferred_supplier = false, updated_by = actor_id
    where supplier_id = supplier_row.id
      and is_retired = false
      and not exists (
        select 1 from jsonb_array_elements(p_offerings) as submitted
        where submitted->>'productId' = supplier_offerings.product_id
      );
  end if;

  -- Snapshot the complete resulting offering set, including retired rows.
  select coalesce(
    jsonb_agg(to_jsonb(o) order by o.product_id, o.id),
    '[]'::jsonb
  )
  into after_offerings
  from public.supplier_offerings o
  where o.supplier_id = supplier_row.id;

  if is_create then
    before_snapshot := null;
  else
    before_snapshot := jsonb_build_object(
      'supplier', to_jsonb(before_supplier_row),
      'offerings', before_offerings
    );
  end if;

  after_snapshot := jsonb_build_object(
    'supplier', to_jsonb(supplier_row),
    'offerings', after_offerings
  );

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, actor_id::text, coalesce(actor_name, 'Operator'),
    coalesce(actor_role, 'Unknown'), 'Supplier', supplier_row.id,
    case when is_create then 'Supplier registered' else 'Supplier master data updated' end,
    before_snapshot, after_snapshot
  );

  return jsonb_build_object('supplierId', supplier_row.id, 'supplierCode', supplier_row.supplier_code);
end;
$$;

-- Audit history is readable through its existing RLS policy, but authenticated
-- application users cannot insert, update, delete, or truncate audit records.
-- SECURITY DEFINER business functions remain responsible for appending events.
revoke insert, update, delete, truncate on table public.audit_logs from public, anon, authenticated;

revoke all on function public.save_supplier_master_data(text, jsonb, jsonb) from public, anon;
grant execute on function public.save_supplier_master_data(text, jsonb, jsonb) to authenticated;

commit;
