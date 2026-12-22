begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
select set_config('request.jwt.claims','{"sub":"8160267c-40eb-472b-93d4-dee5c738cac3","role":"authenticated"}',true);
do $t$
declare
 denied boolean;
 checks integer:=0;
begin
 if not has_function_privilege('authenticated','public.apply_stock_control(jsonb)','EXECUTE') then
  raise exception 'Authenticated inventory-control RPC grant missing';end if;
 raise notice 'PASS SEC01 authenticated apply RPC granted';checks:=checks+1;
 if has_function_privilege('anon','public.apply_stock_control(jsonb)','EXECUTE') then
  raise exception 'Anonymous apply RPC unexpectedly allowed';end if;
 raise notice 'PASS SEC02 anonymous apply RPC blocked';checks:=checks+1;
 if not has_function_privilege('authenticated','public.get_inventory_reconciliation(text,text)','EXECUTE') then
  raise exception 'Authenticated report grant missing';end if;
 raise notice 'PASS SEC03 inventory reconciliation RPC granted';checks:=checks+1;
 if has_function_privilege('anon','public.get_inventory_reconciliation(text,text)','EXECUTE') then
  raise exception 'Anonymous report grant unexpectedly allowed';end if;
 raise notice 'PASS SEC04 anonymous reconciliation RPC blocked';checks:=checks+1;
 if (select prosecdef from pg_proc where oid='private.apply_stock_control(jsonb)'::regprocedure) is distinct from true then
  raise exception 'Private operation must be definer with explicit authorization';end if;
 raise notice 'PASS SEC05 private function owner-controlled';checks:=checks+1;
 if (select prosecdef from pg_proc where oid='public.apply_stock_control(jsonb)'::regprocedure) is distinct from false then
  raise exception 'Public wrapper must run as invoker';end if;
 raise notice 'PASS SEC06 public wrapper is invoker';checks:=checks+1;
 if has_table_privilege('authenticated','public.stock_control_operations','INSERT')
 or has_table_privilege('authenticated','public.stock_control_operations','UPDATE')
 or has_table_privilege('authenticated','public.stock_control_operations','DELETE') then
  raise exception 'Authenticated direct control mutation grants exist';end if;
 raise notice 'PASS SEC07 direct control record mutation grants denied';checks:=checks+1;
 if has_table_privilege('authenticated','public.stock_batches','UPDATE')
 or has_table_privilege('authenticated','public.stock_batches','INSERT') then
  raise exception 'Direct batch write grants exist';end if;
 raise notice 'PASS SEC08 direct physical balance write grants denied';checks:=checks+1;
 if has_table_privilege('authenticated','public.stock_movements','INSERT') then
  raise exception 'Direct stock ledger INSERT grant exists';end if;
 raise notice 'PASS SEC09 immutable physical ledger direct INSERT denied';checks:=checks+1;
 if has_table_privilege('anon','public.stock_control_operations','SELECT') then
  raise exception 'Anonymous control record read grant exists';end if;
 raise notice 'PASS SEC10 anonymous control history denied';checks:=checks+1;
 if not (select relrowsecurity from pg_class where oid='public.stock_control_operations'::regclass) then
  raise exception 'Control record RLS disabled';end if;
 raise notice 'PASS SEC11 stock control RLS enabled';checks:=checks+1;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object(
   'action','adjust','batch_id','DOES-NOT-EXIST','quantity',1,
   'reason','Permission checked against nonexistent batch',
   'idempotency_key','sec-missing-control-batch'));
 exception when sqlstate 'P0002' then denied:=true;end;
 if not denied then raise exception 'Authenticated operator did not reach guarded lookup';end if;
 raise notice 'PASS SEC12 authenticated operator executes guarded RPC';checks:=checks+1;
 denied:=false;
 begin update public.stock_batches set available_qty=available_qty where id='NOT-REAL';
 exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Direct batch update unexpectedly allowed';end if;
 raise notice 'PASS SEC13 actual role denied physical batch UPDATE';checks:=checks+1;
 denied:=false;
 begin insert into public.stock_control_operations(
  operation_type,idempotency_key,performed_by,performed_by_name,
  source_batch_id,source_warehouse_id,quantity_delta,reason,request_payload,response_payload
 ) values('Adjustment','test',auth.uid(),'Operator','X','X',1,'Unauthorized direct insert','{}','{}');
 exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Direct control record insert unexpectedly allowed';end if;
 raise notice 'PASS SEC14 actual role denied operation INSERT';checks:=checks+1;
 raise notice 'TOTAL: %/14 security assertions passed',checks;
end $t$;
rollback;
begin;
set local role anon;
do $t$
declare denied boolean:=false;
begin
 begin perform public.apply_stock_control('{"action":"adjust","batch_id":"X","quantity":1,"reason":"invalid call","idempotency_key":"x"}'::jsonb);
 exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Anonymous operation unexpectedly allowed';end if;
 raise notice 'PASS SEC15 anonymous operation execute denied';
 denied:=false;
 begin perform public.get_inventory_reconciliation(null,null);
 exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Anonymous reconciliation unexpectedly allowed';end if;
 raise notice 'PASS SEC16 anonymous reconciliation execute denied';
end $t$;
rollback;
