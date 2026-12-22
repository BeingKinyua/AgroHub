-- Phase 3B.1: procurement data foundation.
-- Creates normalized requisitions, purchase orders, receipts and receipt-based
-- supplier payables. Workflow RPCs and application integration follow in 3B.2.
begin;

create sequence if not exists public.procurement_request_number_seq;
create sequence if not exists public.purchase_order_number_seq;
create sequence if not exists public.goods_receipt_number_seq;
create sequence if not exists public.supplier_payable_number_seq;

create table if not exists public.purchase_requests (
  id text primary key default ('PR-' || lpad(nextval('public.procurement_request_number_seq')::text, 6, '0')),
  pr_number text generated always as (id) stored unique,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  supplier_name text not null,
  purpose text not null check (purpose in ('Direct Customer Fulfillment', 'Bulk Stock Procurement')),
  customer_order_id text references public.orders(id) on delete restrict,
  customer_order_number text,
  warehouse_id text references public.warehouses(id) on delete restrict,
  warehouse_name text,
  expected_date date not null,
  payment_terms text not null,
  total_kes numeric(14,2) not null check (total_kes > 0),
  items_summary text not null,
  status text not null default 'Pending Approval'
    check (status in ('Pending Approval', 'Approved', 'Rejected', 'Converted', 'Cancelled')),
  approval_required boolean not null default false,
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_by_name text not null,
  requested_by_role text not null,
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  approval_comment text,
  rejected_by uuid references auth.users(id) on delete restrict,
  rejected_at timestamptz,
  rejection_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchase_requests_fulfilment_target_check check (
    (purpose = 'Direct Customer Fulfillment' and customer_order_id is not null and warehouse_id is null)
    or
    (purpose = 'Bulk Stock Procurement' and customer_order_id is null and warehouse_id is not null)
  )
);

create index if not exists purchase_requests_status_date_idx
  on public.purchase_requests (status, created_at desc);
create index if not exists purchase_requests_supplier_idx
  on public.purchase_requests (supplier_id, created_at desc);
create index if not exists purchase_requests_customer_order_idx
  on public.purchase_requests (customer_order_id) where customer_order_id is not null;

create table if not exists public.purchase_request_lines (
  id uuid primary key default gen_random_uuid(),
  purchase_request_id text not null references public.purchase_requests(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  supplier_offering_id uuid not null references public.supplier_offerings(id) on delete restrict,
  customer_order_line_id text,
  product_name text not null,
  sku text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  quantity numeric(14,3) not null check (quantity > 0),
  quoted_unit_cost_kes numeric(14,2) not null check (quoted_unit_cost_kes > 0),
  line_total_kes numeric(14,2) not null check (line_total_kes > 0),
  created_at timestamptz not null default now(),
  unique (purchase_request_id, product_id, customer_order_line_id)
);

create unique index if not exists purchase_request_lines_selection_uidx
  on public.purchase_request_lines (purchase_request_id, product_id, coalesce(customer_order_line_id, ''));

create index if not exists purchase_request_lines_request_idx
  on public.purchase_request_lines (purchase_request_id);
create index if not exists purchase_request_lines_product_idx
  on public.purchase_request_lines (product_id);

create table if not exists public.purchase_orders (
  id text primary key default ('PO-' || lpad(nextval('public.purchase_order_number_seq')::text, 6, '0')),
  po_number text generated always as (id) stored unique,
  purchase_request_id text not null unique references public.purchase_requests(id) on delete restrict,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  supplier_name text not null,
  purpose text not null check (purpose in ('Direct Customer Fulfillment', 'Bulk Stock Procurement')),
  customer_order_id text references public.orders(id) on delete restrict,
  customer_order_number text,
  warehouse_id text references public.warehouses(id) on delete restrict,
  warehouse_name text,
  expected_date date not null,
  payment_terms text not null,
  total_kes numeric(14,2) not null check (total_kes > 0),
  items_summary text not null,
  status text not null default 'Issued'
    check (status in ('Issued', 'Receiving', 'Partially Received', 'Completed', 'Closed Short', 'Cancelled')),
  issued_by uuid not null references auth.users(id) on delete restrict,
  issued_at timestamptz not null default now(),
  closure_reason text,
  closed_by uuid references auth.users(id) on delete restrict,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchase_orders_fulfilment_target_check check (
    (purpose = 'Direct Customer Fulfillment' and customer_order_id is not null and warehouse_id is null)
    or
    (purpose = 'Bulk Stock Procurement' and customer_order_id is null and warehouse_id is not null)
  )
);

create index if not exists purchase_orders_status_expected_idx
  on public.purchase_orders (status, expected_date);
create index if not exists purchase_orders_supplier_idx
  on public.purchase_orders (supplier_id, created_at desc);
create index if not exists purchase_orders_customer_order_idx
  on public.purchase_orders (customer_order_id) where customer_order_id is not null;

create table if not exists public.purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id text not null references public.purchase_orders(id) on delete restrict,
  purchase_request_line_id uuid not null unique references public.purchase_request_lines(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  supplier_offering_id uuid not null references public.supplier_offerings(id) on delete restrict,
  customer_order_line_id text,
  product_name text not null,
  sku text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  ordered_quantity numeric(14,3) not null check (ordered_quantity > 0),
  quoted_unit_cost_kes numeric(14,2) not null check (quoted_unit_cost_kes > 0),
  line_total_kes numeric(14,2) not null check (line_total_kes > 0),
  created_at timestamptz not null default now()
);

create index if not exists purchase_order_lines_order_idx
  on public.purchase_order_lines (purchase_order_id);
create index if not exists purchase_order_lines_product_idx
  on public.purchase_order_lines (product_id);

create table if not exists public.goods_receipts (
  id text primary key default ('GRN-' || lpad(nextval('public.goods_receipt_number_seq')::text, 6, '0')),
  receipt_number text generated always as (id) stored unique,
  purchase_order_id text not null references public.purchase_orders(id) on delete restrict,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  receipt_date date not null,
  receipt_ref text,
  supplier_invoice_ref text,
  received_by uuid not null references auth.users(id) on delete restrict,
  received_by_name text not null,
  idempotency_key text not null unique,
  total_kes numeric(14,2) not null check (total_kes > 0),
  created_at timestamptz not null default now()
);

create index if not exists goods_receipts_po_date_idx
  on public.goods_receipts (purchase_order_id, receipt_date desc);
create index if not exists goods_receipts_supplier_date_idx
  on public.goods_receipts (supplier_id, receipt_date desc);

create table if not exists public.goods_receipt_lines (
  id uuid primary key default gen_random_uuid(),
  goods_receipt_id text not null references public.goods_receipts(id) on delete restrict,
  purchase_order_line_id uuid not null references public.purchase_order_lines(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  product_name text not null,
  sku text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  received_quantity numeric(14,3) not null check (received_quantity > 0),
  actual_unit_cost_kes numeric(14,2) not null check (actual_unit_cost_kes > 0),
  line_total_kes numeric(14,2) not null check (line_total_kes > 0),
  expiry_date date,
  created_at timestamptz not null default now()
);

create unique index if not exists goods_receipt_lines_receipt_po_line_uidx
  on public.goods_receipt_lines (goods_receipt_id, purchase_order_line_id);

create index if not exists goods_receipt_lines_receipt_idx
  on public.goods_receipt_lines (goods_receipt_id);
create index if not exists goods_receipt_lines_po_line_idx
  on public.goods_receipt_lines (purchase_order_line_id);

create table if not exists public.supplier_payables (
  id text primary key default ('AP-' || lpad(nextval('public.supplier_payable_number_seq')::text, 6, '0')),
  payable_number text generated always as (id) stored unique,
  supplier_id text not null references public.suppliers(id) on delete restrict,
  supplier_name text not null,
  purchase_order_id text not null references public.purchase_orders(id) on delete restrict,
  goods_receipt_id text not null unique references public.goods_receipts(id) on delete restrict,
  po_number text not null,
  customer_order_number text,
  supplier_invoice_ref text,
  issue_date date not null,
  due_date date not null,
  total_amount_kes numeric(14,2) not null check (total_amount_kes > 0),
  paid_amount_kes numeric(14,2) not null default 0 check (paid_amount_kes >= 0),
  balance_kes numeric(14,2) not null check (balance_kes >= 0),
  status text not null default 'Unpaid'
    check (status in ('Unpaid', 'Partially Paid', 'Paid', 'Overdue')),
  goods_collected_date date not null,
  line_items_summary text not null,
  created_at timestamptz not null default now(),
  constraint supplier_payables_balance_check check (
    paid_amount_kes <= total_amount_kes
    and balance_kes = total_amount_kes - paid_amount_kes
  )
);

create index if not exists supplier_payables_supplier_due_idx
  on public.supplier_payables (supplier_id, due_date);
create index if not exists supplier_payables_status_due_idx
  on public.supplier_payables (status, due_date);

create table if not exists public.supplier_payable_lines (
  id uuid primary key default gen_random_uuid(),
  supplier_payable_id text not null references public.supplier_payables(id) on delete restrict,
  goods_receipt_line_id uuid not null unique references public.goods_receipt_lines(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  product_name text not null,
  sku text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  quantity numeric(14,3) not null check (quantity > 0),
  unit_cost_kes numeric(14,2) not null check (unit_cost_kes > 0),
  line_total_kes numeric(14,2) not null check (line_total_kes > 0),
  created_at timestamptz not null default now()
);

create index if not exists supplier_payable_lines_payable_idx
  on public.supplier_payable_lines (supplier_payable_id);

create table if not exists public.procurement_approval_events (
  id uuid primary key default gen_random_uuid(),
  purchase_request_id text not null references public.purchase_requests(id) on delete restrict,
  decision text not null check (decision in ('Approved', 'Rejected')),
  decided_by uuid not null references auth.users(id) on delete restrict,
  decided_by_name text not null,
  comment text,
  decided_at timestamptz not null default now()
);

create index if not exists procurement_approval_events_request_idx
  on public.procurement_approval_events (purchase_request_id, decided_at desc);

-- All procurement records are read through permission-scoped RLS. Mutations
-- are intentionally withheld from direct client table access and will be
-- exposed through validated, transactional RPCs in Phase 3B.2.
alter table public.purchase_requests enable row level security;
alter table public.purchase_request_lines enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_lines enable row level security;
alter table public.goods_receipts enable row level security;
alter table public.goods_receipt_lines enable row level security;
alter table public.supplier_payables enable row level security;
alter table public.supplier_payable_lines enable row level security;
alter table public.procurement_approval_events enable row level security;

revoke all on table
  public.purchase_requests, public.purchase_request_lines,
  public.purchase_orders, public.purchase_order_lines,
  public.goods_receipts, public.goods_receipt_lines,
  public.supplier_payables, public.supplier_payable_lines,
  public.procurement_approval_events
from public, anon, authenticated;

grant select on table
  public.purchase_requests, public.purchase_request_lines,
  public.purchase_orders, public.purchase_order_lines,
  public.goods_receipts, public.goods_receipt_lines,
  public.procurement_approval_events
to authenticated;

grant select on table
  public.supplier_payables, public.supplier_payable_lines
to authenticated;

create policy procurement_requests_select
on public.purchase_requests for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_request_lines_select
on public.purchase_request_lines for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_orders_select
on public.purchase_orders for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_order_lines_select
on public.purchase_order_lines for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_receipts_select
on public.goods_receipts for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_receipt_lines_select
on public.goods_receipt_lines for select to authenticated
using ((select private.has_permission('procurement.view')));

create policy procurement_approval_events_select
on public.procurement_approval_events for select to authenticated
using (
  (select private.has_permission('procurement.view'))
  or (select private.has_permission('approvals.view'))
);

create policy supplier_payables_select
on public.supplier_payables for select to authenticated
using (
  (select private.has_permission('finance.view'))
  or (select private.has_permission('procurement.view'))
);

create policy supplier_payable_lines_select
on public.supplier_payable_lines for select to authenticated
using (
  (select private.has_permission('finance.view'))
  or (select private.has_permission('procurement.view'))
);

comment on table public.purchase_requests is
  'Procurement requisitions. Approval is separate from purchase-order issuance.';
comment on table public.purchase_orders is
  'Issued supplier commitments derived from approved purchase requests.';
comment on table public.goods_receipts is
  'Immutable collection/receiving events. A partial receipt is a separate record.';
comment on table public.supplier_payables is
  'One payable per accepted goods receipt; no liability is created merely by issuing a PO.';

commit;
