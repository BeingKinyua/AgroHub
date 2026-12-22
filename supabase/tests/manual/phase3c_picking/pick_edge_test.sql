begin;
create temporary table pick_edge_results(test_name text,passed boolean,detail text);
do $t$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 product text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wh text:='TEST-PICK-EDGE-WH';
 today date:=timezone('Africa/Nairobi',now())::date;
 ord jsonb;line_id text;res jsonb;picked jsonb;x jsonb;
 denied boolean;n bigint;value_num numeric;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values(wh,'Picking edge test','TPEDGE','Ambient','Active');
 insert into public.stock_batches(
  id,product_id,warehouse_id,batch_number,bin_code,received_date,expiry_date,
  available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values
 ('TEST-PE-FIFO-OLD',product,wh,'TEST-PE-FIFO-OLD','F1',today-8,null,150,0,120,'Approved',1),
 ('TEST-PE-FIFO-NEW',product,wh,'TEST-PE-FIFO-NEW','F2',today-2,null,150,0,120,'Approved',2),
 ('TEST-PE-TODAY',product,wh,'TEST-PE-TODAY','F3',today-5,today,100,0,120,'Approved',1);
 -- Make rice temporarily non-expiry tracked within ROLLBACK-scoped test.
 update public.products set expiry_tracked=false where id=product;
 ord:=public.create_customer_order(jsonb_build_object('customer_id','CUS-201',
 'channel','Institutional Contract','status','Confirmed',
 'requested_delivery_date',today+1,
 'lines',jsonb_build_array(jsonb_build_object('product_id',product,'quantity',500,'unit_price_kes',150))));
 line_id:=ord->'lines'->0->>'id';
 res:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wh,'quantity',200,'idempotency_key','test-edge-res'));
 insert into pick_edge_results values
 ('X01 FIFO reservation strategy',res->>'allocationStrategy'='FIFO',res->>'allocationStrategy'),
 ('X02 FIFO oldest batch first',res->'allocations'->0->>'batchId'='TEST-PE-FIFO-OLD',res->'allocations'::text);
 picked:=public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',200,'idempotency_key','test-edge-pick'));
 insert into pick_edge_results values
 ('X03 FIFO picked oldest first',picked->'allocations'->0->>'batchId'='TEST-PE-FIFO-OLD',picked->'allocations'::text),
 ('X04 FIFO full pick 200',(picked->>'pickedQuantity')::numeric=200,picked::text);
 select sum(available_qty) into value_num from public.stock_batches where id in('TEST-PE-FIFO-OLD','TEST-PE-FIFO-NEW','TEST-PE-TODAY');
 insert into pick_edge_results values('X05 physical reduced from400 to200',value_num=200,value_num::text);
 -- Existing quantity cannot be tampered with.
 denied:=false;
 begin update public.stock_reservations set reserved_qty=reserved_qty+5
 where reservation_request_id=(res->>'reservationRequestId')::uuid;
 exception when check_violation then denied:=true;end;
 insert into pick_edge_results values('X06 original reservation immutable',denied,'Expected 23514');
 denied:=false;
 begin update public.stock_reservations set picked_qty=0
 where reservation_request_id=(res->>'reservationRequestId')::uuid;
 exception when check_violation then denied:=true;end;
 insert into pick_edge_results values('X07 picked quantities monotonic',denied,'Expected 23514');
 -- Try invalid order lifecycle states and verify reservation/picking remain blocked.
 update public.orders set status='Cancelled' where id=ord->>'orderId';
 denied:=false;
 begin perform public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wh,'quantity',20,'idempotency_key','test-edge-other'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X08 cancelled order cannot reserve',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',1,'idempotency_key','test-edge-cancelled'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X09 cancelled order cannot pick',denied,'Expected 22023');
 update public.orders set status='Confirmed' where id=ord->>'orderId';
 -- FIFO reservation fully picked: no picking capacity remains.
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',1,'idempotency_key','test-edge-exhausted'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X10 exhausted reservation denied',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock('{}'::jsonb);
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X11 missing payload rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock('[]'::jsonb);
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X12 array payload rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id','invalid','quantity',1,'idempotency_key','test-edge-invalid-id'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X13 invalid UUID rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id','00000000-0000-0000-0000-000000000000','quantity',1,'idempotency_key','test-edge-missing-id'));
 exception when sqlstate 'P0002' then denied:=true;end;
 insert into pick_edge_results values('X14 unknown reservation rejected',denied,'Expected P0002');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',1,'idempotency_key',''));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X15 blank idempotency key rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',1,'idempotency_key',repeat('x',161)));
 exception when sqlstate '22023' then denied:=true;end;
 insert into pick_edge_results values('X16 long idempotency key rejected',denied,'Expected 22023');
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('request.jwt.claims','{}',true);
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',res->>'reservationRequestId','quantity',1,'idempotency_key','test-edge-noauth'));
 exception when insufficient_privilege then denied:=true;end;
 insert into pick_edge_results values('X17 missing authentication rejected',denied,'Expected 42501');
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 -- No changes from failed operations.
 select count(*) into n from public.stock_picking_requests
 where reservation_request_id=(res->>'reservationRequestId')::uuid;
 insert into pick_edge_results values('X18 failed operations add no picks',n=1,n::text);
 select count(*) into n from public.stock_movements where reference_type='Stock Picking' and reference_id=picked->>'pickingRequestId';
 insert into pick_edge_results values('X19 one picking operation creates two moves',n=2,n::text);
 select count(*) into n from public.stock_picking_lines pl join public.stock_movements sm on sm.id=pl.movement_id
 where pl.picking_request_id=(picked->>'pickingRequestId')::uuid and sm.quantity_delta=-pl.picked_qty;
 insert into pick_edge_results values('X20 movement magnitudes reconcile',n=2,n::text);
 select count(*) into n from public.stock_batches b
 left join(select batch_id,sum(reserved_qty-picked_qty-released_qty) qty from public.stock_reservations group by batch_id) s on s.batch_id=b.id
 where b.warehouse_id=wh and b.reserved_qty<>coalesce(s.qty,0);
 insert into pick_edge_results values('X21 physical reservation reconciliation',n=0,n::text);
 select count(*) into n from public.stock_movements where reference_type='Stock Picking' and quantity_delta>0;
 insert into pick_edge_results values('X22 no positive picking movement',n=0,n::text);
end;$t$;
select test_name,passed,case when passed then left(detail,100) else detail end from pick_edge_results order by test_name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from pick_edge_results;
do $verify$ begin
 if exists (select 1 from pick_edge_results where passed is not true) then
  raise exception 'Phase 3C.3.4 edge suite failed';
 end if;
end $verify$;
rollback;
