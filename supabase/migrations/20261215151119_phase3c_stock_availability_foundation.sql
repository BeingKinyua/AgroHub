-- Phase 3C.3.1: stock availability and shared demand accounting.
begin;
alter table public.stock_batches add constraint stock_batches_reserved_within_physical_check
  check (reserved_qty <= available_qty);

create index if not exists purchase_request_lines_customer_demand_idx
  on public.purchase_request_lines(customer_order_line_id) where customer_order_line_id is not null;
create index if not exists purchase_order_lines_customer_demand_idx
  on public.purchase_order_lines(customer_order_line_id) where customer_order_line_id is not null;
create index if not exists goods_receipt_lines_po_line_idx
  on public.goods_receipt_lines(purchase_order_line_id);

-- Internal only. Callers must lock the order line before allocating.
-- Until source-specific fulfilment accounting exists, fulfilled quantities
-- are subtracted conservatively; picked/collected commitments are retained.
create function private.get_order_line_demand(p_order_line_id text)
returns table(ordered_qty numeric, fulfilled_qty numeric, warehouse_committed_qty numeric,
 direct_committed_qty numeric, unallocated_qty numeric)
language sql volatile security invoker set search_path = ''
as $$
  select l.ordered_quantity, l.fulfilled_quantity, w.qty, d.qty,
    greatest(0, l.ordered_quantity - l.fulfilled_quantity - w.qty - d.qty)
  from public.customer_order_lines l
  cross join lateral (
    select coalesce(sum(r.reserved_qty-r.released_qty),0) as qty
    from public.stock_reservations r where r.order_line_id=l.id
  ) w
  cross join lateral (
    select coalesce(sum(x.qty),0) as qty from (
      select prl.quantity as qty
      from public.purchase_request_lines prl join public.purchase_requests pr on pr.id=prl.purchase_request_id
      where prl.customer_order_line_id=l.id and pr.purpose='Direct Customer Fulfillment'
        and pr.status in ('Pending Approval','Approved')
      union all
      select case when po.status in ('Issued','Receiving','Partially Received') then pol.ordered_quantity
        else coalesce((select sum(grl.received_quantity) from public.goods_receipt_lines grl where grl.purchase_order_line_id=pol.id),0) end
      from public.purchase_order_lines pol join public.purchase_orders po on po.id=pol.purchase_order_id
      where pol.customer_order_line_id=l.id and po.purpose='Direct Customer Fulfillment'
    ) x
  ) d
  where l.id=p_order_line_id;
$$;
revoke all on function private.get_order_line_demand(text) from public, anon, authenticated;

create function private.get_stock_availability(p_product_id text default null, p_warehouse_id text default null)
returns table(product_id text, warehouse_id text, physical_qty numeric, reserved_qty numeric,
 available_to_promise_qty numeric, expired_qty numeric, eligible_batch_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not private.is_active_user() or not private.has_permission('inventory.view') then
    raise exception using errcode='42501', message='Inventory view permission required.';
  end if;
  return query
  select b.product_id,b.warehouse_id,sum(b.available_qty),sum(b.reserved_qty),
    sum(case when e.eligible then b.available_qty-b.reserved_qty else 0 end),
    sum(case when b.expiry_date < timezone('Africa/Nairobi',now())::date then b.available_qty else 0 end),
    count(*) filter(where e.eligible and b.available_qty>b.reserved_qty)
  from public.stock_batches b
  join public.products p on p.id=b.product_id
  join public.warehouses w on w.id=b.warehouse_id
  cross join lateral (select (w.status='Active' and p.status='Active' and p.archived_at is null
    and b.quality_status='Approved'
    and (b.expiry_date is null or b.expiry_date >= timezone('Africa/Nairobi',now())::date)
    and (not p.expiry_tracked or b.expiry_date is not null)) as eligible) e
  where (p_product_id is null or b.product_id=p_product_id)
    and (p_warehouse_id is null or b.warehouse_id=p_warehouse_id)
  group by b.product_id,b.warehouse_id;
end;
$$;
create function public.get_stock_availability(p_product_id text default null, p_warehouse_id text default null)
returns table(product_id text, warehouse_id text, physical_qty numeric, reserved_qty numeric,
 available_to_promise_qty numeric, expired_qty numeric, eligible_batch_count bigint)
language sql stable security invoker set search_path = ''
as $$ select * from private.get_stock_availability(p_product_id,p_warehouse_id); $$;
revoke all on function private.get_stock_availability(text,text), public.get_stock_availability(text,text) from public, anon, authenticated;
grant execute on function private.get_stock_availability(text,text), public.get_stock_availability(text,text) to authenticated;

create or replace function private.create_purchase_request(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_actor_role text;
  v_supplier public.suppliers%rowtype;
  v_order public.orders%rowtype;
  v_order_line public.customer_order_lines%rowtype;
  v_remaining numeric;
  v_warehouse public.warehouses%rowtype;
  v_purpose text;
  v_expected_date date;
  v_customer_order_id text;
  v_warehouse_id text;
  v_line jsonb;
  v_offer record;
  v_product_total record;
  v_normalized jsonb := '[]'::jsonb;
  v_quantity numeric;
  v_unit_cost numeric;
  v_line_total numeric(14,2);
  v_total numeric(14,2) := 0;
  v_request_id text;
  v_request_status text;
  v_approval_required boolean;
  v_summary text;
  v_request public.purchase_requests%rowtype;
  v_issue_result jsonb;
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not private.has_permission('procurement.create') then
    raise exception using errcode = '42501', message = 'Missing procurement.create permission.';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception using errcode = '22023', message = 'Provide a valid purchase request object.';
  end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Purchase request lines must be an array.';
  end if;
  if jsonb_array_length(p_payload->'lines') = 0 then
    raise exception using errcode = '22023', message = 'Add at least one purchase line.';
  end if;

  v_purpose := p_payload->>'purpose';
  v_customer_order_id := nullif(trim(p_payload->>'customer_order_id'), '');
  v_warehouse_id := nullif(trim(p_payload->>'warehouse_id'), '');

  if v_purpose is null or v_purpose not in ('Direct Customer Fulfillment', 'Bulk Stock Procurement') then
    raise exception using errcode = '22023', message = 'Invalid procurement purpose.';
  end if;

  begin
    v_expected_date := (p_payload->>'expected_date')::date;
  exception when others then
    raise exception using errcode = '22023', message = 'Enter a valid expected date.';
  end;

  if v_expected_date is null then
    raise exception using errcode = '22023', message = 'Enter a valid expected date.';
  end if;
  if v_expected_date < (timezone('Africa/Nairobi', now()))::date then
    raise exception using errcode = '22023', message = 'Expected collection or receipt date cannot be in the past.';
  end if;

  if v_purpose = 'Direct Customer Fulfillment' then
    if v_customer_order_id is null or v_warehouse_id is not null then
      raise exception using errcode = '22023', message = 'Direct fulfilment requires a customer order and must not specify a receiving warehouse.';
    end if;
    select * into v_order
    from public.orders
    where id = v_customer_order_id
    for share;
    if not found then
      raise exception using errcode = 'P0002', message = 'Customer order not found.';
    end if;
    if v_order.status not in ('Confirmed', 'Picking', 'Partially Fulfilled') then
      raise exception using errcode = '22023', message = 'Select a confirmed customer order with open fulfilment.';
    end if;
  else
    if v_customer_order_id is not null or v_warehouse_id is null then
      raise exception using errcode = '22023', message = 'Bulk procurement requires a receiving warehouse and must not specify a customer order.';
    end if;
    select * into v_warehouse
    from public.warehouses
    where id = v_warehouse_id
    for share;
    if not found then
      raise exception using errcode = 'P0002', message = 'The receiving warehouse does not exist.';
    end if;
  end if;

  select * into v_supplier
  from public.suppliers
  where id = nullif(trim(p_payload->>'supplier_id'), '')
  for share;
  if not found then
    raise exception using errcode = 'P0002', message = 'Supplier not found.';
  end if;
  if v_supplier.status <> 'Active' or v_supplier.archived_at is not null then
    raise exception using errcode = '22023', message = 'Choose an active, non-archived supplier.';
  end if;

  -- Normalize and validate every line against the supplier's current offering
  -- and the canonical product catalogue. Names, SKU and units are read from DB.
  for v_line in
    select value from jsonb_array_elements(p_payload->'lines')
  loop
    if jsonb_typeof(v_line) is distinct from 'object' then
      raise exception using errcode = '22023', message = 'Each purchase line must be an object.';
    end if;

    begin
      v_quantity := (v_line->>'quantity')::numeric;
      v_unit_cost := (v_line->>'unit_cost_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid quantities and quoted unit costs.';
    end;

    if v_quantity is null or v_unit_cost is null or v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
       or v_unit_cost <= 0 or v_unit_cost <> round(v_unit_cost, 2) then
      raise exception using errcode = '22023', message = 'Quantities must be positive (up to 3 decimals) and prices positive (up to 2 decimals).';
    end if;

    select
      so.id as offering_id, so.unit as offering_unit,
      so.current_cost_kes, so.min_order_qty, so.availability,
      p.id as product_id, p.name as product_name, p.sku,
      p.unit as product_unit, p.status as product_status,
      p.archived_at as product_archived_at
    into v_offer
    from public.supplier_offerings so
    join public.products p on p.id = so.product_id
    where so.supplier_id = v_supplier.id
      and so.product_id = nullif(trim(v_line->>'product_id'), '')
      and not so.is_retired
    for share of so, p;

    if not found then
      raise exception using errcode = '22023', message = 'The selected product is not offered by this supplier.';
    end if;
    if v_offer.availability = 'Unavailable'
       or v_offer.product_status <> 'Active'
       or v_offer.product_archived_at is not null
       or v_offer.product_unit <> v_offer.offering_unit then
      raise exception using errcode = '22023', message = 'Select an active catalogue product currently offered by this supplier in its catalogue unit.';
    end if;

    if v_purpose = 'Direct Customer Fulfillment'
       and nullif(trim(v_line->>'customer_order_line_id'), '') is null then
      raise exception using errcode = '22023', message = 'Each direct-fulfilment line must reference its customer order line.';
    end if;
    if v_purpose = 'Direct Customer Fulfillment' then
      select * into v_order_line from public.customer_order_lines
      where id = nullif(trim(v_line->>'customer_order_line_id'), '')
        and order_id = v_customer_order_id for update;
      if not found then
        raise exception using errcode = '22023', message = 'The selected customer order line does not belong to this order.';
      end if;
      if v_order_line.product_id <> v_offer.product_id or v_order_line.unit <> v_offer.offering_unit then
        raise exception using errcode = '22023', message = 'The supplier product and unit must match the selected customer order line.';
      end if;
      select d.unallocated_qty into strict v_remaining
      from private.get_order_line_demand(v_order_line.id) d;
      if v_quantity > v_remaining then
        raise exception using errcode = '22023', message = format('Requested procurement quantity exceeds remaining demand. Remaining quantity: %s %s.', v_remaining, v_order_line.unit);
      end if;
    end if;

    if v_purpose = 'Bulk Stock Procurement'
       and nullif(trim(v_line->>'customer_order_line_id'), '') is not null then
      raise exception using errcode = '22023', message = 'Bulk-stock lines must not reference customer order lines.';
    end if;

    if exists (
      select 1
      from jsonb_array_elements(v_normalized) x
      where x->>'product_id' = v_offer.product_id
        and coalesce(x->>'customer_order_line_id', '') =
            coalesce(nullif(trim(v_line->>'customer_order_line_id'), ''), '')
    ) then
      raise exception using errcode = '22023', message = 'Add each product or customer order line only once.';
    end if;

    v_line_total := round(v_quantity * v_unit_cost, 2);
    if v_line_total <= 0 then
      raise exception using errcode = '22023', message = 'A purchase line total must be positive.';
    end if;
    v_total := v_total + v_line_total;

    v_normalized := v_normalized || jsonb_build_array(jsonb_build_object(
      'product_id', v_offer.product_id,
      'supplier_offering_id', v_offer.offering_id,
      'customer_order_line_id', nullif(trim(v_line->>'customer_order_line_id'), ''),
      'product_name', v_offer.product_name,
      'sku', v_offer.sku,
      'unit', v_offer.offering_unit,
      'quantity', v_quantity,
      'quoted_unit_cost_kes', v_unit_cost,
      'line_total_kes', v_line_total,
      'min_order_qty', v_offer.min_order_qty
    ));
  end loop;

  -- MOQ is checked against the aggregate quantity for each product on this PO.
  for v_product_total in
    select
      x.value->>'product_id' as product_id,
      min((x.value->>'min_order_qty')::numeric) as min_order_qty,
      sum((x.value->>'quantity')::numeric) as total_quantity,
      min(x.value->>'unit') as unit
    from jsonb_array_elements(v_normalized) x(value)
    group by x.value->>'product_id'
  loop
    if v_product_total.total_quantity < v_product_total.min_order_qty then
      raise exception using errcode = '22023',
        message = format('The minimum order for product %s is %s %s.',
          v_product_total.product_id, v_product_total.min_order_qty, v_product_total.unit);
    end if;
  end loop;

  v_total := round(v_total, 2);
  if v_total <= 0 then
    raise exception using errcode = '22023', message = 'The purchase request total must be positive.';
  end if;

  select string_agg(
    format('%s %s %s', x.value->>'quantity', x.value->>'unit', x.value->>'product_name'),
    ' · ' order by ordinality
  ) into v_summary
  from jsonb_array_elements(v_normalized) with ordinality x(value, ordinality);

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = v_actor;

  v_approval_required := v_total >= 250000;
  v_request_status := case when v_approval_required then 'Pending Approval' else 'Approved' end;
  v_request_id := 'PR-' || lpad(nextval('public.procurement_request_number_seq')::text, 6, '0');

  insert into public.purchase_requests (
    id, supplier_id, supplier_name, purpose, customer_order_id,
    customer_order_number, warehouse_id, warehouse_name, expected_date,
    payment_terms, total_kes, items_summary, status, approval_required,
    requested_by, requested_by_name, requested_by_role,
    approved_at, approval_comment
  ) values (
    v_request_id, v_supplier.id, v_supplier.name, v_purpose,
    v_customer_order_id, case when v_customer_order_id is not null then v_order.order_number end,
    v_warehouse_id, case when v_warehouse_id is not null then v_warehouse.name end,
    v_expected_date, v_supplier.payment_terms, v_total, v_summary,
    v_request_status, v_approval_required, v_actor,
    coalesce(v_actor_name, 'Operator'), coalesce(v_actor_role, 'Unknown'),
    case when v_approval_required then null else now() end,
    case when v_approval_required then null else 'Automatically approved below the KES 250,000 approval threshold.' end
  );

  insert into public.purchase_request_lines (
    purchase_request_id, product_id, supplier_offering_id,
    customer_order_line_id, product_name, sku, unit, quantity,
    quoted_unit_cost_kes, line_total_kes
  )
  select
    v_request_id,
    x.value->>'product_id',
    (x.value->>'supplier_offering_id')::uuid,
    x.value->>'customer_order_line_id',
    x.value->>'product_name',
    x.value->>'sku',
    x.value->>'unit',
    (x.value->>'quantity')::numeric,
    (x.value->>'quoted_unit_cost_kes')::numeric,
    (x.value->>'line_total_kes')::numeric
  from jsonb_array_elements(v_normalized) with ordinality x(value, ordinality)
  order by x.ordinality;

  select * into v_request from public.purchase_requests where id = v_request_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Purchase Request', v_request_id,
    'Purchase request created', null,
    jsonb_build_object(
      'request', to_jsonb(v_request),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(prl) order by prl.created_at, prl.id)
        from public.purchase_request_lines prl
        where prl.purchase_request_id = v_request_id
      ), '[]'::jsonb)
    )
  );

  if not v_approval_required then
    v_issue_result := private.issue_purchase_order(v_request_id);
  end if;

  return jsonb_build_object(
    'purchaseRequestId', v_request_id,
    'purchaseRequestNumber', v_request_id,
    'requestStatus', case when v_approval_required then 'Pending Approval' else 'Converted' end,
    'approvalRequired', v_approval_required,
    'totalKes', v_total,
    'purchaseOrderId', v_issue_result->>'purchaseOrderId',
    'purchaseOrderNumber', v_issue_result->>'purchaseOrderNumber'
  );
end;
$$;


comment on function private.get_order_line_demand(text) is 'Internal conservative demand accounting; lock order line before allocation. Source-specific fulfilment reconciliation required before enabling fulfilment quantity updates.';
commit;
