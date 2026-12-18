begin;
create temporary table phase3d_security(name text,passed boolean,detail text);
do $test$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 old_role text;
 sales_role text;
 driver uuid;
 vehicle uuid;
 denied boolean;
 snap jsonb;
 cnt bigint;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 select role_id into old_role from public.users where id=actor;
 select id into sales_role from public.roles where name='Sales Representative';
 if old_role is null or sales_role is null then raise exception 'Seed operator or Sales role not found';end if;
 insert into phase3d_security values
 ('SEC01 authenticated mutation execute',has_function_privilege('authenticated','public.fulfillment_action(jsonb)','EXECUTE'),'authenticated executor'),
 ('SEC02 anonymous mutation denied',not has_function_privilege('anon','public.fulfillment_action(jsonb)','EXECUTE'),'No anonymous writes'),
 ('SEC03 authenticated snapshot execute',has_function_privilege('authenticated','public.get_fulfillment_snapshot(text,uuid)','EXECUTE'),'authorized reader'),
 ('SEC04 anonymous snapshot denied',not has_function_privilege('anon','public.get_fulfillment_snapshot(text,uuid)','EXECUTE'),'no anonymous read'),
 ('SEC05 mutation private security definer',(select prosecdef from pg_proc where oid='private.fulfillment_action(jsonb)'::regprocedure),'definer with explicit authorization'),
 ('SEC06 mutation public security invoker',not (select prosecdef from pg_proc where oid='public.fulfillment_action(jsonb)'::regprocedure),'Public wrapper never bypasses role'),
 ('SEC07 read private security definer',(select prosecdef from pg_proc where oid='private.get_fulfillment_snapshot(text,uuid)'::regprocedure),'DB checks permissions'),
 ('SEC08 read wrapper security invoker',not (select prosecdef from pg_proc where oid='public.get_fulfillment_snapshot(text,uuid)'::regprocedure),'No public definer wrapper'),
 ('SEC16 sourcing execute authenticated',has_function_privilege('authenticated','public.fulfillment_sourcing(jsonb)','EXECUTE'),'Sourcing available to staff after RPC authorization'),
 ('SEC17 sourcing anonymous denied',not has_function_privilege('anon','public.fulfillment_sourcing(jsonb)','EXECUTE'),'No anonymous purchasing'),
 ('SEC18 sourcing private security definer',(select prosecdef from pg_proc where oid='private.fulfillment_sourcing(jsonb)'::regprocedure),'Authorizes live permissions'),
 ('SEC19 sourcing public security invoker',not (select prosecdef from pg_proc where oid='public.fulfillment_sourcing(jsonb)'::regprocedure),'Invoker wrapper required');
 select count(*) into cnt from pg_class where oid in (
 'public.fulfillment_sources'::regclass,'public.fulfillment_packs'::regclass,
 'public.fulfillment_pack_lines'::regclass,'public.delivery_runs'::regclass,
 'public.delivery_run_stops'::regclass,'public.delivery_dispatch_lines'::regclass,
 'public.delivery_pods'::regclass,'public.delivery_pod_lines'::regclass,
 'public.delivery_replacement_cases'::regclass,'public.delivery_billing_handoffs'::regclass,
 'public.delivery_billing_handoff_lines'::regclass,'public.fulfillment_operation_requests'::regclass,
 'public.fleet_drivers'::regclass,'public.fleet_vehicles'::regclass) and relrowsecurity;
 insert into phase3d_security values('SEC09 every new table RLS',cnt=14,cnt::text);
 select count(*) into cnt from pg_class where oid in (
 'public.fulfillment_sources'::regclass,'public.fulfillment_packs'::regclass,
 'public.fulfillment_pack_lines'::regclass,'public.delivery_runs'::regclass,
 'public.delivery_run_stops'::regclass,'public.delivery_dispatch_lines'::regclass,
 'public.delivery_pods'::regclass,'public.delivery_pod_lines'::regclass,
 'public.delivery_replacement_cases'::regclass,'public.delivery_billing_handoffs'::regclass,
 'public.delivery_billing_handoff_lines'::regclass,'public.fulfillment_operation_requests'::regclass,
 'public.fleet_drivers'::regclass,'public.fleet_vehicles'::regclass)
 and (has_table_privilege('authenticated',oid,'INSERT') or has_table_privilege('authenticated',oid,'UPDATE')
  or has_table_privilege('authenticated',oid,'DELETE'));
 insert into phase3d_security values('SEC10 no table direct mutation grants',cnt=0,cnt::text);
 denied:=false;
 begin perform public.fulfillment_action(jsonb_build_object('action','dispatch','runId',
  '00000000-0000-4000-8000-000000000000','idempotencyKey','SEC-3D-UNKN'));
 exception when sqlstate 'P0002' then denied:=true;end;
 insert into phase3d_security values('SEC11 guarded dispatch checks real run',denied,'Expected P0002');
 insert into public.fleet_drivers(full_name,license_number)
 values('Security Test Driver','TEST-SEC-3D-LIC') returning id into driver;
 insert into public.fleet_vehicles(registration,capacity_kg)
 values('TEST-SEC-3D-VEH',100) returning id into vehicle;
 snap:=public.get_fulfillment_snapshot(null,null);
 insert into phase3d_security values('SEC12 administrator sees fleet',
 jsonb_array_length(snap->'drivers')>0 and jsonb_array_length(snap->'vehicles')>0,'Expected registered fleet');
 update public.users set role_id=sales_role where id=actor;
 snap:=public.get_fulfillment_snapshot(null,null);
 insert into phase3d_security values('SEC13 orders reader does not see fleet PII',
 jsonb_array_length(snap->'drivers')=0 and jsonb_array_length(snap->'vehicles')=0,'Least privilege');
 denied:=false;
 begin perform public.fulfillment_action(jsonb_build_object('action','register_vehicle',
  'registration','TEST-SEC-3D-V2','idempotencyKey','SEC-3D-VEH-UNAUTH'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3d_security values('SEC14 Sales Representative cannot manage fleet',denied,'Expected 42501');
 denied:=false;
 begin perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId','00000000-0000-4000-8000-000000000000','idempotencyKey','SEC-3D-POD-UNAUTH'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3d_security values('SEC15 Sales Representative cannot verify POD',denied,'Expected 42501');
 denied:=false;
 begin perform public.fulfillment_sourcing(jsonb_build_object('action','create_direct_pr',
  'orderId','NO-SUCH-ORDER','idempotencyKey','SEC-3D-SOURCE-UNAUTH'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3d_security values('SEC20 Sales Representative cannot create direct PR',denied,'Expected 42501');
 update public.users set role_id=old_role where id=actor;
end $test$;
select name,passed,left(detail,150) from phase3d_security order by name;
select count(*) checks,count(*) filter(where passed) passed,count(*) filter(where passed is not true) failed from phase3d_security;
do $verify$ begin if exists(select 1 from phase3d_security where passed is not true) then
 raise exception 'Phase 3D security regression failed';end if;end$verify$;
rollback;
