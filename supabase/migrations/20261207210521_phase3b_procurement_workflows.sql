-- Phase 3B.2: transactional procurement workflows.
-- The public RPC wrappers are SECURITY INVOKER. Privileged implementation
-- functions live in the non-exposed private schema, validate auth.uid(), active
-- employment and permission keys, and use row locks for state transitions.
begin;

-- Existing stock batches hold quantities at two decimal places. Procurement
-- quantities support three decimal places, so widen the existing inventory
-- columns without introducing a second stock ledger.
alter table public.stock_batches
  alter column available_qty type numeric(14,3)
    using available_qty::numeric(14,3),
  alter column reserved_qty type numeric(14,3)
    using reserved_qty::numeric(14,3);

-- ---------------------------------------------------------------------------
-- Issue an approved request as an immutable purchase-order snapshot.
-- ---------------------------------------------------------------------------
create or replace function private.issue_purchase_order(p_purchase_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_actor_role text;
  v_request public.purchase_requests%rowtype;
  v_supplier public.suppliers%rowtype;
  v_po_id text;
  v_po public.purchase_orders%rowtype;
  v_before jsonb;
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not private.has_permission('procurement.create') then
    raise exception using errcode = '42501', message = 'Missing procurement.create permission.';
  end if;

  select * into v_request
  from public.purchase_requests
  where id = p_purchase_request_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Purchase request not found.';
  end if;

  if v_request.status = 'Converted' then
    select * into v_po from public.purchase_orders
    where purchase_request_id = v_request.id;
    return jsonb_build_object(
      'purchaseRequestId', v_request.id,
      'purchaseOrderId', v_po.id,
      'purchaseOrderNumber', v_po.po_number,
      'status', v_po.status,
      'replayed', true
    );
  end if;

  if v_request.status <> 'Approved' then
    raise exception using errcode = '22023', message = 'Only an approved purchase request can be issued.';
  end if;

  if exists (
    select 1
    from public.purchase_request_lines prl
    join public.supplier_offerings so on so.id = prl.supplier_offering_id
    join public.products p on p.id = prl.product_id
    where prl.purchase_request_id = v_request.id
      and (so.supplier_id <> v_request.supplier_id
        or so.is_retired
        or so.availability = 'Unavailable'
        or p.status <> 'Active'
        or p.archived_at is not null
        or p.unit <> so.unit)
  ) then
    raise exception using errcode = '22023', message = 'One or more supplier offerings are no longer eligible. Review the request before issuing the purchase order.';
  end if;

  select * into v_supplier
  from public.suppliers
  where id = v_request.supplier_id
  for share;

  if not found then
    raise exception using errcode = '22023', message = 'The supplier no longer exists.';
  end if;
  if v_supplier.status <> 'Active' or v_supplier.archived_at is not null then
    raise exception using errcode = '22023', message = 'The supplier is no longer active and eligible for purchasing.';
  end if;

  if not exists (
    select 1 from public.purchase_request_lines
    where purchase_request_id = v_request.id
  ) then
    raise exception using errcode = '22023', message = 'A purchase request must contain at least one line.';
  end if;

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = v_actor;

  v_before := to_jsonb(v_request);
  v_po_id := 'PO-' || lpad(nextval('public.purchase_order_number_seq')::text, 6, '0');

  insert into public.purchase_orders (
    id, purchase_request_id, supplier_id, supplier_name, purpose,
    customer_order_id, customer_order_number, warehouse_id, warehouse_name,
    expected_date, payment_terms, total_kes, items_summary, status,
    issued_by, issued_at
  ) values (
    v_po_id, v_request.id, v_request.supplier_id, v_request.supplier_name,
    v_request.purpose, v_request.customer_order_id, v_request.customer_order_number,
    v_request.warehouse_id, v_request.warehouse_name, v_request.expected_date,
    v_request.payment_terms, v_request.total_kes, v_request.items_summary,
    'Issued', v_actor, now()
  );

  insert into public.purchase_order_lines (
    purchase_order_id, purchase_request_line_id, product_id,
    supplier_offering_id, customer_order_line_id, product_name, sku,
    unit, ordered_quantity, quoted_unit_cost_kes, line_total_kes
  )
  select
    v_po_id, prl.id, prl.product_id, prl.supplier_offering_id,
    prl.customer_order_line_id, prl.product_name, prl.sku,
    prl.unit, prl.quantity, prl.quoted_unit_cost_kes, prl.line_total_kes
  from public.purchase_request_lines prl
  where prl.purchase_request_id = v_request.id
  order by prl.created_at, prl.id;

  update public.purchase_requests
  set status = 'Converted', updated_at = now()
  where id = v_request.id
  returning * into v_request;

  select * into v_po from public.purchase_orders where id = v_po_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Purchase Order', v_po.id,
    'Purchase order issued',
    v_before,
    jsonb_build_object(
      'purchaseRequest', to_jsonb(v_request),
      'purchaseOrder', to_jsonb(v_po),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(pol) order by pol.created_at, pol.id)
        from public.purchase_order_lines pol
        where pol.purchase_order_id = v_po.id
      ), '[]'::jsonb)
    )
  );

  return jsonb_build_object(
    'purchaseRequestId', v_request.id,
    'purchaseOrderId', v_po.id,
    'purchaseOrderNumber', v_po.po_number,
    'status', v_po.status,
    'replayed', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Create a request. Requests below KES 250,000 are auto-approved and issued
-- in the same transaction, matching the current BOS workflow. Higher-value
-- requests remain pending approval and cannot be issued until approved.
-- ---------------------------------------------------------------------------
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
  v_warehouse public.warehouses%rowtype;
  v_purpose text;
  v_expected_date date;
  v_customer_order_id text;
  v_warehouse_id text;
  v_line jsonb;
  v_offer record;
  v_product_total record;
  v_normalized jsonb := '[]'::jsonb;
  v_quantity numeric(14,3);
  v_unit_cost numeric(14,2);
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
  if jsonb_typeof(p_payload->'lines') <> 'array' then
    raise exception using errcode = '22023', message = 'Purchase request lines must be an array.';
  end if;
  if jsonb_array_length(p_payload->'lines') = 0 then
    raise exception using errcode = '22023', message = 'Add at least one purchase line.';
  end if;

  v_purpose := p_payload->>'purpose';
  v_customer_order_id := nullif(trim(p_payload->>'customer_order_id'), '');
  v_warehouse_id := nullif(trim(p_payload->>'warehouse_id'), '');

  if v_purpose not in ('Direct Customer Fulfillment', 'Bulk Stock Procurement') then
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
    if jsonb_typeof(v_line) <> 'object' then
      raise exception using errcode = '22023', message = 'Each purchase line must be an object.';
    end if;

    begin
      v_quantity := (v_line->>'quantity')::numeric;
      v_unit_cost := (v_line->>'unit_cost_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid quantities and quoted unit costs.';
    end;

    if v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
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

-- ---------------------------------------------------------------------------
-- Approve or reject a pending purchase request. A decision is immutable.
-- ---------------------------------------------------------------------------
create or replace function private.decide_purchase_request(
  p_purchase_request_id text,
  p_decision text,
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_actor_role text;
  v_request public.purchase_requests%rowtype;
  v_before jsonb;
  v_comment text := nullif(trim(coalesce(p_comment, '')), '');
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not (private.has_permission('procurement.approve') or private.has_permission('approvals.approve')) then
    raise exception using errcode = '42501', message = 'Missing procurement or centralized approval permission.';
  end if;
  if p_decision not in ('Approved', 'Rejected') then
    raise exception using errcode = '22023', message = 'Decision must be Approved or Rejected.';
  end if;
  if p_decision = 'Rejected' and v_comment is null then
    raise exception using errcode = '22023', message = 'A rejection reason is required.';
  end if;

  select * into v_request
  from public.purchase_requests
  where id = p_purchase_request_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Purchase request not found.';
  end if;
  if v_request.status <> 'Pending Approval' or not v_request.approval_required then
    raise exception using errcode = '22023', message = 'This purchase request is not awaiting approval.';
  end if;

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u join public.roles r on r.id = u.role_id
  where u.id = v_actor;
  v_before := to_jsonb(v_request);

  if p_decision = 'Approved' then
    update public.purchase_requests
    set status = 'Approved', approved_by = v_actor, approved_at = now(),
        approval_comment = v_comment, updated_at = now()
    where id = v_request.id
    returning * into v_request;
  else
    update public.purchase_requests
    set status = 'Rejected', rejected_by = v_actor, rejected_at = now(),
        rejection_reason = v_comment, updated_at = now()
    where id = v_request.id
    returning * into v_request;
  end if;

  insert into public.procurement_approval_events (
    purchase_request_id, decision, decided_by, decided_by_name, comment
  ) values (
    v_request.id, p_decision, v_actor, coalesce(v_actor_name, 'Operator'), v_comment
  );

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Purchase Request', v_request.id,
    'Purchase request ' || lower(p_decision),
    v_before, jsonb_build_object('request', to_jsonb(v_request), 'decision', p_decision, 'comment', v_comment)
  );

  return jsonb_build_object(
    'purchaseRequestId', v_request.id,
    'status', v_request.status,
    'decision', p_decision,
    'decidedAt', case when p_decision = 'Approved' then v_request.approved_at else v_request.rejected_at end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Record one accepted collection / receipt and create exactly one payable for
-- that receipt. The PO row lock serializes concurrent receipt attempts.
-- ---------------------------------------------------------------------------
create or replace function private.record_goods_receipt(
  p_purchase_order_id text,
  p_receipt_date date,
  p_receipt_ref text,
  p_supplier_invoice_ref text,
  p_idempotency_key text,
  p_lines jsonb,
  p_due_date date default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_actor_role text;
  v_po public.purchase_orders%rowtype;
  v_supplier public.suppliers%rowtype;
  v_po_line public.purchase_order_lines%rowtype;
  v_product public.products%rowtype;
  v_existing public.goods_receipts%rowtype;
  v_existing_payable public.supplier_payables%rowtype;
  v_line jsonb;
  v_normalized jsonb := '[]'::jsonb;
  v_qty numeric(14,3);
  v_cost numeric(14,2);
  v_line_total numeric(14,2);
  v_already_received numeric(14,3);
  v_total numeric(14,2) := 0;
  v_receipt_id text;
  v_receipt_number text;
  v_payable_id text;
  v_due_date date;
  v_today date := (timezone('Africa/Nairobi', now()))::date;
  v_has_outstanding boolean;
  v_summary text;
  v_before jsonb;
  v_index integer := 0;
  v_expiry date;
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null
     or length(trim(p_idempotency_key)) > 160 then
    raise exception using errcode = '22023', message = 'A valid receipt idempotency key is required.';
  end if;
  if jsonb_typeof(p_lines) <> 'array' then
    raise exception using errcode = '22023', message = 'Receipt lines must be an array.';
  end if;
  if jsonb_array_length(p_lines) = 0 then
    raise exception using errcode = '22023', message = 'Enter at least one accepted purchase line.';
  end if;

  select * into v_po
  from public.purchase_orders
  where id = p_purchase_order_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Purchase order not found.';
  end if;

  if v_po.purpose = 'Bulk Stock Procurement' then
    if not (private.has_permission('inventory.receive') or private.has_permission('procurement.create') or private.has_permission('procurement.approve')) then
      raise exception using errcode = '42501', message = 'Missing inventory.receive permission.';
    end if;
  else
    if not (private.has_permission('procurement.create') or private.has_permission('procurement.approve') or private.has_permission('approvals.approve')) then
      raise exception using errcode = '42501', message = 'Missing procurement receiving permission.';
    end if;
  end if;

  -- A replay with the same key returns the original receipt and payable.
  select * into v_existing
  from public.goods_receipts
  where idempotency_key = trim(p_idempotency_key);
  if found then
    if v_existing.purchase_order_id <> v_po.id then
      raise exception using errcode = '23505', message = 'This idempotency key has already been used for another purchase order.';
    end if;
    select * into v_existing_payable
    from public.supplier_payables
    where goods_receipt_id = v_existing.id;
    return jsonb_build_object(
      'receiptId', v_existing.id,
      'receiptNumber', v_existing.receipt_number,
      'payableId', v_existing_payable.id,
      'payableNumber', v_existing_payable.payable_number,
      'totalKes', v_existing.total_kes,
      'replayed', true
    );
  end if;

  if v_po.status not in ('Issued', 'Receiving', 'Partially Received') then
    raise exception using errcode = '22023', message = 'This purchase order is not open for receiving.';
  end if;
  if p_receipt_date is null or p_receipt_date > v_today then
    raise exception using errcode = '22023', message = 'Enter a valid receipt date that is not in the future.';
  end if;

  select * into v_supplier from public.suppliers where id = v_po.supplier_id;
  if not found then
    raise exception using errcode = '23503', message = 'The purchase-order supplier no longer exists.';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    begin
      v_qty := (v_line->>'quantity')::numeric;
      v_cost := (v_line->>'unit_cost_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid accepted quantities and actual unit costs.';
    end;

    if v_qty <= 0 or v_qty <> round(v_qty, 3)
       or v_cost <= 0 or v_cost <> round(v_cost, 2) then
      raise exception using errcode = '22023', message = 'Accepted quantities must be positive (up to 3 decimals) and actual costs positive (up to 2 decimals).';
    end if;

    begin
      select * into v_po_line
      from public.purchase_order_lines
      where id = (v_line->>'purchase_order_line_id')::uuid
        and purchase_order_id = v_po.id
      for update;
    exception when invalid_text_representation then
      raise exception using errcode = '22023', message = 'A receipt line references an invalid purchase-order line.';
    end;
    if not found then
      raise exception using errcode = '22023', message = 'A receipt line does not belong to this purchase order.';
    end if;

    if exists (
      select 1 from jsonb_array_elements(v_normalized) x
      where x->>'purchase_order_line_id' = v_po_line.id::text
    ) then
      raise exception using errcode = '22023', message = 'A purchase-order line may appear only once per receipt.';
    end if;

    select coalesce(sum(grl.received_quantity), 0)
    into v_already_received
    from public.goods_receipt_lines grl
    where grl.purchase_order_line_id = v_po_line.id;

    if v_qty > v_po_line.ordered_quantity - v_already_received then
      raise exception using errcode = '22023',
        message = format('Accepted quantity exceeds the remaining balance for %s.', v_po_line.product_name);
    end if;

    select * into v_product
    from public.products
    where id = v_po_line.product_id
    for share;
    if not found then
      raise exception using errcode = '23503', message = 'A purchase-order product no longer exists.';
    end if;
    if v_product.status <> 'Active' or v_product.archived_at is not null then
      raise exception using errcode = '22023', message = 'A purchase-order product is no longer active.';
    end if;

    v_expiry := null;
    if nullif(trim(v_line->>'expiry_date'), '') is not null then
      begin
        v_expiry := (v_line->>'expiry_date')::date;
      exception when others then
        raise exception using errcode = '22023', message = 'Enter a valid batch expiry date.';
      end;
    end if;

    if v_po.purpose = 'Bulk Stock Procurement' then
      if v_product.expiry_tracked and v_expiry is null then
        raise exception using errcode = '22023', message = format('An expiry date is required for %s.', v_product.name);
      end if;
      if v_expiry is not null and v_expiry < p_receipt_date then
        raise exception using errcode = '22023', message = format('The expiry date for %s cannot be before the receipt date.', v_product.name);
      end if;
    end if;

    v_line_total := round(v_qty * v_cost, 2);
    v_total := v_total + v_line_total;
    v_normalized := v_normalized || jsonb_build_array(jsonb_build_object(
      'purchase_order_line_id', v_po_line.id,
      'product_id', v_po_line.product_id,
      'product_name', v_po_line.product_name,
      'sku', v_po_line.sku,
      'unit', v_po_line.unit,
      'quantity', v_qty,
      'unit_cost_kes', v_cost,
      'line_total_kes', v_line_total,
      'expiry_date', v_expiry
    ));
  end loop;

  v_total := round(v_total, 2);
  if v_total <= 0 then
    raise exception using errcode = '22023', message = 'The accepted goods total must be positive.';
  end if;

  -- Supplier terms determine due date where they are machine-readable.
  if lower(trim(v_po.payment_terms)) in ('cash on delivery', 'cod', 'immediate', 'due on receipt', 'prepaid', 'prepaid / m-pesa') then
    v_due_date := p_receipt_date;
  elsif v_po.payment_terms ~* '^net[[:space:]]+[0-9]+([[:space:]]+days?)?$' then
    v_due_date := p_receipt_date + substring(v_po.payment_terms from '[0-9]+')::integer;
  elsif v_po.payment_terms ~* '^[0-9]+[[:space:]]+days?$' then
    v_due_date := p_receipt_date + substring(v_po.payment_terms from '[0-9]+')::integer;
  else
    v_due_date := p_due_date;
  end if;
  if v_due_date is null or v_due_date < p_receipt_date then
    raise exception using errcode = '22023', message = 'Enter an agreed due date for the supplier payment terms.';
  end if;

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u join public.roles r on r.id = u.role_id
  where u.id = v_actor;
  v_before := to_jsonb(v_po);

  v_receipt_id := 'GRN-' || lpad(nextval('public.goods_receipt_number_seq')::text, 6, '0');
  v_payable_id := 'AP-' || lpad(nextval('public.supplier_payable_number_seq')::text, 6, '0');

  select string_agg(
    format('%s %s %s', x.value->>'quantity', x.value->>'unit', x.value->>'product_name'),
    ' · ' order by ordinality
  ) into v_summary
  from jsonb_array_elements(v_normalized) with ordinality x(value, ordinality);

  insert into public.goods_receipts (
    id, purchase_order_id, supplier_id, receipt_date, receipt_ref,
    supplier_invoice_ref, received_by, received_by_name, idempotency_key, total_kes
  ) values (
    v_receipt_id, v_po.id, v_po.supplier_id, p_receipt_date,
    nullif(trim(coalesce(p_receipt_ref, '')), ''),
    nullif(trim(coalesce(p_supplier_invoice_ref, '')), ''),
    v_actor, coalesce(v_actor_name, 'Operator'),
    trim(p_idempotency_key), v_total
  );

  for v_line in select value from jsonb_array_elements(v_normalized)
  loop
    insert into public.goods_receipt_lines (
      goods_receipt_id, purchase_order_line_id, product_id,
      product_name, sku, unit, received_quantity, actual_unit_cost_kes,
      line_total_kes, expiry_date
    ) values (
      v_receipt_id, (v_line->>'purchase_order_line_id')::uuid,
      v_line->>'product_id', v_line->>'product_name', v_line->>'sku',
      v_line->>'unit', (v_line->>'quantity')::numeric,
      (v_line->>'unit_cost_kes')::numeric, (v_line->>'line_total_kes')::numeric,
      nullif(v_line->>'expiry_date', '')::date
    );

    -- Bulk stock is posted to the existing FEFO batch table. Direct customer
    -- collections do not enter warehouse stock.
    if v_po.purpose = 'Bulk Stock Procurement' then
      v_index := v_index + 1;
      insert into public.stock_batches (
        id, batch_number, product_id, warehouse_id, bin_code, supplier_id,
        received_date, expiry_date, available_qty, reserved_qty,
        unit_cost_kes, quality_status, fefo_rank
      ) values (
        'SB-' || gen_random_uuid()::text,
        v_po.po_number || '-' || v_receipt_id || '-' || v_index::text,
        v_line->>'product_id', v_po.warehouse_id, 'Receiving', v_po.supplier_id,
        p_receipt_date, nullif(v_line->>'expiry_date', '')::date,
        (v_line->>'quantity')::numeric, 0,
        (v_line->>'unit_cost_kes')::numeric, 'Approved',
        case
          when nullif(v_line->>'expiry_date', '') is not null
           and (nullif(v_line->>'expiry_date', '')::date - p_receipt_date) <= 7 then 1
          else 3
        end
      );
    end if;
  end loop;

  insert into public.supplier_payables (
    id, supplier_id, supplier_name, purchase_order_id, goods_receipt_id,
    po_number, customer_order_number, supplier_invoice_ref, issue_date,
    due_date, total_amount_kes, paid_amount_kes, balance_kes, status,
    goods_collected_date, line_items_summary
  ) values (
    v_payable_id, v_po.supplier_id, v_po.supplier_name, v_po.id, v_receipt_id,
    v_po.po_number, v_po.customer_order_number,
    nullif(trim(coalesce(p_supplier_invoice_ref, '')), ''),
    p_receipt_date, v_due_date, v_total, 0, v_total, 'Unpaid',
    p_receipt_date, coalesce(v_summary, v_po.items_summary)
  );

  insert into public.supplier_payable_lines (
    supplier_payable_id, goods_receipt_line_id, product_id,
    product_name, sku, unit, quantity, unit_cost_kes, line_total_kes
  )
  select
    v_payable_id, grl.id, grl.product_id, grl.product_name,
    grl.sku, grl.unit, grl.received_quantity,
    grl.actual_unit_cost_kes, grl.line_total_kes
  from public.goods_receipt_lines grl
  where grl.goods_receipt_id = v_receipt_id;

  update public.suppliers
  set payable_balance_kes = round(coalesce(payable_balance_kes, 0) + v_total, 2),
      updated_at = now()
  where id = v_po.supplier_id;

  select exists (
    select 1
    from public.purchase_order_lines pol
    where pol.purchase_order_id = v_po.id
      and pol.ordered_quantity > (
        select coalesce(sum(grl.received_quantity), 0)
        from public.goods_receipt_lines grl
        where grl.purchase_order_line_id = pol.id
      )
  ) into v_has_outstanding;

  update public.purchase_orders
  set status = case when v_has_outstanding then 'Partially Received' else 'Completed' end,
      updated_at = now()
  where id = v_po.id
  returning * into v_po;

  select * into v_existing from public.goods_receipts where id = v_receipt_id;
  select * into v_existing_payable from public.supplier_payables where id = v_payable_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Goods Receipt', v_receipt_id,
    case when v_po.purpose = 'Bulk Stock Procurement' then 'Goods received into warehouse stock'
         else 'Goods collected for customer fulfilment' end,
    jsonb_build_object('purchaseOrder', v_before),
    jsonb_build_object(
      'purchaseOrder', to_jsonb(v_po),
      'goodsReceipt', to_jsonb(v_existing),
      'receiptLines', coalesce((
        select jsonb_agg(to_jsonb(grl) order by grl.created_at, grl.id)
        from public.goods_receipt_lines grl where grl.goods_receipt_id = v_receipt_id
      ), '[]'::jsonb),
      'supplierPayable', to_jsonb(v_existing_payable)
    )
  );

  return jsonb_build_object(
    'receiptId', v_receipt_id,
    'receiptNumber', v_receipt_id,
    'payableId', v_payable_id,
    'payableNumber', v_payable_id,
    'totalKes', v_total,
    'dueDate', v_due_date,
    'purchaseOrderStatus', v_po.status,
    'replayed', false
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Close the unreceived balance. Existing receipts and payables remain intact.
-- ---------------------------------------------------------------------------
create or replace function private.close_purchase_order(
  p_purchase_order_id text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_actor_role text;
  v_po public.purchase_orders%rowtype;
  v_before jsonb;
  v_next_status text;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not (
    private.has_permission('procurement.create')
    or private.has_permission('procurement.approve')
    or private.has_permission('approvals.approve')
  ) then
    raise exception using errcode = '42501', message = 'Missing procurement permission to close this purchase balance.';
  end if;
  if v_reason is null then
    raise exception using errcode = '22023', message = 'A reason is required to close the remaining purchase quantity.';
  end if;

  select * into v_po
  from public.purchase_orders
  where id = p_purchase_order_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Purchase order not found.';
  end if;
  if v_po.status not in ('Issued', 'Receiving', 'Partially Received') then
    raise exception using errcode = '22023', message = 'This purchase order has no open quantity to close.';
  end if;

  v_before := to_jsonb(v_po);
  if exists (select 1 from public.goods_receipts where purchase_order_id = v_po.id) then
    v_next_status := 'Closed Short';
  else
    v_next_status := 'Cancelled';
  end if;

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u join public.roles r on r.id = u.role_id
  where u.id = v_actor;

  update public.purchase_orders
  set status = v_next_status, closure_reason = v_reason,
      closed_by = v_actor, closed_at = now(), updated_at = now()
  where id = v_po.id
  returning * into v_po;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Purchase Order', v_po.id,
    'Purchase order balance closed', v_before,
    jsonb_build_object('purchaseOrder', to_jsonb(v_po), 'reason', v_reason)
  );

  return jsonb_build_object('purchaseOrderId', v_po.id, 'status', v_po.status, 'reason', v_reason);
end;
$$;

-- Internal implementations are callable only by authenticated users; each
-- implementation independently checks the active user and permission key.
revoke all on function private.issue_purchase_order(text) from public, anon, authenticated;
revoke all on function private.create_purchase_request(jsonb) from public, anon, authenticated;
revoke all on function private.decide_purchase_request(text, text, text) from public, anon, authenticated;
revoke all on function private.record_goods_receipt(text, date, text, text, text, jsonb, date) from public, anon, authenticated;
revoke all on function private.close_purchase_order(text, text) from public, anon, authenticated;

grant execute on function private.issue_purchase_order(text) to authenticated;
grant execute on function private.create_purchase_request(jsonb) to authenticated;
grant execute on function private.decide_purchase_request(text, text, text) to authenticated;
grant execute on function private.record_goods_receipt(text, date, text, text, text, jsonb, date) to authenticated;
grant execute on function private.close_purchase_order(text, text) to authenticated;

-- Public PostgREST entry points are SECURITY INVOKER wrappers. The privileged
-- implementation remains in private, with explicit EXECUTE grants above.
create or replace function public.create_purchase_request(p_payload jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.create_purchase_request(p_payload); $$;

create or replace function public.issue_purchase_order(p_purchase_request_id text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.issue_purchase_order(p_purchase_request_id); $$;

create or replace function public.decide_purchase_request(
  p_purchase_request_id text,
  p_decision text,
  p_comment text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.decide_purchase_request(p_purchase_request_id, p_decision, p_comment); $$;

create or replace function public.record_goods_receipt(
  p_purchase_order_id text,
  p_receipt_date date,
  p_receipt_ref text,
  p_supplier_invoice_ref text,
  p_idempotency_key text,
  p_lines jsonb,
  p_due_date date default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.record_goods_receipt(
  p_purchase_order_id, p_receipt_date, p_receipt_ref,
  p_supplier_invoice_ref, p_idempotency_key, p_lines, p_due_date
); $$;

create or replace function public.close_purchase_order(
  p_purchase_order_id text,
  p_reason text
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.close_purchase_order(p_purchase_order_id, p_reason); $$;

revoke all on function public.create_purchase_request(jsonb) from public, anon;
revoke all on function public.issue_purchase_order(text) from public, anon;
revoke all on function public.decide_purchase_request(text, text, text) from public, anon;
revoke all on function public.record_goods_receipt(text, date, text, text, text, jsonb, date) from public, anon;
revoke all on function public.close_purchase_order(text, text) from public, anon;

grant execute on function public.create_purchase_request(jsonb) to authenticated;
grant execute on function public.issue_purchase_order(text) to authenticated;
grant execute on function public.decide_purchase_request(text, text, text) to authenticated;
grant execute on function public.record_goods_receipt(text, date, text, text, text, jsonb, date) to authenticated;
grant execute on function public.close_purchase_order(text, text) to authenticated;

comment on function public.create_purchase_request(jsonb) is
  'Creates a validated purchase request; requests below KES 250,000 are auto-approved and issued atomically.';
comment on function public.issue_purchase_order(text) is
  'Issues an immutable purchase order from an approved request.';
comment on function public.decide_purchase_request(text, text, text) is
  'Records an approval or rejection decision for a purchase request awaiting approval.';
comment on function public.record_goods_receipt(text, date, text, text, text, jsonb, date) is
  'Records an idempotent partial or complete goods receipt and creates one supplier payable for accepted goods.';
comment on function public.close_purchase_order(text, text) is
  'Closes an outstanding purchase-order balance without deleting prior receipts or payables.';

commit;
