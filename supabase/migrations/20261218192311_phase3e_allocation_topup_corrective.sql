-- Phase 3E correction: a payment may be applied in multiple separate
-- operator-authorized partial postings to the SAME customer invoice or supplier
-- payable, while each action remains exactly-once by its finance operation key.
begin;
alter table public.finance_payment_allocations
 drop constraint if exists finance_payment_allocations_payment_id_invoice_id_key;
alter table public.finance_payment_allocations
 drop constraint if exists finance_payment_allocations_payment_id_supplier_payable_id_key;
create index finance_allocations_payment_invoice_lookup
 on public.finance_payment_allocations(payment_id,invoice_id);
create index finance_allocations_payment_payable_lookup
 on public.finance_payment_allocations(payment_id,supplier_payable_id);
comment on table public.finance_payment_allocations is
 'Append-only subledger of individual AR/AP applications. Multiple partial applications from one payment to the same document are permitted, but each finance_action is atomically idempotent and document/cash balances cannot overrun.';
commit;
