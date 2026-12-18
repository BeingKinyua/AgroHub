-- Phase 3E.3: read-only finance reporting and customer statements.
begin;
create function private.get_finance_snapshot()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
 v_today date:=(now() at time zone 'Africa/Nairobi')::date;
 v_ready jsonb;
 v_invoices jsonb;
 v_lines jsonb;
 v_payables jsonb;
 v_payments jsonb;
 v_allocations jsonb;
 v_customers jsonb;
 v_suppliers jsonb;
 v_metrics jsonb;
begin
 if auth.uid() is null or not private.is_active_user()
    or not private.has_permission('finance.view') then
  raise exception using errcode='42501',message='Finance viewing permission required.';
 end if;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_ready
 from (
  select bh.id as "handoffId",bh.order_id as "orderId",o.order_number as "orderNumber",
   o.customer_id as "customerId",c.name as "customerName",
   bh.pod_id as "podId",bh.billable_total_kes as "amountKes",
   bh.created_at as "verifiedAt"
  from public.delivery_billing_handoffs bh
  join public.orders o on o.id=bh.order_id
  join public.customers c on c.id=o.customer_id
  where bh.status='Ready'
  order by bh.created_at asc,bh.id asc limit 100
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_invoices
 from (
  select i.id,i.invoice_number as "invoiceNumber",i.handoff_id as "handoffId",
   i.pod_id as "podId",i.order_id as "orderId",o.order_number as "orderNumber",
   i.customer_id as "customerId",c.name as "customerName",
   i.issue_date as "issueDate",i.due_date as "dueDate",i.payment_terms as "paymentTerms",
   i.subtotal_kes as "totalKes",i.paid_amount_kes as "paidKes",
   i.balance_kes as "balanceKes",i.status,i.issued_at as "issuedAt"
  from public.finance_customer_invoices i
  join public.customers c on c.id=i.customer_id
  join public.orders o on o.id=i.order_id
  order by i.issued_at desc,i.id desc limit 100
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_lines
 from (
  select l.id,l.invoice_id as "invoiceId",l.order_line_id as "orderLineId",
   l.product_name as "productName",l.sku,l.unit,l.quantity,
   l.unit_price_kes as "unitPriceKes",l.line_total_kes as "totalKes"
  from public.finance_customer_invoice_lines l
  where l.invoice_id in (
   select id from public.finance_customer_invoices
   order by issued_at desc,id desc limit 100
  ) order by l.invoice_id,l.id limit 1000
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_payables
 from (
  select p.id,p.payable_number as "payableNumber",p.supplier_id as "supplierId",
   p.supplier_name as "supplierName",p.supplier_invoice_ref as "invoiceRef",
   p.issue_date as "issueDate",p.due_date as "dueDate",
   p.total_amount_kes as "totalKes",p.paid_amount_kes as "paidKes",
   p.balance_kes as "balanceKes",p.status
  from public.supplier_payables p
  order by p.created_at desc,p.id desc limit 150
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_payments
 from (
  select p.id,p.direction,p.reference,p.method,p.payment_date as "paymentDate",
   p.amount_kes as "amountKes",p.allocated_kes as "allocatedKes",
   p.unapplied_kes as "unappliedKes",p.status,
   p.customer_id as "customerId",p.supplier_id as "supplierId",
   coalesce(c.name,s.name) as "counterpartyName",
   p.bank_statement_ref as "bankStatementRef",
   p.recorded_at as "recordedAt",p.reconciled_at as "reconciledAt"
  from public.finance_payments p
  left join public.customers c on c.id=p.customer_id
  left join public.suppliers s on s.id=p.supplier_id
  order by p.recorded_at desc,p.id desc limit 150
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_allocations
 from (
  select a.id,a.payment_id as "paymentId",a.invoice_id as "invoiceId",
   a.supplier_payable_id as "payableId",a.amount_kes as "amountKes",
   a.allocated_at as "allocatedAt"
  from public.finance_payment_allocations a
  order by a.allocated_at desc,a.id desc limit 400
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_customers
 from (
  select id,name,payment_terms as "paymentTerms",status
  from public.customers order by name,id limit 200
 ) row_data;
 select coalesce(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb) into v_suppliers
 from (
  select id,name,status from public.suppliers order by name,id limit 200
 ) row_data;
 select jsonb_build_object(
   'totalReceivablesKes',(select coalesce(sum(balance_kes),0) from public.finance_customer_invoices),
   'overdueReceivablesKes',(select coalesce(sum(balance_kes),0)
     from public.finance_customer_invoices where balance_kes>0 and due_date<v_today),
   'supplierPayablesKes',(select coalesce(sum(balance_kes),0) from public.supplier_payables),
   'supplierDueWithin7DaysKes',(select coalesce(sum(balance_kes),0)
     from public.supplier_payables where balance_kes>0 and due_date<=v_today+7),
   'unappliedCustomerCashKes',(select coalesce(sum(unapplied_kes),0) from public.finance_payments
     where direction='Customer Receipt'),
   'unappliedSupplierPayoutKes',(select coalesce(sum(unapplied_kes),0) from public.finance_payments
     where direction='Supplier Disbursement'),
   'unreconciledCount',(select count(*) from public.finance_payments where status='Posted'),
   'cashReceivedThisMonthKes',(select coalesce(sum(amount_kes),0) from public.finance_payments
     where direction='Customer Receipt' and payment_date>=date_trunc('month',v_today)::date),
   'cashPaidThisMonthKes',(select coalesce(sum(amount_kes),0) from public.finance_payments
     where direction='Supplier Disbursement' and payment_date>=date_trunc('month',v_today)::date)
 ) into v_metrics;
 return jsonb_build_object(
  'readyHandoffs',v_ready,'invoices',v_invoices,'invoiceLines',v_lines,
  'supplierPayables',v_payables,'payments',v_payments,
  'allocations',v_allocations,'customers',v_customers,'suppliers',v_suppliers,
  'summary',v_metrics,
  'capabilities',jsonb_build_object(
   'canIssueInvoice',private.has_permission('finance.issue_invoice'),
   'canRecordPayment',private.has_permission('finance.record_payment'),
   'canAllocatePayment',private.has_permission('finance.allocate_payment'),
   'canReconcile',private.has_permission('finance.reconcile')
  )
 );
end;$$;

create function public.get_finance_snapshot()
returns jsonb language sql stable security invoker set search_path=''
as $$ select private.get_finance_snapshot();$$;
revoke all on function private.get_finance_snapshot(),public.get_finance_snapshot()
 from public,anon,authenticated;
grant execute on function private.get_finance_snapshot(),public.get_finance_snapshot()
 to authenticated;
create function private.get_finance_customer_statement(
 p_customer_id text,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
 v_today date:=(now() at time zone 'Africa/Nairobi')::date;
 v_from date:=coalesce(p_from,v_today-89);
 v_to date:=coalesce(p_to,v_today);
 v_name text;
 v_opening numeric;
 v_debits numeric;
 v_credits numeric;
 v_lines jsonb;
begin
 if auth.uid() is null or not private.is_active_user()
    or not private.has_permission('finance.view') then
  raise exception using errcode='42501',message='Finance viewing permission required.';
 end if;
 if v_from>v_to or v_to>v_today or v_to-v_from>366 then
  raise exception using errcode='22023',message='Statement dates must be valid and at most one year.';
 end if;
 select name into v_name from public.customers where id=p_customer_id;
 if not found then raise exception using errcode='P0002',message='Customer not found.';end if;
 select
  (select coalesce(sum(subtotal_kes),0) from public.finance_customer_invoices
   where customer_id=p_customer_id and issue_date<v_from)
  -
  (select coalesce(sum(amount_kes),0) from public.finance_payments
   where customer_id=p_customer_id and direction='Customer Receipt' and payment_date<v_from)
 into v_opening;
 with events as (
   select i.id::text as id,i.issue_date as "date",i.invoice_number as reference,
     'Invoice'::text as kind,i.subtotal_kes as debit,0::numeric as credit,
     i.subtotal_kes as delta,0 as sort_rank
   from public.finance_customer_invoices i
   where i.customer_id=p_customer_id and i.issue_date between v_from and v_to
   union all
   select p.id::text,p.payment_date,p.reference,'Receipt',0::numeric,p.amount_kes,
     -p.amount_kes,1
   from public.finance_payments p
   where p.customer_id=p_customer_id and p.direction='Customer Receipt'
      and p.payment_date between v_from and v_to
 ), running as (
   select id,"date",reference,kind,debit,credit,
     v_opening + sum(delta) over(order by "date",sort_rank,reference,id
       rows between unbounded preceding and current row) as balance
   from events
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',id,'date',"date",'reference',reference,'type',kind,
   'debitKes',debit,'creditKes',credit,'balanceKes',balance
 ) order by "date",kind,reference,id), '[]'::jsonb) into v_lines from running;
 select
  (select coalesce(sum(subtotal_kes),0) from public.finance_customer_invoices
   where customer_id=p_customer_id and issue_date between v_from and v_to),
  (select coalesce(sum(amount_kes),0) from public.finance_payments
   where customer_id=p_customer_id and direction='Customer Receipt'
    and payment_date between v_from and v_to)
 into v_debits,v_credits;
 return jsonb_build_object(
  'customerId',p_customer_id,'customerName',v_name,
  'fromDate',v_from,'toDate',v_to,
  'openingBalanceKes',v_opening,
  'invoiceChargesKes',v_debits,'cashReceivedKes',v_credits,
  'closingBalanceKes',v_opening+v_debits-v_credits,
  'entries',v_lines
 );
end;$$;
create function public.get_finance_customer_statement(
 p_customer_id text,p_from date default null,p_to date default null)
returns jsonb language sql stable security invoker set search_path=''
as $$ select private.get_finance_customer_statement(p_customer_id,p_from,p_to);$$;
revoke all on function private.get_finance_customer_statement(text,date,date),
 public.get_finance_customer_statement(text,date,date)
 from public,anon,authenticated;
grant execute on function private.get_finance_customer_statement(text,date,date),
 public.get_finance_customer_statement(text,date,date) to authenticated;
commit;
