begin;
create temporary table phase3d_checks(name text,passed boolean,detail text);
do $test$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 product text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wh text:='TEST-3D-WH';
 batch text:='TEST-3D-BATCH';
 today date:=timezone('Africa/Nairobi',now())::date;
 ord jsonb; pr jsonb; receipt jsonb;
 reserved jsonb;picked jsonb;
 driver jsonb;vehicle jsonb; packed jsonb;scheduled jsonb;dispatched jsonb;
 pod jsonb;verified jsonb;replay jsonb; snapshot jsonb;
 v_order_id text;line_id text; po_line uuid; po text;
 lines jsonb; r record; stop_uuid uuid; num numeric; count_rows bigint; denied boolean;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)
 values(wh,'3D Test Warehouse','TEST3D','Ambient','Active');
 insert into public.stock_batches(
  id,product_id,warehouse_id,batch_number,bin_code,received_date,expiry_date,
  available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values(batch,product,wh,'3D-LOT-001','A1',today-1,today+30,80,0,120,'Approved',1);
 ord:=public.fulfillment_action(jsonb_build_object(
  'action','create_order','idempotencyKey','3d-create-1',
  'order',jsonb_build_object('customer_id','CUS-201',
   'channel','Institutional Contract','status','Confirmed',
   'requested_delivery_date',today+4,
   'lines',jsonb_build_array(jsonb_build_object(
    'product_id',product,'quantity',380,'unit_price_kes',150)))));
 v_order_id:=ord->>'orderId';line_id:=ord->'lines'->0->>'id';
 insert into phase3d_checks values
 ('A01 persisted order created',v_order_id is not null,ord::text),
 ('A02 order line created',line_id is not null,ord::text);
 reserved:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,
  'warehouse_id',wh,'quantity',80,'idempotency_key','3d-res-1'));
 picked:=public.pick_order_stock(jsonb_build_object(
  'reservation_request_id',reserved->>'reservationRequestId',
  'quantity',80,'idempotency_key','3d-pick-1'));
 select count(*) into count_rows from public.fulfillment_sources
  where order_line_id=line_id and source_type='Warehouse Pick' and source_qty=80;
 insert into phase3d_checks values('A03 warehouse pick produces source',count_rows=1,count_rows::text);
 select available_qty into num from public.stock_batches where id=batch;
 insert into phase3d_checks values('A04 physical stock debited only by pick',num=0,num::text);
 pr:=public.create_purchase_request(jsonb_build_object(
  'purpose','Direct Customer Fulfillment','customer_order_id',v_order_id,
  'supplier_id','SUP-0001','expected_date',today+1,
  'lines',jsonb_build_array(jsonb_build_object(
   'product_id',product,'quantity',300,'unit_cost_kes',120,
   'customer_order_line_id',line_id))));
 po:=pr->>'purchaseOrderId';
 select id into po_line from public.purchase_order_lines where purchase_order_id=po;
 insert into phase3d_checks values('A05 direct procurement created',po_line is not null,pr::text);
 receipt:=public.record_goods_receipt(
  po,today,'TEST3D-REC','TEST3D-INV','TEST3D-GR-1',
  jsonb_build_array(jsonb_build_object('purchase_order_line_id',po_line,
   'quantity',300,'unit_cost_kes',120)),today+30);
 select count(*) into count_rows from public.fulfillment_sources
  where order_line_id=line_id and source_type='Direct Supplier Collection' and source_qty=300;
 insert into phase3d_checks values('A06 direct receipt produces source',count_rows=1,receipt::text);
 select count(*) into count_rows from public.stock_batches where product_id=product
  and warehouse_id=wh;
 insert into phase3d_checks values('A07 direct receipt does not post warehouse stock',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.fulfillment_sources where order_line_id=line_id;
 insert into phase3d_checks values('A08 exactly two distinct physical sources',count_rows=2,count_rows::text);
 select unallocated_qty into num from private.get_order_line_demand(line_id);
 insert into phase3d_checks values('A09 open sourcing demand fully committed',num=0,num::text);
 driver:=public.fulfillment_action(jsonb_build_object('action','register_driver',
  'fullName','Test ThreeD Driver','licenseNumber','TEST-3D-LIC-01',
  'idempotencyKey','3d-driver-1'));
 vehicle:=public.fulfillment_action(jsonb_build_object('action','register_vehicle',
  'registration','TEST-3D-VEH-01','capacityKg',500,
  'idempotencyKey','3d-vehicle-1'));
 insert into phase3d_checks values('A10 driver registered',driver->>'driverId' is not null,driver::text);
 insert into phase3d_checks values('A11 vehicle registered',vehicle->>'vehicleId' is not null,vehicle::text);
 packed:=public.fulfillment_action(jsonb_build_object('action','pack','orderId',v_order_id,
  'idempotencyKey','3d-pack-1',
  'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',380))));
 insert into phase3d_checks values('A12 packed goods from actual sources',packed->>'packId' is not null,packed::text);
 select coalesce(sum(quantity),0) into num from public.fulfillment_pack_lines
  where pack_id=(packed->>'packId')::uuid;
 insert into phase3d_checks values('A13 exactly 380 packed units',num=380,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','pack','orderId',v_order_id,
   'idempotencyKey','3d-pack-extra',
   'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',1))));
 exception when check_violation then denied:=true;end;
 insert into phase3d_checks values('A14 cannot pack source more than once',denied,'Expected check violation');
 scheduled:=public.fulfillment_action(jsonb_build_object('action','schedule',
  'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
  'deliveryDate',today+1,'idempotencyKey','3d-sched-1',
  'stops',jsonb_build_array(jsonb_build_object(
   'packId',packed->>'packId','deliveryAddress','Nairobi test recipient address'))));
 insert into phase3d_checks values('A15 delivery run scheduled',scheduled->>'status'='Scheduled',scheduled::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','schedule',
   'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
   'deliveryDate',today+1,'idempotencyKey','3d-sched-duplicate',
   'stops',jsonb_build_array(jsonb_build_object(
    'packId',packed->>'packId','deliveryAddress','Nairobi test recipient address'))));
 exception when unique_violation then denied:=true;end;
 insert into phase3d_checks values('A16 pack cannot be scheduled twice',denied,'Expected unique violation');
 dispatched:=public.fulfillment_action(jsonb_build_object('action','dispatch',
  'runId',scheduled->>'runId','idempotencyKey','3d-dispatch-1'));
 insert into phase3d_checks values('A17 delivery dispatched',dispatched->>'status'='Dispatched',dispatched::text);
 select count(*) into count_rows from public.delivery_dispatch_lines dl
 join public.delivery_run_stops s on s.id=dl.stop_id
 where s.run_id=(scheduled->>'runId')::uuid;
 insert into phase3d_checks values('A18 two source-specific dispatch lines',count_rows=2,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoffs where order_id=v_order_id;
 insert into phase3d_checks values('A19 no billing before POD verification',count_rows=0,count_rows::text);
 select jsonb_agg(jsonb_build_object('dispatchLineId',dl.id,
  'receivedQty',dl.dispatched_qty,
  'acceptedQty',case when src.source_type='Warehouse Pick' then dl.dispatched_qty-10 else dl.dispatched_qty-5 end,
  'rejectedQty',case when src.source_type='Warehouse Pick' then 10 else 5 end))
 into lines from public.delivery_dispatch_lines dl
 join public.fulfillment_sources src on src.id=dl.source_id
 join public.delivery_run_stops stop on stop.id=dl.stop_id
 where stop.run_id=(scheduled->>'runId')::uuid;
 select s.id into stop_uuid from public.delivery_run_stops s where s.run_id=(scheduled->>'runId')::uuid;
 pod:=public.fulfillment_action(jsonb_build_object('action','record_pod',
  'stopId',stop_uuid,'recipientName','Verified Customer Recipient',
  'recipientRole','Storekeeper','lines',lines,'idempotencyKey','3d-pod-1'));
 insert into phase3d_checks values('A20 customer POD captured',pod->>'status'='Submitted',pod::text);
 insert into phase3d_checks values('A21 discrepancy detected',(pod->>'hasDiscrepancies')::boolean,pod::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3d_checks values('A22 submission alone does not fulfill',num=0,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','resolution','Schedule Re-delivery',
   'idempotencyKey','3d-verify-no-notes'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into phase3d_checks values('A23 discrepancy requires resolution notes',denied,'Expected validation');
 verified:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Schedule Re-delivery',
  'resolutionNotes','Customer refused fifteen damaged goods',
  'replacementDate',today+3,
  'idempotencyKey','3d-verify-1'));
 insert into phase3d_checks values('A24 verified POD submitted',verified->>'status'='Verified',verified::text);
 insert into phase3d_checks values('A25 accepted total is 365',(verified->>'billableTotalKes')::numeric=54750,verified::text);
 insert into phase3d_checks values('A26 order partially fulfilled',verified->>'orderStatus'='Partially Fulfilled',verified::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3d_checks values('A27 fulfilledQty updated once from verified POD',num=365,num::text);
 select warehouse_committed_qty,direct_committed_qty,unallocated_qty into r
 from private.get_order_line_demand(line_id);
 insert into phase3d_checks values('A28 warehouse commitment settled on verified POD',r.warehouse_committed_qty=0,r::text);
 insert into phase3d_checks values('A29 supplier commitment settled on verified POD',r.direct_committed_qty=0,r::text);
 insert into phase3d_checks values('A30 rejected customer goods become available demand',r.unallocated_qty=15,r::text);
 select count(*) into count_rows from public.delivery_replacement_cases
  where order_id=v_order_id and required_qty=15 and status='Open';
 insert into phase3d_checks values('A31 replacement case only for unallocated deficit',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoffs
  where order_id=v_order_id and status='Ready' and billable_total_kes=54750;
 insert into phase3d_checks values('A32 one idempotent billing handoff',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoff_lines hl
 join public.delivery_billing_handoffs h on h.id=hl.handoff_id
 where h.order_id=v_order_id;
 insert into phase3d_checks values('A33 billable lines attributed to sources',count_rows=2,count_rows::text);
 replay:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Schedule Re-delivery',
  'resolutionNotes','Customer refused fifteen damaged goods',
  'replacementDate',today+3,'idempotencyKey','3d-verify-1'));
 insert into phase3d_checks values('A34 idempotent POD replay',(replay->>'replayed')::boolean,replay::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3d_checks values('A35 replay did not bill twice',num=365,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','resolution','Schedule Re-delivery',
   'resolutionNotes','Different payload conflict','idempotencyKey','3d-verify-1'));
 exception when unique_violation then denied:=true;end;
 insert into phase3d_checks values('A36 key reuse with different payload rejected',denied,'Expected unique violation');
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','idempotencyKey','3d-verify-new-key'));
 exception when unique_violation then denied:=true;end;
 insert into phase3d_checks values('A37 different key cannot double-verify POD',denied,'Expected unique violation');
 select count(*) into count_rows from public.delivery_runs
  where id=(scheduled->>'runId')::uuid and status='Completed';
 insert into phase3d_checks values('A38 completed run after verified stop',count_rows=1,count_rows::text);
 snapshot:=public.get_fulfillment_snapshot(v_order_id,(scheduled->>'runId')::uuid);
 insert into phase3d_checks values('A39 snapshot has two sourced lines',jsonb_array_length(snapshot->'sources')=2,snapshot::text);
 insert into phase3d_checks values('A40 snapshot preserves billing handoff',jsonb_array_length(snapshot->'billingHandoffs')=1,snapshot::text);
 -- Replacement journey. A fully short second delivery is verified with ZERO
 -- accepted units and must neither advance fulfillment nor issue a new handoff.
 insert into public.stock_batches(
   id,product_id,warehouse_id,batch_number,bin_code,received_date,expiry_date,
   available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values('TEST-3D-BATCH-REPLACEMENT',product,wh,'3D-LOT-REPLACEMENT','R1',
   today,today+30,15,0,120,'Approved',2);
 reserved:=public.reserve_order_stock(jsonb_build_object(
   'order_line_id',line_id,'warehouse_id',wh,'quantity',15,
   'idempotency_key','3d-res-replacement'));
 insert into phase3d_checks values('A41 rejected goods can be sourced again',
   (reserved->>'reservedQuantity')::numeric=15,reserved::text);
 picked:=public.pick_order_stock(jsonb_build_object(
   'reservation_request_id',reserved->>'reservationRequestId',
   'quantity',15,'idempotency_key','3d-pick-replacement'));
 insert into phase3d_checks values('A42 replacement goods physically picked',
   (picked->>'pickedQuantity')::numeric=15,picked::text);
 packed:=public.fulfillment_action(jsonb_build_object('action','pack',
   'orderId',v_order_id,'idempotencyKey','3d-pack-replacement',
   'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',15))));
 insert into phase3d_checks values('A43 replacement pack sourced',
   packed->>'packId' is not null,packed::text);
 scheduled:=public.fulfillment_action(jsonb_build_object('action','schedule',
   'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
   'deliveryDate',today+2,'idempotencyKey','3d-sched-replacement',
   'stops',jsonb_build_array(jsonb_build_object(
     'packId',packed->>'packId','deliveryAddress','Nairobi replacement delivery address'))));
 insert into phase3d_checks values('A44 replacement delivery assigned',
   scheduled->>'runId' is not null,scheduled::text);
 dispatched:=public.fulfillment_action(jsonb_build_object('action','dispatch',
   'runId',scheduled->>'runId','idempotencyKey','3d-dispatch-replacement'));
 insert into phase3d_checks values('A45 replacement delivery dispatched',
   dispatched->>'status'='Dispatched',dispatched::text);
 select s.id into stop_uuid from public.delivery_run_stops s
 where s.run_id=(scheduled->>'runId')::uuid;
 select jsonb_agg(jsonb_build_object('dispatchLineId',dl.id,
    'receivedQty',0,'acceptedQty',0,'rejectedQty',0))
 into lines from public.delivery_dispatch_lines dl where dl.stop_id=stop_uuid;
 pod:=public.fulfillment_action(jsonb_build_object('action','record_pod',
  'stopId',stop_uuid,'recipientName','Customer Site Representative',
  'lines',lines,'idempotencyKey','3d-pod-replacement'));
 insert into phase3d_checks values('A46 zero-received POD is discrepant',
   (pod->>'hasDiscrepancies')::boolean,pod::text);
 verified:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Accept Final Quantities',
  'resolutionNotes','No replacement goods were received at the site',
  'idempotencyKey','3d-verify-replacement'));
 insert into phase3d_checks values('A47 no billing when zero accepted',
  (verified->>'billableTotalKes')::numeric=0
   and verified->>'billingHandoffId' is null,verified::text);
 select count(*) into count_rows from public.delivery_billing_handoffs
 where order_id=v_order_id;
 insert into phase3d_checks values('A48 zero-accepted delivery cannot duplicate invoice',
  count_rows=1,count_rows::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3d_checks values('A49 zero-accepted delivery cannot advance fulfilled',
  num=365,num::text);
 select unallocated_qty into num from private.get_order_line_demand(line_id);
 insert into phase3d_checks values('A50 zero-accepted dispatch reopens unmet demand',
  num=15,num::text);
 select coalesce(sum(bl.line_total_kes),0)-
  (select billable_total_kes from public.delivery_billing_handoffs
   where order_id=v_order_id limit 1) into num
 from public.delivery_billing_handoff_lines bl
 join public.delivery_billing_handoffs bh on bh.id=bl.handoff_id
 where bh.order_id=v_order_id;
 insert into phase3d_checks values('A51 header equals posted source line cents',
  num=0,num::text);
end $test$;
select name,passed,left(detail,130) as detail from phase3d_checks order by name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from phase3d_checks;
do $verify$ begin if exists(select 1 from phase3d_checks where passed is not true) then
 raise exception 'Phase 3D functional verification failed';
 end if;end$verify$;
rollback;
