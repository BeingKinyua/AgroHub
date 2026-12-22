begin;
create temporary table phase3e_security(name text,passed boolean,detail text);
do $test$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 old_role text;
 viewer_role text;
 executive_role text;
 finance_role text;
 v_data jsonb;
 denied boolean;
 amount integer;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 select role_id into old_role from public.users where id=actor;
 select id into viewer_role from public.roles where name='Viewer';
 select id into executive_role from public.roles where name='Business Owner / Executive';
 select id into finance_role from public.roles where name='Finance Officer';
 if old_role is null or viewer_role is null or executive_role is null or finance_role is null then
  raise exception 'Required RBAC fixtures missing';
 end if;
 insert into phase3e_security values
 ('SEC01 authenticated mutation execute',
  has_function_privilege('authenticated','public.finance_action(jsonb)','EXECUTE'),'authenticated executor'),
 ('SEC02 anon mutation denied',not has_function_privilege('anon','public.finance_action(jsonb)','EXECUTE'),'no anonymous writes'),
 ('SEC03 authenticated snapshot execute',
  has_function_privilege('authenticated','public.get_finance_snapshot()','EXECUTE'),'authorized reader'),
 ('SEC04 anon snapshot denied',not has_function_privilege('anon','public.get_finance_snapshot()','EXECUTE'),'no anonymous reads'),
 ('SEC05 authenticated statement execute',
  has_function_privilege('authenticated','public.get_finance_customer_statement(text,date,date)','EXECUTE'),'authorized reader'),
 ('SEC06 anon statement denied',
  not has_function_privilege('anon','public.get_finance_customer_statement(text,date,date)','EXECUTE'),'no anonymous reads'),
 ('SEC07 private mutation definer',(
   select prosecdef from pg_proc where oid='private.finance_action(jsonb)'::regprocedure),'live role checks'),
 ('SEC08 public mutation invoker',not (
   select prosecdef from pg_proc where oid='public.finance_action(jsonb)'::regprocedure),'safe wrapper'),
 ('SEC09 private snapshot definer',(
   select prosecdef from pg_proc where oid='private.get_finance_snapshot()'::regprocedure),'guarded read'),
 ('SEC10 public snapshot invoker',not (
   select prosecdef from pg_proc where oid='public.get_finance_snapshot()'::regprocedure),'safe read wrapper'),
 ('SEC11 private apply helper sealed',
  not has_function_privilege('authenticated','private.apply_finance_payment_allocations(uuid,uuid,jsonb)','EXECUTE'),
  'no direct cash allocation bypass');
 select count(*) into amount from pg_class where oid in (
 'public.finance_customer_invoices'::regclass,
 'public.finance_customer_invoice_lines'::regclass,
 'public.finance_payments'::regclass,
 'public.finance_payment_allocations'::regclass,
 'public.finance_operation_requests'::regclass
 ) and relrowsecurity;
 insert into phase3e_security values('SEC12 finance tables all RLS',amount=5,amount::text);
 select count(*) into amount from pg_class where oid in (
 'public.finance_customer_invoices'::regclass,
 'public.finance_customer_invoice_lines'::regclass,
 'public.finance_payments'::regclass,
 'public.finance_payment_allocations'::regclass,
 'public.finance_operation_requests'::regclass
 ) and (has_table_privilege('authenticated',oid,'INSERT') or
   has_table_privilege('authenticated',oid,'UPDATE') or
   has_table_privilege('authenticated',oid,'DELETE'));
 insert into phase3e_security values('SEC13 authenticated direct write unavailable',amount=0,amount::text);
 v_data:=public.get_finance_snapshot();
 insert into phase3e_security values('SEC14 administrator financial read succeeds',
  v_data ? 'summary' and (v_data->'capabilities'->>'canIssueInvoice')::boolean,v_data->'capabilities'::text);

 update public.users set role_id=viewer_role where id=actor;
 v_data:=public.get_finance_snapshot();
 insert into phase3e_security values('SEC15 viewer may read financial register',
   v_data ? 'invoices' and not (v_data->'capabilities'->>'canIssueInvoice')::boolean,
   v_data->'capabilities'::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','issue_invoice','handoffId','00000000-0000-4000-8000-000000000001',
   'idempotencyKey','SEC-3E-VIEWER-1'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3e_security values('SEC16 viewer cannot issue invoice',denied,'expected 42501');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','record_customer_receipt','customerId','CUS-201',
   'amountKes',10,'paymentDate',current_date,'method','Cash',
   'reference','SEC-3E-VIEWER-2','idempotencyKey','SEC-3E-VIEWER-2'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3e_security values('SEC17 viewer cannot post customer cash',denied,'expected 42501');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','record_supplier_disbursement','supplierId','SUP-0001',
   'amountKes',10,'paymentDate',current_date,'method','Cash',
   'reference','SEC-3E-VIEWER-3','idempotencyKey','SEC-3E-VIEWER-3'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3e_security values('SEC18 viewer cannot pay supplier',denied,'expected 42501');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','reconcile_payment','paymentId','00000000-0000-4000-8000-000000000001',
   'idempotencyKey','SEC-3E-VIEWER-4'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3e_security values('SEC19 viewer cannot reconcile bank',denied,'expected 42501');

 update public.users set role_id=executive_role where id=actor;
 v_data:=public.get_finance_snapshot();
 insert into phase3e_security values('SEC20 executive reconcile but cannot post invoice',
  (v_data->'capabilities'->>'canReconcile')::boolean
   and not (v_data->'capabilities'->>'canIssueInvoice')::boolean,v_data->'capabilities'::text);

 update public.users set role_id=finance_role where id=actor;
 v_data:=public.get_finance_snapshot();
 insert into phase3e_security values('SEC21 finance officer can issue/record/allocate/reconcile',
  (v_data->'capabilities'->>'canIssueInvoice')::boolean
   and (v_data->'capabilities'->>'canRecordPayment')::boolean
   and (v_data->'capabilities'->>'canAllocatePayment')::boolean
   and (v_data->'capabilities'->>'canReconcile')::boolean,
   v_data->'capabilities'::text);
 update public.users set role_id=old_role where id=actor;
end $test$;
select name,passed,left(detail,130) as detail from phase3e_security order by name;
select count(*) checks,count(*) filter(where passed) passed,
 count(*) filter(where passed is not true) failed from phase3e_security;
do $verify$ begin if exists(select 1 from phase3e_security where passed is not true) then
 raise exception 'Phase 3E security regression failure';end if;end$verify$;
rollback;
