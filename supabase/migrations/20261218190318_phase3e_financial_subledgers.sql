-- Phase 3E.1: durable AR/AP subledgers and cash application.
-- Intentionally local-first. Existing supplier receipt amounts remain source of AP.
begin;

create sequence public.finance_customer_invoice_sequence start 1;
revoke all on sequence public.finance_customer_invoice_sequence from public, anon, authenticated;

create table public.finance_customer_invoices (
 id uuid primary key default gen_random_uuid(),
 invoice_number text not null unique,
 handoff_id uuid not null unique references public.delivery_billing_handoffs(id) on delete restrict,
 pod_id uuid not null unique references public.delivery_pods(id) on delete restrict,
 order_id text not null references public.orders(id) on delete restrict,
 customer_id text not null references public.customers(id) on delete restrict,
 issue_date date not null,
 due_date date not null,
 payment_terms text not null,
 currency text not null default 'KES' check (currency='KES'),
 subtotal_kes numeric(16,2) not null check (subtotal_kes>0),
 paid_amount_kes numeric(16,2) not null default 0 check (paid_amount_kes>=0),
 balance_kes numeric(16,2) generated always as (subtotal_kes-paid_amount_kes) stored,
 status text not null default 'Issued' check(status in ('Issued','Partially Paid','Paid')),
 issued_by uuid not null references auth.users(id),
 issued_at timestamptz not null default now(),
 check (paid_amount_kes<=subtotal_kes),
 check (due_date>=issue_date),
 check ((paid_amount_kes=0 and status='Issued') or
        (paid_amount_kes>0 and paid_amount_kes<subtotal_kes and status='Partially Paid') or
        (paid_amount_kes=subtotal_kes and status='Paid'))
);
create index finance_invoices_customer_due on public.finance_customer_invoices(customer_id,due_date,id);
create index finance_invoices_open_due on public.finance_customer_invoices(due_date,id) where status<>'Paid';

create table public.finance_customer_invoice_lines (
 id uuid primary key default gen_random_uuid(),
 invoice_id uuid not null references public.finance_customer_invoices(id) on delete restrict,
 handoff_line_id uuid not null unique references public.delivery_billing_handoff_lines(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 product_id text not null references public.products(id) on delete restrict,
 product_name text not null,
 sku text not null,
 unit text not null,
 quantity numeric(14,3) not null check(quantity>0),
 unit_price_kes numeric(16,2) not null check(unit_price_kes>0),
 line_total_kes numeric(16,2) not null check(line_total_kes>0)
);
create index finance_invoice_lines_invoice on public.finance_customer_invoice_lines(invoice_id);

create table public.finance_payments (
 id uuid primary key default gen_random_uuid(),
 direction text not null check(direction in ('Customer Receipt','Supplier Disbursement')),
 customer_id text references public.customers(id) on delete restrict,
 supplier_id text references public.suppliers(id) on delete restrict,
 reference text not null check(length(btrim(reference)) between 2 and 160),
 reference_normalized text generated always as (upper(btrim(reference))) stored,
 method text not null check(method in ('M-Pesa Paybill','M-Pesa Till','Bank EFT / RTGS','Corporate Cheque','Cash','Other')),
 payment_date date not null,
 amount_kes numeric(16,2) not null check(amount_kes>0),
 allocated_kes numeric(16,2) not null default 0 check(allocated_kes>=0),
 unapplied_kes numeric(16,2) generated always as (amount_kes-allocated_kes) stored,
 status text not null default 'Posted' check(status in ('Posted','Reconciled')),
 bank_statement_ref text,
 reconciliation_notes text,
 recorded_by uuid not null references auth.users(id),
 recorded_at timestamptz not null default now(),
 reconciled_by uuid references auth.users(id),
 reconciled_at timestamptz,
 unique(direction,reference_normalized),
 check(allocated_kes<=amount_kes),
 check((direction='Customer Receipt' and customer_id is not null and supplier_id is null) or
       (direction='Supplier Disbursement' and supplier_id is not null and customer_id is null)),
 check((status='Posted' and reconciled_at is null and reconciled_by is null and bank_statement_ref is null)
    or (status='Reconciled' and reconciled_at is not null and reconciled_by is not null
      and length(btrim(bank_statement_ref))>=2))
);
create index finance_payments_customer on public.finance_payments(customer_id,payment_date desc);
create index finance_payments_supplier on public.finance_payments(supplier_id,payment_date desc);

create table public.finance_payment_allocations (
 id uuid primary key default gen_random_uuid(),
 payment_id uuid not null references public.finance_payments(id) on delete restrict,
 invoice_id uuid references public.finance_customer_invoices(id) on delete restrict,
 supplier_payable_id text references public.supplier_payables(id) on delete restrict,
 amount_kes numeric(16,2) not null check(amount_kes>0),
 allocated_at timestamptz not null default now(),
 allocated_by uuid not null references auth.users(id),
 check((invoice_id is not null and supplier_payable_id is null) or
       (invoice_id is null and supplier_payable_id is not null)),
 unique(payment_id,invoice_id),
 unique(payment_id,supplier_payable_id)
);
create index finance_allocations_invoice on public.finance_payment_allocations(invoice_id);
create index finance_allocations_payable on public.finance_payment_allocations(supplier_payable_id);

create table public.finance_operation_requests (
 id uuid primary key default gen_random_uuid(),
 actor_id uuid not null references auth.users(id),
 idempotency_key text not null check(length(btrim(idempotency_key)) between 1 and 160),
 action text not null check(action in (
  'issue_invoice','record_customer_receipt','record_supplier_disbursement','allocate_payment',
  'reconcile_payment'
 )),
 request_payload jsonb not null,
 response_payload jsonb not null,
 created_at timestamptz not null default now(),
 unique(actor_id,idempotency_key)
);
create index finance_operation_audit_created on public.finance_operation_requests(created_at desc);

-- Never allow direct finance writes from the Data API. Transactional RPC owns them.
alter table public.finance_customer_invoices enable row level security;
alter table public.finance_customer_invoice_lines enable row level security;
alter table public.finance_payments enable row level security;
alter table public.finance_payment_allocations enable row level security;
alter table public.finance_operation_requests enable row level security;
revoke all on public.finance_customer_invoices,public.finance_customer_invoice_lines,
 public.finance_payments,public.finance_payment_allocations,public.finance_operation_requests
 from public,anon,authenticated;
grant select on public.finance_customer_invoices,public.finance_customer_invoice_lines,
 public.finance_payments,public.finance_payment_allocations
 to authenticated;
create policy finance_customer_invoices_read on public.finance_customer_invoices
 for select to authenticated using ((select private.has_permission('finance.view')));
create policy finance_customer_invoice_lines_read on public.finance_customer_invoice_lines
 for select to authenticated using ((select private.has_permission('finance.view')));
create policy finance_payments_read on public.finance_payments
 for select to authenticated using ((select private.has_permission('finance.view')));
create policy finance_allocations_read on public.finance_payment_allocations
 for select to authenticated using ((select private.has_permission('finance.view')));
-- Idempotency request payloads are private, deliberately no client-facing read policy.

comment on table public.finance_customer_invoices is
 'Immutable amount and provenance per verified accepted-quantity billing handoff, with mutable cash application only.';
comment on table public.finance_payments is
 'Manually recorded cash events, not verified bank settlements until reconciled.';
comment on table public.finance_payment_allocations is
 'Exact AR/AP document applications. No cash value is invented or deducted twice.';
commit;
