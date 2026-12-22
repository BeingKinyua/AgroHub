begin;
create temporary table picking_test_results(test_name text,passed boolean,details text);
do $test$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 viewer uuid:='60cce829-ef74-44be-8ae0-4df9b8bd1188';
 product text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wh text:='TEST-PICK-WH';
 today date:=timezone('Africa/Nairobi',now())::date;
 ord jsonb; line_id text; reservation jsonb; pick1 jsonb; pick2 jsonb;
 released jsonb; replay jsonb; x jsonb; other jsonb; remaining numeric;
 phys numeric; reserv numeric; n bigint; denied boolean; err text;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values(wh,'Picking test warehouse','TPICK01','Ambient','Active');
 insert into public.stock_batches(
  id,product_id,warehouse_id,batch_number,bin_code,supplier_id,received_date,expiry_date,
  available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values
 ('TEST-PICK-A',product,wh,'TEST-PICK-A','A01','SUP-0001',today-5,today+2,100,0,120,'Approved',1),
 ('TEST-PICK-B',product,wh,'TEST-PICK-B','A02','SUP-0001',today-5,today+5,200,0,120,'Approved',2),
 ('TEST-PICK-C',product,wh,'TEST-PICK-C','A03','SUP-0001',today-5,today+15,300,0,120,'Approved',3),
 ('TEST-PICK-EXP',product,wh,'TEST-PICK-EXP','A04','SUP-0001',today-5,today+1,60,0,120,'Approved',1);
 -- Expiring batch is only used later; reserve first from A,B,C by quarantine.
 update public.stock_batches set quality_status='Quarantined' where id='TEST-PICK-EXP';
 ord:=public.create_customer_order(jsonb_build_object('customer_id','CUS-201',
 'channel','Institutional Contract','status','Confirmed',
 'requested_delivery_date',today+1,
 'lines',jsonb_build_array(jsonb_build_object('product_id',product,'quantity',900,'unit_price_kes',150))));
 line_id:=ord->'lines'->0->>'id';
 insert into picking_test_results values('P01 order created',ord->>'status'='Confirmed',ord->>'orderId');
 reservation:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wh,'quantity',450,'idempotency_key','test-pick-res-001'));
 insert into picking_test_results values
 ('P02 reservation 450kg',(reservation->>'reservedQuantity')::numeric=450,reservation->>'reservationRequestId'),
 ('P03 FEFO three batch allocation',jsonb_array_length(reservation->'allocations')=3,reservation->'allocations'::text);
 pick1:=public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',125,'idempotency_key','test-pick-125'));
 insert into picking_test_results values
 ('P04 partial pick 125kg',(pick1->>'pickedQuantity')::numeric=125,pick1::text),
 ('P05 partial pick status',pick1->>'status'='Partially Picked',pick1->>'status'),
 ('P06 partial pick two lines',jsonb_array_length(pick1->'allocations')=2,pick1->'allocations'::text),
 ('P07 partial pick first batch',(pick1->'allocations'->0->>'pickedQuantity')::numeric=100,pick1->'allocations'::text),
 ('P08 partial pick remaining reservation',(pick1->>'remainingReservedQuantity')::numeric=325,pick1->>'remainingReservedQuantity'),
 ('P09 picking does not free demand',(pick1->>'remainingOrderDemand')::numeric=450,pick1->>'remainingOrderDemand');
 select sum(available_qty),sum(reserved_qty) into phys,reserv
 from public.stock_batches where id in('TEST-PICK-A','TEST-PICK-B','TEST-PICK-C');
 insert into picking_test_results values
 ('P10 physical after first pick',phys=475,phys::text),
 ('P11 reserved after first pick',reserv=325,reserv::text),
 ('P12 ATP unchanged after pick',phys-reserv=150,(phys-reserv)::text);
 replay:=public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',125,'idempotency_key','test-pick-125'));
 insert into picking_test_results values
 ('P13 idempotency replay',(replay->>'replayed')::boolean and replay->>'pickingRequestId'=pick1->>'pickingRequestId',replay::text);
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',126,'idempotency_key','test-pick-125'));
 exception when unique_violation then denied:=true;end;
 insert into picking_test_results values('P14 conflicting key rejected',denied,'Expected 23505');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',326,'idempotency_key','test-pick-over'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P15 overpick rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',0.0001,'idempotency_key','test-pick-precision'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P16 decimal precision rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',-1,'idempotency_key','test-pick-negative'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P17 negative quantity rejected',denied,'Expected 22023');
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity','42','idempotency_key','test-pick-string'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P18 string quantity rejected',denied,'Expected 22023');
 released:=public.release_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',100,'idempotency_key','test-pick-release-100'));
 insert into picking_test_results values
 ('P19 release 100 after pick',(released->>'releasedQuantity')::numeric=100,released::text),
 ('P20 release frees ATP',(released->>'remainingOrderDemand')::numeric=550,released->>'remainingOrderDemand');
 pick2:=public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',225,'idempotency_key','test-pick-225'));
 insert into picking_test_results values
 ('P21 complete remaining pick',(pick2->>'pickedQuantity')::numeric=225,pick2::text),
 ('P22 no outstanding after pick',(pick2->>'remainingReservedQuantity')::numeric=0,pick2->>'remainingReservedQuantity'),
 ('P23 demand conservatively retained',(pick2->>'remainingOrderDemand')::numeric=550,pick2->>'remainingOrderDemand');
 select sum(available_qty),sum(reserved_qty) into phys,reserv
 from public.stock_batches where id in('TEST-PICK-A','TEST-PICK-B','TEST-PICK-C');
 insert into picking_test_results values
 ('P24 total picked 350 phys 250',phys=250,phys::text),
 ('P25 remaining reserved zero',reserv=0,reserv::text),
 ('P26 ATP after release and pick',phys-reserv=250,(phys-reserv)::text);
 select count(*) into n from public.stock_reservations
 where reservation_request_id=(reservation->>'reservationRequestId')::uuid and status='Picked and Released';
 insert into picking_test_results values('P27 terminal mixed status',n=1,n::text);
 select count(*) into n from public.stock_reservations
 where reservation_request_id=(reservation->>'reservationRequestId')::uuid and status='Picked';
 insert into picking_test_results values('P28 terminal picked statuses',n=2,n::text);
 select count(*) into n from public.stock_picking_lines where picking_request_id in((pick1->>'pickingRequestId')::uuid,(pick2->>'pickingRequestId')::uuid);
 insert into picking_test_results values('P29 picking lines five records',n=4,n::text);
 select coalesce(sum(quantity_delta),0) into remaining from public.stock_movements
 where reference_type='Stock Picking' and reference_id in (pick1->>'pickingRequestId',pick2->>'pickingRequestId');
 insert into picking_test_results values('P30 negative movements -350',remaining=-350,remaining::text);
 select count(*) into n from public.stock_movements
 where reference_type='Stock Picking' and reference_id in(pick1->>'pickingRequestId',pick2->>'pickingRequestId')
 and movement_type='Pick' and quantity_delta<0 and from_warehouse_id=wh and from_bin_code is not null;
 insert into picking_test_results values('P31 movement lineage per line',n=4,n::text);
 select count(*) into n from public.stock_picking_lines pl join public.stock_movements sm on sm.id=pl.movement_id
 where sm.reference_line_id=pl.id::text and sm.quantity_delta=-pl.picked_qty and sm.batch_id=pl.batch_id;
 insert into picking_test_results values('P32 movement/picking reconciliation',n=4,n::text);
 select count(*) into n from public.audit_logs where entity_type='Stock Picking'
 and entity_id in(pick1->>'pickingRequestId',pick2->>'pickingRequestId');
 insert into picking_test_results values('P33 audit records',n=2,n::text);
 select count(*) into n from public.stock_batches b
 left join(select batch_id,sum(reserved_qty-picked_qty-released_qty) qty from public.stock_reservations group by batch_id) s on s.batch_id=b.id
 where b.warehouse_id=wh and b.reserved_qty<>coalesce(s.qty,0);
 insert into picking_test_results values('P34 batch reconciliation',n=0,n::text);
 select count(*) into n from public.orders where id=ord->>'orderId' and status='Confirmed';
 insert into picking_test_results values('P35 order status unchanged',n=1,n::text);
 select count(*) into n from public.customer_order_lines where id=line_id and fulfilled_quantity=0;
 insert into picking_test_results values('P36 no premature fulfilment',n=1,n::text);
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',1,'idempotency_key','test-pick-empty'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P37 exhausted reservation denied',denied,'Expected 22023');
 -- Reserve expiring stock while valid, then make it expired after reservation.
 update public.stock_batches set quality_status='Approved' where id='TEST-PICK-EXP';
 other:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wh,'quantity',40,'idempotency_key','test-pick-exp-res'));
 update public.stock_batches set expiry_date=today-1 where id='TEST-PICK-EXP';
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',other->>'reservationRequestId','quantity',20,'idempotency_key','test-pick-exp'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into picking_test_results values('P38 expired batch blocked',denied,'Expected 22023');
 x:=public.release_order_stock(jsonb_build_object('reservation_request_id',other->>'reservationRequestId','idempotency_key','test-pick-exp-release'));
 insert into picking_test_results values('P39 expired reservation releasable',(x->>'releasedQuantity')::numeric=40,x::text);
 -- Verify actual user authorization (JWT claim used in local database tests).
 perform set_config('request.jwt.claim.sub',viewer::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer,'role','authenticated')::text,true);
 denied:=false;
 begin perform public.pick_order_stock(jsonb_build_object('reservation_request_id',reservation->>'reservationRequestId','quantity',1,'idempotency_key','test-pick-viewer'));
 exception when insufficient_privilege then denied:=true;end;
 insert into picking_test_results values('P40 viewer permission rejected',denied,'Expected 42501');
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
end;$test$;
select test_name,passed,case when passed then left(details,110) else details end details from picking_test_results order by test_name;
select count(*) total,count(*)filter(where passed) passed,count(*)filter(where passed is not true) failed from picking_test_results;
do $verify$ begin
 if exists (select 1 from picking_test_results where passed is not true) then
  raise exception 'Phase 3C.3.4 functional suite failed';
 end if;
end $verify$;
rollback;
