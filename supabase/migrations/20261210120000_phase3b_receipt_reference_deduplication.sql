-- Phase 3B.2.2: supplier invoice identity and multi-receipt allocation.
-- A supplier invoice is unique per supplier, but may cover multiple partial
-- goods receipts. Each invoice owns one supplier payable; receipt-level lines
-- are accumulated against that payable. A missing invoice reference creates a
-- receipt-scoped invoice record so the payable ledger remains uniform.
begin;

-- Refuse to silently rewrite existing financial history. If duplicate supplier
-- invoice references already exist, reconcile those payable records explicitly
-- before applying this migration. Duplicate receipt references are also unsafe.
do $preflight$
begin
  if exists (
    select 1
    from public.goods_receipts
    where nullif(btrim(receipt_ref), '') is not null
    group by supplier_id, lower(btrim(receipt_ref))
    having count(*) > 1
  ) then
    raise exception using
      errcode = '23505',
      message = 'Duplicate supplier receipt references already exist. Reconcile the affected goods receipts before applying this migration.';
  end if;

  if exists (
    select 1
    from public.goods_receipts
    where nullif(btrim(supplier_invoice_ref), '') is not null
    group by supplier_id, lower(btrim(supplier_invoice_ref))
    having count(*) > 1
  ) then
    raise exception using
      errcode = '23505',
      message = 'Duplicate supplier invoice references already exist across historical receipts. Reconcile and consolidate their payable history before applying this migration.';
  end if;
end;
$preflight$;

create table public.supplier_invoices (
  id text primary key,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  invoice_ref text,
  invoice_ref_normalized text generated always as (
    nullif(lower(btrim(invoice_ref)), '')
  ) stored,
  first_receipt_date date not null,
  due_date date not null,
  created_at timestamptz not null default now()
);

create unique index supplier_invoices_supplier_ref_uidx
  on public.supplier_invoices (supplier_id, invoice_ref_normalized)
  where invoice_ref_normalized is not null;

create index supplier_invoices_supplier_date_idx
  on public.supplier_invoices (supplier_id, first_receipt_date desc);

alter table public.goods_receipts
  add column supplier_invoice_id text;

alter table public.supplier_payables
  add column supplier_invoice_id text;

-- Backfill one invoice identity for every historical receipt/payable pair.
-- The preflight above guarantees the supplier invoice reference is unambiguous.
insert into public.supplier_invoices (
  id, supplier_id, invoice_ref, first_receipt_date, due_date
)
select
  'SI-' || gr.id,
  gr.supplier_id,
  nullif(btrim(gr.supplier_invoice_ref), ''),
  gr.receipt_date,
  coalesce(sp.due_date, gr.receipt_date)
from public.goods_receipts gr
left join public.supplier_payables sp on sp.goods_receipt_id = gr.id;

update public.goods_receipts gr
set supplier_invoice_id = 'SI-' || gr.id;

update public.supplier_payables sp
set supplier_invoice_id = 'SI-' || sp.goods_receipt_id;

alter table public.goods_receipts
  alter column supplier_invoice_id set not null;

alter table public.goods_receipts
  add constraint goods_receipts_supplier_invoice_fk
  foreign key (supplier_invoice_id)
  references public.supplier_invoices(id)
  on delete restrict;

alter table public.supplier_payables
  alter column supplier_invoice_id set not null;

alter table public.supplier_payables
  add constraint supplier_payables_supplier_invoice_fk
  foreign key (supplier_invoice_id)
  references public.supplier_invoices(id)
  on delete restrict;

-- One payable per supplier invoice. goods_receipt_id remains as the legacy
-- anchor to the first receipt; all actual allocations are represented by
-- supplier_invoice_id on goods_receipts and supplier_payable_lines.
alter table public.supplier_payables
  drop constraint if exists supplier_payables_goods_receipt_id_key;

create unique index supplier_payables_invoice_uidx
  on public.supplier_payables (supplier_invoice_id);

alter table public.supplier_invoices enable row level security;
revoke all on table public.supplier_invoices from public, anon, authenticated;
grant select on table public.supplier_invoices to authenticated;

create policy supplier_invoices_select
on public.supplier_invoices for select to authenticated
using (
  (select private.has_permission('finance.view'))
  or (select private.has_permission('procurement.view'))
);

-- Receipt references are unique per supplier, case-insensitively and after
-- trimming. Invoice references are unique on supplier_invoices, not receipts,
-- so several receipts can legitimately point to one invoice.
create unique index goods_receipts_supplier_receipt_ref_uidx
  on public.goods_receipts (supplier_id, lower(btrim(receipt_ref)))
  where nullif(btrim(receipt_ref), '') is not null;

comment on table public.supplier_invoices is
  'Supplier invoice identity. One supplier invoice can be linked to multiple partial goods receipts and owns one payable.';
comment on column public.goods_receipts.supplier_invoice_id is
  'Invoice-level association; multiple partial receipts may reference the same supplier invoice.';
comment on column public.supplier_payables.goods_receipt_id is
  'Legacy first-receipt anchor. Use supplier_invoice_id and goods_receipts.supplier_invoice_id for the complete invoice allocation.';
comment on column public.supplier_payables.supplier_invoice_id is
  'One payable is maintained per supplier invoice, aggregating all linked receipt lines.';

-- Install the complete hardened receipt workflow directly. This avoids
-- pg_get_functiondef text matching and keeps the implementation reviewable.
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
  v_invoice public.supplier_invoices%rowtype;
  v_invoice_id text;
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
  if jsonb_typeof(p_lines) is distinct from 'array' then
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
    if not (private.has_permission('inventory.receive') or private.has_permission('procurement.create') or private.has_permission('procurement.approve') or private.has_permission('approvals.approve')) then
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
    where supplier_invoice_id = v_existing.supplier_invoice_id;
    return jsonb_build_object(
      'receiptId', v_existing.id,
      'receiptNumber', v_existing.receipt_number,
      'supplierInvoiceId', v_existing.supplier_invoice_id,
      'supplierInvoiceRef', v_existing.supplier_invoice_ref,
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

  if nullif(btrim(p_receipt_ref), '') is not null and exists (
    select 1 from public.goods_receipts gr
    where gr.supplier_id = v_po.supplier_id
      and lower(btrim(gr.receipt_ref)) = lower(btrim(p_receipt_ref))
  ) then
    raise exception using errcode = '23505',
      message = 'This supplier receipt reference has already been recorded.';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(v_line) is distinct from 'object' then
      raise exception using errcode = '22023', message = 'Each receipt line must be an object.';
    end if;

    begin
      v_qty := (v_line->>'quantity')::numeric;
      v_cost := (v_line->>'unit_cost_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid accepted quantities and actual unit costs.';
    end;

    if v_qty is null or v_cost is null
       or v_qty <= 0 or v_qty <> round(v_qty, 3)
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

  -- A referenced invoice is shared across partial receipts. A receipt without
  -- an invoice reference gets its own invoice identity and payable.
  if nullif(btrim(p_supplier_invoice_ref), '') is not null then
    insert into public.supplier_invoices (
      id, supplier_id, invoice_ref, first_receipt_date, due_date
    ) values (
      'SI-' || gen_random_uuid()::text, v_po.supplier_id,
      btrim(p_supplier_invoice_ref), p_receipt_date, v_due_date
    )
    on conflict (supplier_id, invoice_ref_normalized)
      where invoice_ref_normalized is not null do nothing;

    select * into v_invoice
    from public.supplier_invoices
    where supplier_id = v_po.supplier_id
      and invoice_ref_normalized = lower(btrim(p_supplier_invoice_ref))
    for update;
  else
    insert into public.supplier_invoices (
      id, supplier_id, invoice_ref, first_receipt_date, due_date
    ) values (
      'SI-' || gen_random_uuid()::text, v_po.supplier_id,
      null, p_receipt_date, v_due_date
    )
    returning * into v_invoice;
  end if;

  if v_invoice.id is null then
    raise exception using errcode = '23503',
      message = 'Unable to resolve the supplier invoice for this receipt.';
  end if;
  v_invoice_id := v_invoice.id;
  -- The first receipt establishes the invoice due date; later receipts retain it.
  v_due_date := v_invoice.due_date;

  select string_agg(
    format('%s %s %s', x.value->>'quantity', x.value->>'unit', x.value->>'product_name'),
    ' · ' order by ordinality
  ) into v_summary
  from jsonb_array_elements(v_normalized) with ordinality x(value, ordinality);

  insert into public.goods_receipts (
    id, purchase_order_id, supplier_id, receipt_date, receipt_ref,
    supplier_invoice_ref, supplier_invoice_id, received_by, received_by_name, idempotency_key, total_kes
  ) values (
    v_receipt_id, v_po.id, v_po.supplier_id, p_receipt_date,
    nullif(trim(coalesce(p_receipt_ref, '')), ''),
    nullif(trim(coalesce(p_supplier_invoice_ref, '')), ''),
    v_invoice_id, v_actor, coalesce(v_actor_name, 'Operator'),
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

  select * into v_existing_payable
  from public.supplier_payables
  where supplier_invoice_id = v_invoice_id
  for update;

  if found then
    v_payable_id := v_existing_payable.id;
    update public.supplier_payables
    set total_amount_kes = total_amount_kes + v_total,
        balance_kes = (total_amount_kes + v_total) - paid_amount_kes,
        status = case
          when paid_amount_kes = 0 then 'Unpaid'
          when paid_amount_kes < total_amount_kes + v_total then 'Partially Paid'
          else 'Paid'
        end,
        line_items_summary = concat_ws(' · ', nullif(btrim(line_items_summary), ''), coalesce(v_summary, v_po.items_summary))
    where id = v_payable_id;
  else
    insert into public.supplier_payables (
      id, supplier_id, supplier_name, purchase_order_id, goods_receipt_id, supplier_invoice_id,
      po_number, customer_order_number, supplier_invoice_ref, issue_date,
      due_date, total_amount_kes, paid_amount_kes, balance_kes, status,
      goods_collected_date, line_items_summary
    ) values (
      v_payable_id, v_po.supplier_id, v_po.supplier_name, v_po.id, v_receipt_id, v_invoice_id,
      v_po.po_number, v_po.customer_order_number,
      nullif(trim(coalesce(p_supplier_invoice_ref, '')), ''),
      v_invoice.first_receipt_date, v_due_date, v_total, 0, v_total, 'Unpaid',
      p_receipt_date, coalesce(v_summary, v_po.items_summary)
    );
  end if;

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
  select * into v_existing_payable from public.supplier_payables where supplier_invoice_id = v_invoice_id;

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
      'supplierInvoice', to_jsonb(v_invoice),
      'supplierPayable', to_jsonb(v_existing_payable)
    )
  );

  return jsonb_build_object(
    'receiptId', v_receipt_id,
    'receiptNumber', v_receipt_id,
    'supplierInvoiceId', v_invoice_id,
    'supplierInvoiceRef', v_invoice.invoice_ref,
    'payableId', v_payable_id,
    'payableNumber', v_payable_id,
    'totalKes', v_total,
    'dueDate', v_due_date,
    'purchaseOrderStatus', v_po.status,
    'replayed', false
  );
end;
$$;


revoke all on function private.record_goods_receipt(text, date, text, text, text, jsonb, date) from public, anon, authenticated;
grant execute on function private.record_goods_receipt(text, date, text, text, text, jsonb, date) to authenticated;

comment on function private.record_goods_receipt(text,date,text,text,text,jsonb,date) is
  'Records an idempotent receipt, links it to a supplier invoice, aggregates multiple partial receipts into one invoice-level payable, and posts bulk stock atomically.';

commit;
