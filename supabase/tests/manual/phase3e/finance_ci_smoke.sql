begin;
do $$
declare
 v_rls integer;
 v_writable integer;
 v_total integer;
begin
 select count(*) into v_total from pg_class where oid in (
 'public.finance_customer_invoices'::regclass,
 'public.finance_customer_invoice_lines'::regclass,
 'public.finance_payments'::regclass,
 'public.finance_payment_allocations'::regclass,
 'public.finance_operation_requests'::regclass
 );
 if v_total<>5 then raise exception 'Missing finance table';end if;
 select count(*) into v_rls from pg_class where oid in (
 'public.finance_customer_invoices'::regclass,
 'public.finance_customer_invoice_lines'::regclass,
 'public.finance_payments'::regclass,
 'public.finance_payment_allocations'::regclass,
 'public.finance_operation_requests'::regclass
 ) and relrowsecurity;
 if v_rls<>5 then raise exception 'One or more finance tables lack RLS';end if;
 select count(*) into v_writable from pg_class where oid in (
 'public.finance_customer_invoices'::regclass,
 'public.finance_customer_invoice_lines'::regclass,
 'public.finance_payments'::regclass,
 'public.finance_payment_allocations'::regclass,
 'public.finance_operation_requests'::regclass
 ) and (has_table_privilege('authenticated',oid,'INSERT') or
   has_table_privilege('authenticated',oid,'UPDATE') or
   has_table_privilege('authenticated',oid,'DELETE'));
 if v_writable<>0 then raise exception 'Direct finance writes exposed to authenticated users';end if;
 if has_function_privilege('anon','public.finance_action(jsonb)','EXECUTE') then
  raise exception 'Anonymous users can post finance transactions';end if;
 if not has_function_privilege('authenticated','public.finance_action(jsonb)','EXECUTE')
    or not has_function_privilege('authenticated','public.get_finance_snapshot()','EXECUTE')
    or not has_function_privilege('authenticated',
      'public.get_finance_customer_statement(text,date,date)','EXECUTE') then
  raise exception 'Authenticated finance RPC missing';
 end if;
 if (select prosecdef from pg_proc where oid='public.finance_action(jsonb)'::regprocedure)
    or not (select prosecdef from pg_proc where oid='private.finance_action(jsonb)'::regprocedure) then
  raise exception 'Incorrect private/public security context';
 end if;
 if (select count(*) from pg_indexes where schemaname='public' and
   indexname in ('finance_customer_invoices_handoff_id_key',
    'finance_customer_invoices_pod_id_key','finance_payments_direction_reference_normalized_key'))<>3 then
  raise exception 'Unique financial provenance or cash reference index missing';
 end if;
 raise notice 'PASS: Phase 3E five RLS tables, zero direct writes, unique provenance, invoker/definer RPC and grants';
end $$;
rollback;
