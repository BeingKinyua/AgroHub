begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
select set_config('request.jwt.claims','{"sub":"8160267c-40eb-472b-93d4-dee5c738cac3","role":"authenticated"}',true);
do $t$
declare blocked boolean;
begin
 if not has_function_privilege('authenticated','public.pick_order_stock(jsonb)','EXECUTE') then
  raise exception 'S01 authenticated RPC not executable';
 end if;
 raise notice 'PASS SEC01 authenticated executes public RPC';
 if has_function_privilege('anon','public.pick_order_stock(jsonb)','EXECUTE') then
  raise exception 'S02 anon unexpectedly allowed';
 end if;
 raise notice 'PASS SEC02 anon denied RPC grant';
 if (select prosecdef from pg_proc where oid='private.pick_order_stock(jsonb)'::regprocedure) is distinct from true then
  raise exception 'S03 private function not SECURITY DEFINER';
 end if;
 raise notice 'PASS SEC03 private definer restricted authorization';
 if (select prosecdef from pg_proc where oid='public.pick_order_stock(jsonb)'::regprocedure) is distinct from false then
  raise exception 'S04 public function not SECURITY INVOKER';
 end if;
 raise notice 'PASS SEC04 public invoker';
 blocked:=false;
 begin perform public.pick_order_stock('{"reservation_request_id":"00000000-0000-0000-0000-000000000000","quantity":1,"idempotency_key":"test-sec-missing"}'::jsonb);
 exception when sqlstate 'P0002' then blocked:=true;end;
 if not blocked then raise exception 'S05 function did not enforce lookup';end if;
 raise notice 'PASS SEC05 authenticated authorization reaches guarded function';
 blocked:=false;
 begin update public.stock_batches set available_qty=available_qty where id='NOT-REAL';exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'S06 direct balance UPDATE was allowed';end if;
 raise notice 'PASS SEC06 direct stock batch update denied';
 blocked:=false;
 begin insert into public.stock_movements(batch_id,product_id,movement_type,quantity_delta,unit,reason,actor_id,actor_name,actor_role)
 values('NOT-REAL','NOT-REAL','Pick',-1,'kilograms','test',auth.uid(),'x','x');
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'S07 direct ledger insert allowed';end if;
 raise notice 'PASS SEC07 direct movements insert denied';
 blocked:=false;
 begin insert into public.stock_picking_requests(reservation_request_id,order_line_id,warehouse_id,idempotency_key,picked_qty,request_payload,response_payload,picked_by,picked_by_name)
 values('00000000-0000-0000-0000-000000000000','X','X','x',1,'{}','{}',auth.uid(),'x');
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'S08 direct picking request insert allowed';end if;
 raise notice 'PASS SEC08 direct picking request insert denied';
 blocked:=false;
 begin insert into public.stock_picking_lines(picking_request_id,reservation_id,batch_id,movement_id,picked_qty)
 values('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000','X','00000000-0000-0000-0000-000000000000',1);
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'S09 direct picking line insert allowed';end if;
 raise notice 'PASS SEC09 direct picking line insert denied';
end;$t$;
rollback;
begin;
set local role anon;
do $t$
declare blocked boolean:=false;
begin
 begin perform public.pick_order_stock('{"reservation_request_id":"00000000-0000-0000-0000-000000000000","quantity":1,"idempotency_key":"anon-attempt"}'::jsonb);
 exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'S10 anonymous function execute unexpectedly allowed';end if;
 raise notice 'PASS SEC10 anonymous function execute denied';
end;$t$;
rollback;
