begin;
create temporary table control_rollback_results(name text,passed boolean,detail text);
create function pg_temp.fail_control_movement() returns trigger language plpgsql as $$
begin
 if new.reference_type='Stock Control' then
  raise exception using errcode='P0001',message='Injected physical-ledger failure';
 end if;
 return new;
end $$;
create function pg_temp.fail_control_record() returns trigger language plpgsql as $$
begin
 raise exception using errcode='P0001',message='Injected operation-record failure';
end $$;
create trigger control_rollback_movement before insert on public.stock_movements
 for each row execute function pg_temp.fail_control_movement();
do $t$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 product text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wa text:='TEST-CTRL-RB-A';wb text:='TEST-CTRL-RB-B';b text:='TEST-CTRL-RB-BATCH';
 today date:=timezone('Africa/Nairobi',now())::date;
 denied boolean;n numeric;k bigint;r jsonb;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values
 (wa,'Control rollback A','TCRBA','Ambient','Active'),(wb,'Control rollback B','TCRBB','Ambient','Active');
 insert into public.stock_batches(id,batch_number,product_id,warehouse_id,bin_code,
  received_date,expiry_date,available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank)
 values(b,b,product,wa,'R1',today-5,today+10,100,0,120,'Approved',1);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',b,
  'quantity',-20,'reason','Rollback: injected movement failure','idempotency_key','ctrl-rb-move'));
 exception when sqlstate 'P0001' then denied:=true;end;
 insert into control_rollback_results values('R01 movement failure propagated',denied,'Expected P0001');
 select available_qty into n from public.stock_batches where id=b;
 insert into control_rollback_results values('R02 physical rolled back',n=100,n::text);
 select count(*) into k from public.stock_movements where reference_type='Stock Control';
 insert into control_rollback_results values('R03 ledger rolled back',k=0,k::text);
 select count(*) into k from public.stock_control_operations where source_batch_id=b;
 insert into control_rollback_results values('R04 control operation rolled back',k=0,k::text);
 select count(*) into k from public.audit_logs where entity_type='Stock Control';
 insert into control_rollback_results values('R05 audit rolled back',k=0,k::text);
 execute 'drop trigger control_rollback_movement on public.stock_movements';
 execute 'create trigger control_rollback_record before insert on public.stock_control_operations
  for each row execute function pg_temp.fail_control_record()';
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',b,
  'quantity',-20,'reason','Rollback: injected audit-record failure','idempotency_key','ctrl-rb-record'));
 exception when sqlstate 'P0001' then denied:=true;end;
 insert into control_rollback_results values('R06 operation-record failure propagated',denied,'Expected P0001');
 select available_qty into n from public.stock_batches where id=b;
 insert into control_rollback_results values('R07 late failure physical rollback',n=100,n::text);
 select count(*) into k from public.stock_movements where reference_type='Stock Control';
 insert into control_rollback_results values('R08 late failure movement rollback',k=0,k::text);
 select count(*) into k from public.stock_control_operations where source_batch_id=b;
 insert into control_rollback_results values('R09 late failure operation rollback',k=0,k::text);
 execute 'drop trigger control_rollback_record on public.stock_control_operations';
 r:=public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',b,
  'quantity',-20,'reason','Successful adjustment after failed attempts','idempotency_key','ctrl-rb-recover'));
 insert into control_rollback_results values('R10 operation recovers after failure',(r->>'physicalAfter')::numeric=80,r::text);
 select count(*) into k from public.stock_movements where reference_id=r->>'operationId' and quantity_delta=-20;
 insert into control_rollback_results values('R11 valid negative adjustment movement',k=1,k::text);
 update public.warehouses set status='Inactive' where id=wa;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',b,
  'quantity',1,'reason','Inactive source warehouse cannot move stock','idempotency_key','ctrl-rb-inactive'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_rollback_results values('R12 inactive source warehouse denied',denied,'Expected 22023');
 update public.warehouses set status='Active' where id=wa;
 update public.stock_batches set quality_status='Quarantined' where id=b;
 r:=public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',b,
  'quantity',5,'reason','Write off physically damaged quarantined stock','idempotency_key','ctrl-rb-quarantine'));
 insert into control_rollback_results values('R13 quarantine wastage allowed',(r->>'physicalAfter')::numeric=75,r::text);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',b,
  'destination_warehouse_id',wb,'quantity',5,'reason','Quarantined stock may not be transferred','idempotency_key','ctrl-rb-unsafe-transfer'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_rollback_results values('R14 quarantine transfer blocked',denied,'Expected 22023');
 update public.stock_batches set quality_status='Approved',expiry_date=today-1 where id=b;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',b,
  'destination_warehouse_id',wb,'quantity',5,'reason','Expired stock must not be relocated','idempotency_key','ctrl-rb-expiry'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_rollback_results values('R15 expiry transfer blocked',denied,'Expected 22023');
 select count(*) into k from public.stock_control_operations where source_batch_id=b;
 insert into control_rollback_results values('R16 only successful controls remain',k=2,k::text);
end $t$;
select name,passed,case when passed then left(detail,110) else detail end
 from control_rollback_results order by name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed
 from control_rollback_results;
do $verify$ begin
 if exists(select 1 from control_rollback_results where passed is not true) then
  raise exception 'Phase 3C.4 rollback test failure';
 end if;
end $verify$;
rollback;
