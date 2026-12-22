-- Phase 3E.2. Transactional accounting operations, all mutation rights
-- constrained by live RBAC and private owner-authorized procedures.
begin;
alter table public.finance_customer_invoice_lines
 alter column unit_price_kes type numeric(18,6);

create function private.apply_finance_payment_allocations(
 p_payment_id uuid,p_actor uuid,p_allocations jsonb)
returns numeric language plpgsql volatile security definer set search_path=''
as $$
declare
 v_pay public.finance_payments%rowtype;
 v_item jsonb;
 v_invoice public.finance_customer_invoices%rowtype;
 v_payable public.supplier_payables%rowtype;
 v_amount numeric;
 v_increment numeric:=0;
 v_invoice_id uuid;
 v_payable_id text;
begin
 select * into v_pay from public.finance_payments where id=p_payment_id for update;
 if not found then raise exception using errcode='P0002',message='Payment not found.';end if;
 if jsonb_typeof(p_allocations) is distinct from 'array' or jsonb_array_length(p_allocations)>50 then
  raise exception using errcode='22023',message='An array of up to 50 document allocations is required.';
 end if;
 -- Lock documents in canonical identifier order, independently of client JSON order.
 for v_item in select value from jsonb_array_elements(p_allocations) as x(value)
  order by coalesce(value->>'invoiceId',value->>'payableId','') loop
  if jsonb_typeof(v_item) is distinct from 'object' then
   raise exception using errcode='22023',message='Each allocation must be a document object.';
  end if;
  if jsonb_typeof(v_item->'amountKes') is distinct from 'number' then
   raise exception using errcode='22023',message='Allocation amount must be numeric.';
  end if;
  v_amount:=(v_item->>'amountKes')::numeric;
  if v_amount<=0 or v_amount<>round(v_amount,2) then
   raise exception using errcode='22023',message='Allocation amount must be positive KES cents.';
  end if;
  if v_pay.allocated_kes+v_increment+v_amount>v_pay.amount_kes then
   raise exception using errcode='23514',message='Allocations cannot exceed the recorded payment.';
  end if;
  if v_pay.direction='Customer Receipt' then
   if jsonb_typeof(v_item->'invoiceId') is distinct from 'string'
      or v_item ? 'payableId' then
    raise exception using errcode='22023',message='Customer receipt must allocate to an invoice.';
   end if;
   v_invoice_id:=(v_item->>'invoiceId')::uuid;
   select * into v_invoice from public.finance_customer_invoices
    where id=v_invoice_id for update;
   if not found or v_invoice.customer_id<>v_pay.customer_id then
    raise exception using errcode='23514',message='Invoice does not belong to payment customer.';
   end if;
   if v_invoice.balance_kes<v_amount then
    raise exception using errcode='23514',message='Receipt exceeds outstanding invoice balance.';
   end if;
   insert into public.finance_payment_allocations(
    payment_id,invoice_id,amount_kes,allocated_by)
   values(v_pay.id,v_invoice.id,v_amount,p_actor);
   update public.finance_customer_invoices set
    paid_amount_kes=paid_amount_kes+v_amount,
    status=case when paid_amount_kes+v_amount=subtotal_kes then 'Paid' else 'Partially Paid' end
   where id=v_invoice.id;
  else
   if jsonb_typeof(v_item->'payableId') is distinct from 'string'
      or v_item ? 'invoiceId' then
    raise exception using errcode='22023',message='Supplier payment must allocate to a payable.';
   end if;
   v_payable_id:=v_item->>'payableId';
   select * into v_payable from public.supplier_payables
    where id=v_payable_id for update;
   if not found or v_payable.supplier_id<>v_pay.supplier_id then
    raise exception using errcode='23514',message='Payable does not belong to payment supplier.';
   end if;
   if v_payable.balance_kes<v_amount then
    raise exception using errcode='23514',message='Supplier payout exceeds payable balance.';
   end if;
   update public.supplier_payables set
     paid_amount_kes=paid_amount_kes+v_amount,
     balance_kes=balance_kes-v_amount,
     status=case when balance_kes=v_amount then 'Paid' else 'Partially Paid' end
   where id=v_payable.id;
   insert into public.finance_payment_allocations(
    payment_id,supplier_payable_id,amount_kes,allocated_by)
   values(v_pay.id,v_payable.id,v_amount,p_actor);
  end if;
  v_increment:=v_increment+v_amount;
 end loop;
 update public.finance_payments set allocated_kes=allocated_kes+v_increment
 where id=v_pay.id;
 return v_increment;
end;$$;
revoke all on function private.apply_finance_payment_allocations(uuid,uuid,jsonb)
 from public,anon,authenticated;

create function private.finance_action(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_action text;
 v_key text;
 v_norm jsonb;
 v_previous public.finance_operation_requests%rowtype;
 v_result jsonb;
 v_actor_name text;
 v_actor_role text;
 v_today date:=(now() at time zone 'Africa/Nairobi')::date;
 v_handoff public.delivery_billing_handoffs%rowtype;
 v_pod public.delivery_pods%rowtype;
 v_order public.orders%rowtype;
 v_customer public.customers%rowtype;
 v_invoice public.finance_customer_invoices%rowtype;
 v_payment public.finance_payments%rowtype;
 v_amount numeric;
 v_total numeric;
 v_count integer;
 v_due_days integer;
 v_terms text;
 v_date date;
 v_party_id text;
 v_reference text;
 v_method text;
 v_direction text;
 v_doc_allocations jsonb;
 v_applied numeric;
 v_id uuid;
begin
 if v_actor is null or not private.is_active_user() then
  raise exception using errcode='42501',message='Active authenticated employee is required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='Financial operation must be a JSON object.';
 end if;
 v_action:=p_payload->>'action';
 if v_action not in ('issue_invoice','record_customer_receipt','record_supplier_disbursement',
  'allocate_payment','reconcile_payment') or v_action is null then
  raise exception using errcode='22023',message='Unsupported finance operation.';
 end if;
 if not private.has_permission(case
  when v_action='issue_invoice' then 'finance.issue_invoice'
  when v_action='allocate_payment' then 'finance.allocate_payment'
  when v_action='reconcile_payment' then 'finance.reconcile'
  else 'finance.record_payment' end) then
  raise exception using errcode='42501',message='Finance permission denied.';
 end if;
 if v_action in ('record_customer_receipt','record_supplier_disbursement')
   and jsonb_typeof(p_payload->'allocations')='array'
   and jsonb_array_length(p_payload->'allocations')>0
   and not private.has_permission('finance.allocate_payment') then
  raise exception using errcode='42501',message='Payment allocation permission denied.';
 end if;
 if jsonb_typeof(p_payload->'idempotencyKey') is distinct from 'string' then
  raise exception using errcode='22023',message='Idempotency key is required.';
 end if;
 v_key:=nullif(btrim(p_payload->>'idempotencyKey'),'');
 if v_key is null or length(v_key)>160 then
  raise exception using errcode='22023',message='Idempotency key is invalid.';
 end if;
 v_norm:=p_payload-'idempotencyKey';
 -- Per-actor-key advisory lock survives concurrent HTTP retries and transaction rollbacks.
 perform pg_advisory_xact_lock(hashtextextended(
   'finance-command:'||v_actor::text||':'||v_key,0));
 select * into v_previous from public.finance_operation_requests
 where actor_id=v_actor and idempotency_key=v_key;
 if found then
  if v_previous.request_payload is distinct from v_norm then
   raise exception using errcode='23505',message='Idempotency key used with a different payload.';
  end if;
  return v_previous.response_payload||jsonb_build_object('replayed',true);
 end if;
 select u.full_name,r.name into v_actor_name,v_actor_role
 from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 if v_actor_name is null then
  raise exception using errcode='42501',message='Active employee profile not available.';
 end if;

 if v_action='issue_invoice' then
  v_id:=(p_payload->>'handoffId')::uuid;
  select * into v_handoff from public.delivery_billing_handoffs where id=v_id for update;
  if not found then
   raise exception using errcode='P0002',message='Verified billing handoff not found.';
  end if;
  if v_handoff.status<>'Ready' then
   raise exception using errcode='23505',message='Billing handoff has already been invoiced.';
  end if;
  select * into v_pod from public.delivery_pods where id=v_handoff.pod_id;
  if not found or v_pod.status<>'Verified' or v_pod.order_id<>v_handoff.order_id then
   raise exception using errcode='23514',message='Only verified customer POD may be invoiced.';
  end if;
  select * into v_order from public.orders where id=v_handoff.order_id;
  if not found then raise exception using errcode='P0002',message='Customer order not found.';end if;
  select * into v_customer from public.customers where id=v_order.customer_id;
  if not found then raise exception using errcode='P0002',message='Order customer not found.';end if;
  select count(*),coalesce(sum(round(line_total_kes,2)),0)
   into v_count,v_total from public.delivery_billing_handoff_lines
   where handoff_id=v_handoff.id;
  if v_count=0 or v_total<=0 or v_handoff.billable_total_kes<>v_total then
   raise exception using errcode='23514',message='Verified billing header does not reconcile to accepted source lines.';
  end if;
  v_terms:=coalesce(nullif(btrim(v_customer.payment_terms),''),'Due on Receipt');
  v_due_days:=case v_terms when 'Net 15' then 15 when 'Net 30' then 30
   when 'Net 45' then 45 when 'Net 60' then 60 else 0 end;
  insert into public.finance_customer_invoices (
    invoice_number,handoff_id,pod_id,order_id,customer_id,
    issue_date,due_date,payment_terms,subtotal_kes,issued_by
  ) values (
    'AD-INV-'||to_char(v_today,'YYYY')||'-'||
      lpad(nextval('public.finance_customer_invoice_sequence'::regclass)::text,6,'0'),
    v_handoff.id,v_handoff.pod_id,v_order.id,v_customer.id,
    v_today,v_today+v_due_days,v_terms,v_total,v_actor
  ) returning * into v_invoice;
  insert into public.finance_customer_invoice_lines(
    invoice_id,handoff_line_id,order_line_id,product_id,product_name,
    sku,unit,quantity,unit_price_kes,line_total_kes
  )
  select v_invoice.id,hl.id,hl.order_line_id,ol.product_id,ol.product_name,
    ol.sku,ol.unit,hl.billable_qty,hl.unit_price_kes,round(hl.line_total_kes,2)
  from public.delivery_billing_handoff_lines hl
  join public.customer_order_lines ol on ol.id=hl.order_line_id
  where hl.handoff_id=v_handoff.id;
  update public.delivery_billing_handoffs set status='Invoiced'
   where id=v_handoff.id and status='Ready';
  v_result:=jsonb_build_object(
   'invoiceId',v_invoice.id,'invoiceNumber',v_invoice.invoice_number,
   'handoffId',v_handoff.id,'customerId',v_customer.id,
   'amountKes',v_invoice.subtotal_kes,'balanceKes',v_invoice.balance_kes,
   'dueDate',v_invoice.due_date,'status',v_invoice.status
  );

 elsif v_action in ('record_customer_receipt','record_supplier_disbursement') then
  v_direction:=case when v_action='record_customer_receipt'
    then 'Customer Receipt' else 'Supplier Disbursement' end;
  v_party_id:=nullif(btrim(case when v_direction='Customer Receipt'
    then p_payload->>'customerId' else p_payload->>'supplierId' end),'');
  if v_party_id is null or length(v_party_id)>160 then
   raise exception using errcode='22023',message='Payment counterparty is required.';
  end if;
  if v_direction='Customer Receipt' then
   if not exists(select 1 from public.customers where id=v_party_id) then
    raise exception using errcode='P0002',message='Customer not found.';
   end if;
  else
   if not exists(select 1 from public.suppliers where id=v_party_id) then
    raise exception using errcode='P0002',message='Supplier not found.';
   end if;
  end if;
  if jsonb_typeof(p_payload->'amountKes') is distinct from 'number' then
   raise exception using errcode='22023',message='Payment amount must be numeric.';
  end if;
  v_amount:=(p_payload->>'amountKes')::numeric;
  if v_amount<=0 or v_amount<>round(v_amount,2) or v_amount>999999999999.99 then
   raise exception using errcode='22023',message='Payment must be positive, valid KES cents.';
  end if;
  v_date:=(p_payload->>'paymentDate')::date;
  if v_date is null or v_date>v_today then
   raise exception using errcode='22023',message='Future-dated or missing payment date is prohibited.';
  end if;
  v_reference:=nullif(btrim(p_payload->>'reference'),'');
  if v_reference is null or length(v_reference) not between 2 and 160 then
   raise exception using errcode='22023',message='External transaction reference is required.';
  end if;
  v_method:=p_payload->>'method';
  if v_method not in ('M-Pesa Paybill','M-Pesa Till','Bank EFT / RTGS',
   'Corporate Cheque','Cash','Other') or v_method is null then
   raise exception using errcode='22023',message='Unsupported payment method.';
  end if;
  v_doc_allocations:=coalesce(p_payload->'allocations','[]'::jsonb);
  insert into public.finance_payments (
    direction,customer_id,supplier_id,reference,method,payment_date,amount_kes,recorded_by
  ) values(
    v_direction,
    case when v_direction='Customer Receipt' then v_party_id else null end,
    case when v_direction='Supplier Disbursement' then v_party_id else null end,
    v_reference,v_method,v_date,v_amount,v_actor
  ) returning * into v_payment;
  v_applied:=private.apply_finance_payment_allocations(v_payment.id,v_actor,v_doc_allocations);
  select * into v_payment from public.finance_payments where id=v_payment.id;
  v_result:=jsonb_build_object(
    'paymentId',v_payment.id,'direction',v_payment.direction,
    'reference',v_payment.reference,'amountKes',v_payment.amount_kes,
    'allocatedKes',v_payment.allocated_kes,'unappliedKes',v_payment.unapplied_kes,
    'status',v_payment.status
  );

 elsif v_action='allocate_payment' then
  v_id:=(p_payload->>'paymentId')::uuid;
  v_doc_allocations:=p_payload->'allocations';
  if jsonb_typeof(v_doc_allocations) is distinct from 'array'
    or jsonb_array_length(v_doc_allocations)<1 then
   raise exception using errcode='22023',message='At least one allocation is required.';
  end if;
  v_applied:=private.apply_finance_payment_allocations(v_id,v_actor,v_doc_allocations);
  select * into v_payment from public.finance_payments where id=v_id;
  v_result:=jsonb_build_object(
   'paymentId',v_payment.id,'allocatedNowKes',v_applied,
   'allocatedKes',v_payment.allocated_kes,'unappliedKes',v_payment.unapplied_kes
  );

 elsif v_action='reconcile_payment' then
  v_id:=(p_payload->>'paymentId')::uuid;
  select * into v_payment from public.finance_payments where id=v_id for update;
  if not found then raise exception using errcode='P0002',message='Payment not found.';end if;
  if v_payment.status='Reconciled' then
   raise exception using errcode='23505',message='Payment is already reconciled.';
  end if;
  v_reference:=nullif(btrim(p_payload->>'bankStatementRef'),'');
  if v_reference is null or length(v_reference) not between 2 and 160 then
   raise exception using errcode='22023',message='Bank statement reference required.';
  end if;
  update public.finance_payments set status='Reconciled',
   bank_statement_ref=v_reference,
   reconciliation_notes=nullif(btrim(p_payload->>'notes'),''),
   reconciled_at=now(),reconciled_by=v_actor
  where id=v_payment.id;
  v_result:=jsonb_build_object(
   'paymentId',v_payment.id,'status','Reconciled',
   'bankStatementRef',v_reference,'amountKes',v_payment.amount_kes
  );
 end if;

 insert into public.finance_operation_requests(
  actor_id,idempotency_key,action,request_payload,response_payload
 ) values(v_actor,v_key,v_action,v_norm,v_result);
 insert into public.audit_logs(
  id,actor_id,actor_name,actor_role,entity_type,entity_id,action,before_state,after_state
 ) values(gen_random_uuid()::text,v_actor::text,v_actor_name,v_actor_role,
   'Finance Operation',coalesce(v_result->>'invoiceId',v_result->>'paymentId',v_key),
   v_action,jsonb_build_object('idempotencyKey',v_key),v_result);
 return v_result||jsonb_build_object('replayed',false);
end;$$;

create function public.finance_action(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.finance_action(p_payload);$$;
revoke all on function private.finance_action(jsonb),
 public.finance_action(jsonb) from public,anon,authenticated;
grant execute on function private.finance_action(jsonb),
 public.finance_action(jsonb) to authenticated;
commit;
