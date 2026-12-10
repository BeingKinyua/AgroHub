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
  invoice_date date not null,
  due_date date not null,
  created_at timestamptz not null default now()
);

create unique index supplier_invoices_supplier_ref_uidx
  on public.supplier_invoices (supplier_id, invoice_ref_normalized)
  where invoice_ref_normalized is not null;

create index supplier_invoices_supplier_date_idx
  on public.supplier_invoices (supplier_id, invoice_date desc);

alter table public.goods_receipts
  add column supplier_invoice_id text;

alter table public.supplier_payables
  add column supplier_invoice_id text;

-- Backfill one invoice identity for every historical receipt/payable pair.
-- The preflight above guarantees the supplier invoice reference is unambiguous.
insert into public.supplier_invoices (
  id, supplier_id, invoice_ref, invoice_date, due_date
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

-- Patch the existing hardened receipt workflow without replacing its validation,
-- authorization, stock posting, PO locking, audit, or idempotency behaviour.
do $patch$
declare
  v_definition text;
  v_original text;
  v_old text;
  v_new text;
begin
  v_definition := pg_get_functiondef(
    'private.record_goods_receipt(text,date,text,text,text,jsonb,date)'::regprocedure
  );
  v_original := v_definition;

  v_old := '  v_existing_payable public.supplier_payables%rowtype;';
  v_new := v_old || E'\n  v_invoice public.supplier_invoices%rowtype;\n  v_invoice_id text;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate receipt payable declaration for invoice-level patch.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '    select * into v_existing_payable\n    from public.supplier_payables\n    where goods_receipt_id = v_existing.id;';
  v_new := '    select * into v_existing_payable\n    from public.supplier_payables\n    where supplier_invoice_id = v_existing.supplier_invoice_id;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate idempotent replay payable lookup.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);


  v_old := '      ''receiptNumber'', v_existing.receipt_number,\n      ''payableId'', v_existing_payable.id,';
  v_new := '      ''receiptNumber'', v_existing.receipt_number,\n      ''supplierInvoiceId'', v_existing.supplier_invoice_id,\n      ''supplierInvoiceRef'', v_existing.supplier_invoice_ref,\n      ''payableId'', v_existing_payable.id,';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate idempotent replay response fields.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  select * into v_supplier from public.suppliers where id = v_po.supplier_id;\n  if not found then\n    raise exception using errcode = ''23503'', message = ''The purchase-order supplier no longer exists.'';\n  end if;';
  v_new := v_old || E'\n\n  if nullif(btrim(p_receipt_ref), '''') is not null and exists (\n    select 1 from public.goods_receipts gr\n    where gr.supplier_id = v_po.supplier_id\n      and lower(btrim(gr.receipt_ref)) = lower(btrim(p_receipt_ref))\n  ) then\n    raise exception using errcode = ''23505'',\n      message = ''This supplier receipt reference has already been recorded.'';\n  end if;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate supplier lookup for receipt-reference validation.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  v_receipt_id := ''GRN-'' || lpad(nextval(''public.goods_receipt_number_seq'')::text, 6, ''0'');\n  v_payable_id := ''AP-'' || lpad(nextval(''public.supplier_payable_number_seq'')::text, 6, ''0'');';
  v_new := v_old || E'\n\n  -- Resolve or create the supplier invoice identity. The partial unique index\n  -- arbitrates concurrent receipts using the same normalized invoice ref.\n  if nullif(btrim(p_supplier_invoice_ref), '''') is not null then\n    insert into public.supplier_invoices (id, supplier_id, invoice_ref, invoice_date, due_date)\n    values (''SI-'' || gen_random_uuid()::text, v_po.supplier_id, btrim(p_supplier_invoice_ref), p_receipt_date, v_due_date)\n    on conflict (supplier_id, invoice_ref_normalized)\n      where invoice_ref_normalized is not null do nothing;\n\n    select * into v_invoice\n    from public.supplier_invoices\n    where supplier_id = v_po.supplier_id\n      and invoice_ref_normalized = lower(btrim(p_supplier_invoice_ref))\n    for update;\n  else\n    insert into public.supplier_invoices (id, supplier_id, invoice_ref, invoice_date, due_date)\n    values (''SI-'' || gen_random_uuid()::text, v_po.supplier_id, null, p_receipt_date, v_due_date)\n    returning * into v_invoice;\n  end if;\n\n  v_invoice_id := v_invoice.id;\n  -- An existing invoice owns its original agreed due date.\n  v_due_date := v_invoice.due_date;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate receipt/payable ID allocation for invoice identity creation.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  insert into public.goods_receipts (\n    id, purchase_order_id, supplier_id, receipt_date, receipt_ref,\n    supplier_invoice_ref, received_by, received_by_name, idempotency_key, total_kes\n  ) values (\n    v_receipt_id, v_po.id, v_po.supplier_id, p_receipt_date,\n    nullif(trim(coalesce(p_receipt_ref, '''')), ''''),\n    nullif(trim(coalesce(p_supplier_invoice_ref, '''')), ''''),\n    v_actor, coalesce(v_actor_name, ''Operator''),\n    trim(p_idempotency_key), v_total\n  );';
  v_new := '  insert into public.goods_receipts (\n    id, purchase_order_id, supplier_id, receipt_date, receipt_ref,\n    supplier_invoice_ref, supplier_invoice_id, received_by, received_by_name, idempotency_key, total_kes\n  ) values (\n    v_receipt_id, v_po.id, v_po.supplier_id, p_receipt_date,\n    nullif(trim(coalesce(p_receipt_ref, '''')), ''''),\n    nullif(trim(coalesce(p_supplier_invoice_ref, '''')), ''''),\n    v_invoice_id, v_actor, coalesce(v_actor_name, ''Operator''),\n    trim(p_idempotency_key), v_total\n  );';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate goods receipt insert for invoice association.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  insert into public.supplier_payables (\n    id, supplier_id, supplier_name, purchase_order_id, goods_receipt_id,\n    po_number, customer_order_number, supplier_invoice_ref, issue_date,\n    due_date, total_amount_kes, paid_amount_kes, balance_kes, status,\n    goods_collected_date, line_items_summary\n  ) values (\n    v_payable_id, v_po.supplier_id, v_po.supplier_name, v_po.id, v_receipt_id,\n    v_po.po_number, v_po.customer_order_number,\n    nullif(trim(coalesce(p_supplier_invoice_ref, '''')), ''''),\n    p_receipt_date, v_due_date, v_total, 0, v_total, ''Unpaid'',\n    p_receipt_date, coalesce(v_summary, v_po.items_summary)\n  );';
  v_new := '  select * into v_existing_payable\n  from public.supplier_payables\n  where supplier_invoice_id = v_invoice_id\n  for update;\n\n  if found then\n    v_payable_id := v_existing_payable.id;\n    update public.supplier_payables\n    set total_amount_kes = total_amount_kes + v_total,\n        balance_kes = (total_amount_kes + v_total) - paid_amount_kes,\n        status = case\n          when paid_amount_kes = 0 then ''Unpaid''\n          when paid_amount_kes < total_amount_kes + v_total then ''Partially Paid''\n          else ''Paid''\n        end,\n        line_items_summary = concat_ws('' · '', nullif(btrim(line_items_summary), ''''), coalesce(v_summary, v_po.items_summary))\n    where id = v_payable_id;\n  else\n    insert into public.supplier_payables (\n      id, supplier_id, supplier_name, purchase_order_id, goods_receipt_id, supplier_invoice_id,\n      po_number, customer_order_number, supplier_invoice_ref, issue_date,\n      due_date, total_amount_kes, paid_amount_kes, balance_kes, status,\n      goods_collected_date, line_items_summary\n    ) values (\n      v_payable_id, v_po.supplier_id, v_po.supplier_name, v_po.id, v_receipt_id, v_invoice_id,\n      v_po.po_number, v_po.customer_order_number,\n      nullif(trim(coalesce(p_supplier_invoice_ref, '''')), ''''),\n      p_receipt_date, v_due_date, v_total, 0, v_total, ''Unpaid'',\n      p_receipt_date, coalesce(v_summary, v_po.items_summary)\n    );\n  end if;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate receipt-based payable insert for invoice aggregation.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '  select * into v_existing from public.goods_receipts where id = v_receipt_id;\n  select * into v_existing_payable from public.supplier_payables where id = v_payable_id;';
  v_new := '  select * into v_existing from public.goods_receipts where id = v_receipt_id;\n  select * into v_existing_payable from public.supplier_payables where supplier_invoice_id = v_invoice_id;';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate final receipt/payable snapshot lookup.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '      ''supplierPayable'', to_jsonb(v_existing_payable)';
  v_new := '      ''supplierInvoice'', to_jsonb(v_invoice),\n      ''supplierPayable'', to_jsonb(v_existing_payable)';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate receipt audit payable snapshot.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := '    ''payableId'', v_payable_id,\n    ''payableNumber'', v_payable_id,';
  v_new := '    ''supplierInvoiceId'', v_invoice_id,\n    ''supplierInvoiceRef'', v_invoice.invoice_ref,\n    ''payableId'', v_payable_id,\n    ''payableNumber'', v_payable_id,';
  if position(v_old in v_definition) = 0 then
    raise exception 'Could not locate receipt response payable fields.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);

  if v_definition = v_original then
    raise exception 'Invoice-level receipt workflow patch made no changes.';
  end if;

  execute v_definition;
end;
$patch$;

comment on function private.record_goods_receipt(text,date,text,text,text,jsonb,date) is
  'Records an idempotent receipt, links it to a supplier invoice, aggregates multiple partial receipts into one invoice-level payable, and posts bulk stock atomically.';

commit;
