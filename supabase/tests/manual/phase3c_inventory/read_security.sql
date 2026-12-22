begin;
create temporary table inventory_read_security_checks(
 name text primary key, passed boolean not null, detail text not null
) on commit drop;

do $tests$
declare
 priv record;
 src record;
 n integer:=0;
begin
 insert into inventory_read_security_checks values
 ('SEC01 authenticated read RPC',has_function_privilege('authenticated','public.get_inventory_snapshot(text,text,text,text,integer,integer)','EXECUTE'),
 'Authorized users can call public read facade');
 insert into inventory_read_security_checks values
 ('SEC02 anon cannot execute',not has_function_privilege('anon','public.get_inventory_snapshot(text,text,text,text,integer,integer)','EXECUTE'),
 'Anonymous users cannot execute read RPC');
 insert into inventory_read_security_checks values
 ('SEC03 public cannot execute',not has_function_privilege('public','public.get_inventory_snapshot(text,text,text,text,integer,integer)','EXECUTE'),
 'PUBLIC function execute permission removed');
 insert into inventory_read_security_checks values
 ('SEC04 invoker public wrapper',not (select prosecdef from pg_proc where oid='public.get_inventory_snapshot(text,text,text,text,integer,integer)'::regprocedure),
 'Public Data API wrapper must run as invoker');
 insert into inventory_read_security_checks values
 ('SEC05 private definer with authorization',(select prosecdef from pg_proc where oid='private.get_inventory_snapshot(text,text,text,text,integer,integer)'::regprocedure),
 'Cross-table private reads require explicit permission enforcement');
 insert into inventory_read_security_checks values
 ('SEC06 private stable read',(select provolatile='s' from pg_proc where oid='private.get_inventory_snapshot(text,text,text,text,integer,integer)'::regprocedure),
 'Read-only stable function');
 insert into inventory_read_security_checks values
 ('SEC07 private locked search_path',(select 'search_path=""'=any(proconfig) from pg_proc where oid='private.get_inventory_snapshot(text,text,text,text,integer,integer)'::regprocedure),
 'Empty search_path forces fully qualified identifiers');
 insert into inventory_read_security_checks values
 ('SEC08 no direct inventory writes',not has_table_privilege('authenticated','public.stock_batches','INSERT') and not has_table_privilege('authenticated','public.stock_batches','UPDATE'),
 'Persisted stock stays RPC-only');
 insert into inventory_read_security_checks values
 ('SEC09 immutable movement ledger',not has_table_privilege('authenticated','public.stock_movements','INSERT') and not has_table_privilege('authenticated','public.stock_movements','UPDATE'),
 'Users cannot write physical ledger');
 insert into inventory_read_security_checks values
 ('SEC10 source stock RLS enabled',(select bool_and(relrowsecurity) from pg_class where oid in ('public.stock_batches'::regclass,'public.stock_movements'::regclass,'public.warehouses'::regclass)),
 'Source stock tables all have RLS');
 insert into inventory_read_security_checks values
 ('SEC11 procurement RLS enabled',(select bool_and(relrowsecurity) from pg_class where oid in ('public.purchase_orders'::regclass,'public.purchase_order_lines'::regclass,'public.purchase_requests'::regclass,'public.purchase_request_lines'::regclass,'public.goods_receipt_lines'::regclass)),
 'Procurement source tables all have RLS');
 insert into inventory_read_security_checks values
 ('SEC12 function has six parameters',(select pronargs=6 from pg_proc where oid='private.get_inventory_snapshot(text,text,text,text,integer,integer)'::regprocedure),
 'Explicit parameterized paging and filters');

 if exists(select 1 from inventory_read_security_checks where not passed) then
  raise notice 'One or more inventory read checks failed; inspect table output.';
 end if;
 select count(*) into n from inventory_read_security_checks where passed;
 raise notice 'Phase 3C.5 security checks: % passed',n;
end
$tests$;

select * from inventory_read_security_checks order by name;
select count(*) checks, count(*) filter(where passed) passed,
 count(*) filter(where not passed) failed from inventory_read_security_checks;
do $verify$ begin
 if exists(select 1 from inventory_read_security_checks where not passed) then
  raise exception 'Inventory read security verification failed';
 end if;
end $verify$;
rollback;
