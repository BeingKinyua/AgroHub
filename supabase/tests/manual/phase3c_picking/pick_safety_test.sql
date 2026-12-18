begin;
create temporary table pick_safety_results(test_name text,passed boolean,detail text);
create function pg_temp.abort_pick_movement() returns trigger
 language plpgsql as $$
begin
 if new.reference_type='Stock Picking' then
  raise exception using errcode='P0001',message='Injected movement posting failure';
 end if;
 return new;
end $$;
create trigger test_abort_pick_movement after insert on public.stock_movements
 for each row execute function pg_temp.abort_pick_movement();
do $t$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 product text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wh text:='TEST-PICK-SAFE-WH';today date:=timezone('Africa/Nairobi',now())::date;
 ord jsonb;line_id text;res jsonb;picked jsonb;x jsonb;
 denied boolean;n bigint;physical_qty numeric;v_reserved numeric;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values(wh,'Picking safety warehouse','TPSAFE','Ambient','Active');
 insert into public.stock_batches(
  id,product_id,warehouse_id,batch_number,bin_code,received_date,expiry_date,
  available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values
 ('TEST-PS-A',product,wh,'TEST-PS-A','A01',today-5,today+4,200,0,120,'Approved',1),
 ('TEST-PS-B',product,wh,'TEST-PS-B','B01',today-5,today+9,200,0,120,'Approved',2);
 ord:=public.create_customer_order(jsonb_build_object('customer_id','CUS-201',
 'channel','Institutional Contract','status','Confirmed',
 'requested_delivery_date',today+1,
 'lines',jsonb_build_array(jsonb_build_object('product_id',product,'quantity',500,'unit_price_kes',150))));
 line_id:=ord->'lines'->0->>'id';
 res:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wh,'quantity',300,'idempotency_key','test-safe-res'));
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',250,'idempotency_key','test-safe-trigger-abort'));
 exception when sqlstate 'P0001' then denied:=true;end;
 insert into pick_safety_results values('S01 injected late failure propagated',denied,'Expected P0001');
 select sum(available_qty),sum(reserved_qty) into physical_qty,v_reserved from public.stock_batches where warehouse_id=wh;
 insert into pick_safety_results values
 ('S02 physical rollback',physical_qty=400,physical_qty::text),
 ('S03 reservation balance rollback',v_reserved=300,v_reserved::text);
 select count(*) into n from public.stock_movements where reference_type='Stock Picking';
 insert into pick_safety_results values('S04 movement ledger rollback',n=0,n::text);
 select count(*) into n from public.stock_picking_requests;
 insert into pick_safety_results values('S05 request rollback',n=0,n::text);
 select count(*) into n from public.stock_picking_lines;
 insert into pick_safety_results values('S06 picking lines rollback',n=0,n::text);
 select count(*) into n from public.audit_logs where entity_type='Stock Picking';
 insert into pick_safety_results values('S07 picking audit rollback',n=0,n::text);
 select coalesce(sum(picked_qty),0) into physical_qty from public.stock_reservations
 where reservation_request_id=(res->>'reservationRequestId')::uuid;
 insert into pick_safety_results values('S08 picked reservation qty rollback',physical_qty=0,physical_qty::text);
 execute 'drop trigger test_abort_pick_movement on public.stock_movements';
 picked:=public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',250,'idempotency_key','test-safe-after-abort'));
 insert into pick_safety_results values('S09 picking after failure succeeds',(picked->>'pickedQuantity')::numeric=250,picked::text);
 select sum(available_qty),sum(reserved_qty) into physical_qty,v_reserved from public.stock_batches where warehouse_id=wh;
 insert into pick_safety_results values
 ('S10 physical after successful pick',physical_qty=150,physical_qty::text),
 ('S11 reserved after successful pick',v_reserved=50,v_reserved::text);
 -- Packed is terminal for new picks. Verify no second pick is posted.
 update public.orders set status='Packed' where id=ord->>'orderId';
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',25,'idempotency_key','test-safe-packed'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_safety_results values('S12 packed order blocked',denied,'Expected 22023');
 update public.orders set status='Confirmed' where id=ord->>'orderId';
 update public.stock_batches set quality_status='Quarantined' where id='TEST-PS-B';
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',25,'idempotency_key','test-safe-quarantined'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_safety_results values('S13 quarantined reserved batch blocked',denied,'Expected 22023');
 update public.stock_batches set quality_status='Approved' where id='TEST-PS-B';
 update public.warehouses set status='Inactive' where id=wh;
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',25,'idempotency_key','test-safe-inactive'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_safety_results values('S14 inactive warehouse blocked',denied,'Expected 22023');
 x:=public.release_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','idempotency_key','test-safe-release'));
 insert into pick_safety_results values('S15 release after blocked picking',(x->>'releasedQuantity')::numeric=50,x::text);
 select count(*) into n from public.stock_batches b
 left join(select batch_id,sum(reserved_qty-picked_qty-released_qty) qty from public.stock_reservations group by batch_id) s on s.batch_id=b.id
 where b.warehouse_id=wh and b.reserved_qty<>coalesce(s.qty,0);
 insert into pick_safety_results values('S16 final batch reconciliation',n=0,n::text);
end;$t$;
select test_name,passed,case when passed then left(detail,95) else detail end from pick_safety_results order by test_name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from pick_safety_results;
do $verify$ begin
 if exists (select 1 from pick_safety_results where passed is not true) then
  raise exception 'Phase 3C.3.4 safety suite failed';
 end if;
end $verify$;
rollback;
