[Reading 263 lines from start (total: 263 lines, 0 remaining)]

begin;
create temporary table phase3e_checks(name text,passed boolean,detail text);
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
 fin_invoice jsonb; fin_a jsonb; fin_b jsonb; fin_supplier_a jsonb; fin_supplier_b jsonb;
 fin_alloc jsonb; fin_reconcile jsonb; fin_report jsonb; fin_statement jsonb;
 fin_handoff uuid; fin_invoice_id uuid; fin_payable_id text;
 fin_role_original text; fin_role_viewer text; fin_payable_total numeric; fin_amount numeric;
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
 insert into phase3e_checks values
 ('A01 persisted order created',v_order_id is not null,ord::text),
 ('A02 order line created',line_id is not null,ord::text);
 reserved:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,
  'warehouse_id',wh,'quantity',80,'idempotency_key','3d-res-1'));
 picked:=public.pick_order_stock(jsonb_build_object(
  'reservation_request_id',reserved->>'reservationRequestId',
  'quantity',80,'idempotency_key','3d-pick-1'));
 select count(*) into count_rows from public.fulfillment_sources
  where order_line_id=line_id and source_type='Warehouse Pick' and source_qty=80;
 insert into phase3e_checks values('A03 warehouse pick produces source',count_rows=1,count_rows::text);
 select available_qty into num from public.stock_batches where id=batch;
 insert into phase3e_checks values('A04 physical stock debited only by pick',num=0,num::text);
 pr:=public.create_purchase_request(jsonb_build_object(
  'purpose','Direct Customer Fulfillment','customer_order_id',v_order_id,
  'supplier_id','SUP-0001','expected_date',today+1,
  'lines',jsonb_build_array(jsonb_build_object(
   'product_id',product,'quantity',300,'unit_cost_kes',120,
   'customer_order_line_id',line_id))));
 po:=pr->>'purchaseOrderId';
 select id into po_line from public.purchase_order_lines where purchase_order_id=po;
 insert into phase3e_checks values('A05 direct procurement created',po_line is not null,pr::text);
 receipt:=public.record_goods_receipt(
  po,today,'TEST3D-REC','TEST3D-INV','TEST3D-GR-1',
  jsonb_build_array(jsonb_build_object('purchase_order_line_id',po_line,
   'quantity',300,'unit_cost_kes',120)),today+30);
 select count(*) into count_rows from public.fulfillment_sources
  where order_line_id=line_id and source_type='Direct Supplier Collection' and source_qty=300;
 insert into phase3e_checks values('A06 direct receipt produces source',count_rows=1,receipt::text);
 select count(*) into count_rows from public.stock_batches where product_id=product
  and warehouse_id=wh;
 insert into phase3e_checks values('A07 direct receipt does not post warehouse stock',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.fulfillment_sources where order_line_id=line_id;
 insert into phase3e_checks values('A08 exactly two distinct physical sources',count_rows=2,count_rows::text);
 select unallocated_qty into num from private.get_order_line_demand(line_id);
 insert into phase3e_checks values('A09 open sourcing demand fully committed',num=0,num::text);
 driver:=public.fulfillment_action(jsonb_build_object('action','register_driver',
  'fullName','Test ThreeD Driver','licenseNumber','TEST-3D-LIC-01',
  'idempotencyKey','3d-driver-1'));
 vehicle:=public.fulfillment_action(jsonb_build_object('action','register_vehicle',
  'registration','TEST-3D-VEH-01','capacityKg',500,
  'idempotencyKey','3d-vehicle-1'));
 insert into phase3e_checks values('A10 driver registered',driver->>'driverId' is not null,driver::text);
 insert into phase3e_checks values('A11 vehicle registered',vehicle->>'vehicleId' is not null,vehicle::text);
 packed:=public.fulfillment_action(jsonb_build_object('action','pack','orderId',v_order_id,
  'idempotencyKey','3d-pack-1',
  'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',380))));
 insert into phase3e_checks values('A12 packed goods from actual sources',packed->>'packId' is not null,packed::text);
 select coalesce(sum(quantity),0) into num from public.fulfillment_pack_lines
  where pack_id=(packed->>'packId')::uuid;
 insert into phase3e_checks values('A13 exactly 380 packed units',num=380,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','pack','orderId',v_order_id,
   'idempotencyKey','3d-pack-extra',
   'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',1))));
 exception when check_violation then denied:=true;end;
 insert into phase3e_checks values('A14 cannot pack source more than once',denied,'Expected check violation');
 scheduled:=public.fulfillment_action(jsonb_build_object('action','schedule',
  'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
  'deliveryDate',today+1,'idempotencyKey','3d-sched-1',
  'stops',jsonb_build_array(jsonb_build_object(
   'packId',packed->>'packId','deliveryAddress','Nairobi test recipient address'))));
 insert into phase3e_checks values('A15 delivery run scheduled',scheduled->>'status'='Scheduled',scheduled::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','schedule',
   'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
   'deliveryDate',today+1,'idempotencyKey','3d-sched-duplicate',
   'stops',jsonb_build_array(jsonb_build_object(
    'packId',packed->>'packId','deliveryAddress','Nairobi test recipient address'))));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('A16 pack cannot be scheduled twice',denied,'Expected unique violation');
 dispatched:=public.fulfillment_action(jsonb_build_object('action','dispatch',
  'runId',scheduled->>'runId','idempotencyKey','3d-dispatch-1'));
 insert into phase3e_checks values('A17 delivery dispatched',dispatched->>'status'='Dispatched',dispatched::text);
 select count(*) into count_rows from public.delivery_dispatch_lines dl
 join public.delivery_run_stops s on s.id=dl.stop_id
 where s.run_id=(scheduled->>'runId')::uuid;
 insert into phase3e_checks values('A18 two source-specific dispatch lines',count_rows=2,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoffs where order_id=v_order_id;
 insert into phase3e_checks values('A19 no billing before POD verification',count_rows=0,count_rows::text);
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
 insert into phase3e_checks values('A20 customer POD captured',pod->>'status'='Submitted',pod::text);
 insert into phase3e_checks values('A21 discrepancy detected',(pod->>'hasDiscrepancies')::boolean,pod::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3e_checks values('A22 submission alone does not fulfill',num=0,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','resolution','Schedule Re-delivery',
   'idempotencyKey','3d-verify-no-notes'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into phase3e_checks values('A23 discrepancy requires resolution notes',denied,'Expected validation');
 verified:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Schedule Re-delivery',
  'resolutionNotes','Customer refused fifteen damaged goods',
  'replacementDate',today+3,
  'idempotencyKey','3d-verify-1'));
 insert into phase3e_checks values('A24 verified POD submitted',verified->>'status'='Verified',verified::text);
 insert into phase3e_checks values('A25 accepted total is 365',(verified->>'billableTotalKes')::numeric=54750,verified::text);
 insert into phase3e_checks values('A26 order partially fulfilled',verified->>'orderStatus'='Partially Fulfilled',verified::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3e_checks values('A27 fulfilledQty updated once from verified POD',num=365,num::text);
 select warehouse_committed_qty,direct_committed_qty,unallocated_qty into r
 from private.get_order_line_demand(line_id);
 insert into phase3e_checks values('A28 warehouse commitment settled on verified POD',r.warehouse_committed_qty=0,r::text);
 insert into phase3e_checks values('A29 supplier commitment settled on verified POD',r.direct_committed_qty=0,r::text);
 insert into phase3e_checks values('A30 rejected customer goods become available demand',r.unallocated_qty=15,r::text);
 select count(*) into count_rows from public.delivery_replacement_cases
  where order_id=v_order_id and required_qty=15 and status='Open';
 insert into phase3e_checks values('A31 replacement case only for unallocated deficit',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoffs
  where order_id=v_order_id and status='Ready' and billable_total_kes=54750;
 insert into phase3e_checks values('A32 one idempotent billing handoff',count_rows=1,count_rows::text);
 select count(*) into count_rows from public.delivery_billing_handoff_lines hl
 join public.delivery_billing_handoffs h on h.id=hl.handoff_id
 where h.order_id=v_order_id;
 insert into phase3e_checks values('A33 billable lines attributed to sources',count_rows=2,count_rows::text);
 replay:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Schedule Re-delivery',
  'resolutionNotes','Customer refused fifteen damaged goods',
  'replacementDate',today+3,'idempotencyKey','3d-verify-1'));
 insert into phase3e_checks values('A34 idempotent POD replay',(replay->>'replayed')::boolean,replay::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3e_checks values('A35 replay did not bill twice',num=365,num::text);
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','resolution','Schedule Re-delivery',
   'resolutionNotes','Different payload conflict','idempotencyKey','3d-verify-1'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('A36 key reuse with different payload rejected',denied,'Expected unique violation');
 denied:=false;
 begin
  perform public.fulfillment_action(jsonb_build_object('action','verify_pod',
   'podId',pod->>'podId','idempotencyKey','3d-verify-new-key'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('A37 different key cannot double-verify POD',denied,'Expected unique violation');
 select count(*) into count_rows from public.delivery_runs
  where id=(scheduled->>'runId')::uuid and status='Completed';
 insert into phase3e_checks values('A38 completed run after verified stop',count_rows=1,count_rows::text);
 snapshot:=public.get_fulfillment_snapshot(v_order_id,(scheduled->>'runId')::uuid);
 insert into phase3e_checks values('A39 snapshot has two sourced lines',jsonb_array_length(snapshot->'sources')=2,snapshot::text);
 insert into phase3e_checks values('A40 snapshot preserves billing handoff',jsonb_array_length(snapshot->'billingHandoffs')=1,snapshot::text);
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
 insert into phase3e_checks values('A41 rejected goods can be sourced again',
   (reserved->>'reservedQuantity')::numeric=15,reserved::text);
 picked:=public.pick_order_stock(jsonb_build_object(
   'reservation_request_id',reserved->>'reservationRequestId',
   'quantity',15,'idempotency_key','3d-pick-replacement'));
 insert into phase3e_checks values('A42 replacement goods physically picked',
   (picked->>'pickedQuantity')::numeric=15,picked::text);
 packed:=public.fulfillment_action(jsonb_build_object('action','pack',
   'orderId',v_order_id,'idempotencyKey','3d-pack-replacement',
   'lines',jsonb_build_array(jsonb_build_object('orderLineId',line_id,'quantity',15))));
 insert into phase3e_checks values('A43 replacement pack sourced',
   packed->>'packId' is not null,packed::text);
 scheduled:=public.fulfillment_action(jsonb_build_object('action','schedule',
   'driverId',driver->>'driverId','vehicleId',vehicle->>'vehicleId',
   'deliveryDate',today+2,'idempotencyKey','3d-sched-replacement',
   'stops',jsonb_build_array(jsonb_build_object(
     'packId',packed->>'packId','deliveryAddress','Nairobi replacement delivery address'))));
 insert into phase3e_checks values('A44 replacement delivery assigned',
   scheduled->>'runId' is not null,scheduled::text);
 dispatched:=public.fulfillment_action(jsonb_build_object('action','dispatch',
   'runId',scheduled->>'runId','idempotencyKey','3d-dispatch-replacement'));
 insert into phase3e_checks values('A45 replacement delivery dispatched',
   dispatched->>'status'='Dispatched',dispatched::text);
 select s.id into stop_uuid from public.delivery_run_stops s
 where s.run_id=(scheduled->>'runId')::uuid;
 select jsonb_agg(jsonb_build_object('dispatchLineId',dl.id,
    'receivedQty',0,'acceptedQty',0,'rejectedQty',0))
 into lines from public.delivery_dispatch_lines dl where dl.stop_id=stop_uuid;
 pod:=public.fulfillment_action(jsonb_build_object('action','record_pod',
  'stopId',stop_uuid,'recipientName','Customer Site Representative',
  'lines',lines,'idempotencyKey','3d-pod-replacement'));
 insert into phase3e_checks values('A46 zero-received POD is discrepant',
   (pod->>'hasDiscrepancies')::boolean,pod::text);
 verified:=public.fulfillment_action(jsonb_build_object('action','verify_pod',
  'podId',pod->>'podId','resolution','Accept Final Quantities',
  'resolutionNotes','No replacement goods were received at the site',
  'idempotencyKey','3d-verify-replacement'));
 insert into phase3e_checks values('A47 no billing when zero accepted',
  (verified->>'billableTotalKes')::numeric=0
   and verified->>'billingHandoffId' is null,verified::text);
 select count(*) into count_rows from public.delivery_billing_handoffs
 where order_id=v_order_id;
 insert into phase3e_checks values('A48 zero-accepted delivery cannot duplicate invoice',
  count_rows=1,count_rows::text);
 select fulfilled_quantity into num from public.customer_order_lines where id=line_id;
 insert into phase3e_checks values('A49 zero-accepted delivery cannot advance fulfilled',
  num=365,num::text);
 select unallocated_qty into num from private.get_order_line_demand(line_id);
 insert into phase3e_checks values('A50 zero-accepted dispatch reopens unmet demand',
  num=15,num::text);
 select coalesce(sum(bl.line_total_kes),0)-
  (select billable_total_kes from public.delivery_billing_handoffs
   where order_id=v_order_id limit 1) into num
 from public.delivery_billing_handoff_lines bl
 join public.delivery_billing_handoffs bh on bh.id=bl.handoff_id
 where bh.order_id=v_order_id;
 insert into phase3e_checks values('A51 header equals posted source line cents',
  num=0,num::text);

 -- Phase 3E: accepted-only invoicing and subledger lifecycle.
 fin_report:=public.get_finance_snapshot();
 insert into phase3e_checks values(
  'FIN01 verified billing handoff initially ready',
  jsonb_array_length(fin_report->'readyHandoffs')=1,fin_report->'readyHandoffs'::text);
 select id into fin_handoff from public.delivery_billing_handoffs
  where order_id=v_order_id and status='Ready';
 fin_invoice:=public.finance_action(jsonb_build_object(
   'action','issue_invoice','handoffId',fin_handoff,
   'idempotencyKey','3e-issue-1'));
 fin_invoice_id:=(fin_invoice->>'invoiceId')::uuid;
 insert into phase3e_checks values(
  'FIN02 invoice issued from verified accepted POD',
  fin_invoice_id is not null and (fin_invoice->>'amountKes')::numeric=54750,
  fin_invoice::text);
 insert into phase3e_checks values(
  'FIN03 no invoicing of unverified or rejected goods',
  (select subtotal_kes from public.finance_customer_invoices
   where id=fin_invoice_id)=54750,
  fin_invoice::text);
 select coalesce(sum(line_total_kes),0) into num
  from public.finance_customer_invoice_lines where invoice_id=fin_invoice_id;
 insert into phase3e_checks values(
  'FIN04 invoice source lines reconcile exactly to total',num=54750,num::text);
 select count(*) into count_rows
  from public.finance_customer_invoice_lines where invoice_id=fin_invoice_id;
 insert into phase3e_checks values('FIN05 two distinct source lines retained',
  count_rows=2,count_rows::text);
 insert into phase3e_checks values('FIN06 invoice number controlled by DB',
  fin_invoice->>'invoiceNumber' like 'AD-INV-%',fin_invoice->>'invoiceNumber');
 insert into phase3e_checks values('FIN07 handoff marked invoiced',
  (select status from public.delivery_billing_handoffs
   where id=fin_handoff)='Invoiced','Only one invoice per handoff');
 replay:=public.finance_action(jsonb_build_object(
   'action','issue_invoice','handoffId',fin_handoff,
   'idempotencyKey','3e-issue-1'));
 insert into phase3e_checks values('FIN08 same-key invoice retry safe',
  (replay->>'replayed')::boolean and replay->>'invoiceId'=fin_invoice->>'invoiceId',
  replay::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','issue_invoice','handoffId',fin_handoff,
   'idempotencyKey','3e-issue-new-key'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('FIN09 different key cannot invoice same POD twice',
  denied,'Expected unique violation');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
   'action','issue_invoice','handoffId','00000000-0000-4000-8000-000000000001',
   'idempotencyKey','3e-issue-1'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('FIN10 changed retry payload denied',denied,'Expected unique violation');

 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'amountKes',0,'paymentDate',today,'method','M-Pesa Paybill',
  'reference','INVALID-FIN-0','idempotencyKey','3e-invalid-0'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into phase3e_checks values('FIN11 zero-cash transaction rejected',denied,'Invalid amount');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'amountKes',1.001,'paymentDate',today,'method','M-Pesa Paybill',
  'reference','INVALID-FIN-001','idempotencyKey','3e-invalid-precision'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into phase3e_checks values('FIN12 sub-cent amount rejected',denied,'KES cents');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'amountKes',100,'paymentDate',today+1,'method','M-Pesa Paybill',
  'reference','INVALID-FIN-FUTURE','idempotencyKey','3e-invalid-future'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into phase3e_checks values('FIN13 future payment date rejected',denied,'Not posted');

 fin_a:=public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','MP-TEST-FIN-A','method','M-Pesa Paybill',
  'paymentDate',today,'amountKes',6000,'idempotencyKey','3e-cash-1',
  'allocations',jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',4000))));
 insert into phase3e_checks values('FIN14 cash receipt posted and partially applied',
  (fin_a->>'allocatedKes')::numeric=4000
    and (fin_a->>'unappliedKes')::numeric=2000,fin_a::text);
 select balance_kes into num from public.finance_customer_invoices
  where id=fin_invoice_id;
 insert into phase3e_checks values('FIN15 invoice balance after partial receipt',
  num=50750,num::text);
 replay:=public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','MP-TEST-FIN-A','method','M-Pesa Paybill',
  'paymentDate',today,'amountKes',6000,'idempotencyKey','3e-cash-1',
  'allocations',jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',4000))));
 insert into phase3e_checks values('FIN16 receipt replay does not duplicate cash',
  (replay->>'replayed')::boolean and replay->>'paymentId'=fin_a->>'paymentId',
  replay::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','mp-test-fin-a','method','M-Pesa Paybill',
  'paymentDate',today,'amountKes',6000,'idempotencyKey','3e-cash-duplicate'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('FIN17 case-insensitive external reference dedup',
  denied,'Unique direction/reference');
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','MP-TEST-OVER','method','M-Pesa Paybill',
  'paymentDate',today,'amountKes',100,'idempotencyKey','3e-overpay',
  'allocations',jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',101))));
 exception when check_violation then denied:=true;end;
 insert into phase3e_checks values('FIN18 receipt cannot allocate more cash than posted',
  denied,'Expected allocation check');
 fin_b:=public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','BANK-TEST-FIN-B','method','Bank EFT / RTGS',
  'paymentDate',today,'amountKes',50750,'idempotencyKey','3e-cash-2',
  'allocations',jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',50000))));
 insert into phase3e_checks values('FIN19 second partial receipt and unapplied amount',
  (fin_b->>'allocatedKes')::numeric=50000
   and (fin_b->>'unappliedKes')::numeric=750,fin_b::text);
 fin_alloc:=public.finance_action(jsonb_build_object(
  'action','allocate_payment','paymentId',fin_a->>'paymentId',
  'idempotencyKey','3e-allocation-1','allocations',
  jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',750))));
 select balance_kes into num from public.finance_customer_invoices
  where id=fin_invoice_id;
 insert into phase3e_checks values('FIN20 later cash allocation settles invoice',num=0,num::text);
 insert into phase3e_checks values('FIN21 paid invoice status consistent',
  (select status from public.finance_customer_invoices
   where id=fin_invoice_id)='Paid','Fully Paid');
 select coalesce(sum(amount_kes),0) into num from public.finance_payment_allocations
  where invoice_id=fin_invoice_id;
 insert into phase3e_checks values('FIN22 invoice paid equals allocation ledger',
  num=54750,num::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','allocate_payment','paymentId',fin_b->>'paymentId',
  'idempotencyKey','3e-overallocate-1',
  'allocations',jsonb_build_array(jsonb_build_object(
   'invoiceId',fin_invoice_id,'amountKes',1))));
 exception when check_violation then denied:=true;end;
 insert into phase3e_checks values('FIN23 cannot allocate to a paid invoice',denied,'No credit');
 select id,total_amount_kes into fin_payable_id,fin_payable_total
  from public.supplier_payables where purchase_order_id=po limit 1;
 insert into phase3e_checks values('FIN24 supplier invoice obligation carried from procurement',
  fin_payable_id is not null and fin_payable_total=36000,fin_payable_id);
 fin_supplier_a:=public.finance_action(jsonb_build_object(
  'action','record_supplier_disbursement','supplierId','SUP-0001',
  'reference','BANK-TEST-SUP-A','method','Bank EFT / RTGS',
  'paymentDate',today,'amountKes',5000,'idempotencyKey','3e-supplier-1',
  'allocations',jsonb_build_array(jsonb_build_object(
   'payableId',fin_payable_id,'amountKes',3000))));
 insert into phase3e_checks values('FIN25 supplier payout partial + unapplied cash',
  (fin_supplier_a->>'allocatedKes')::numeric=3000
   and (fin_supplier_a->>'unappliedKes')::numeric=2000,fin_supplier_a::text);
 fin_alloc:=public.finance_action(jsonb_build_object(
  'action','allocate_payment','paymentId',fin_supplier_a->>'paymentId',
  'idempotencyKey','3e-supplier-alloc-1',
  'allocations',jsonb_build_array(jsonb_build_object(
   'payableId',fin_payable_id,'amountKes',2000))));
 select balance_kes into num from public.supplier_payables where id=fin_payable_id;
 insert into phase3e_checks values('FIN26 supplier payable balance after separate allocation',
  num=fin_payable_total-5000,num::text);
 fin_supplier_b:=public.finance_action(jsonb_build_object(
  'action','record_supplier_disbursement','supplierId','SUP-0001',
  'reference','BANK-TEST-SUP-B','method','Bank EFT / RTGS',
  'paymentDate',today,'amountKes',31000,'idempotencyKey','3e-supplier-2',
  'allocations',jsonb_build_array(jsonb_build_object(
   'payableId',fin_payable_id,'amountKes',31000))));
 insert into phase3e_checks values('FIN27 supplier payable fully paid',
   (select status from public.supplier_payables where id=fin_payable_id)='Paid'
    and (select balance_kes from public.supplier_payables where id=fin_payable_id)=0,
   fin_supplier_b::text);
 insert into phase3e_checks values('FIN28 supplier applied cash reconciles',
  (select coalesce(sum(amount_kes),0) from public.finance_payment_allocations
   where supplier_payable_id=fin_payable_id)=fin_payable_total,'Payable ledger');

 fin_reconcile:=public.finance_action(jsonb_build_object(
  'action','reconcile_payment','paymentId',fin_a->>'paymentId',
  'bankStatementRef','BANK-STATEMENT-3E-001',
  'notes','Matched with daily M-Pesa settlement',
  'idempotencyKey','3e-reconcile-1'));
 insert into phase3e_checks values('FIN29 payment reconciled once',
  fin_reconcile->>'status'='Reconciled',fin_reconcile::text);
 replay:=public.finance_action(jsonb_build_object(
  'action','reconcile_payment','paymentId',fin_a->>'paymentId',
  'bankStatementRef','BANK-STATEMENT-3E-001',
  'notes','Matched with daily M-Pesa settlement',
  'idempotencyKey','3e-reconcile-1'));
 insert into phase3e_checks values('FIN30 matching reconcile retry safe',
  (replay->>'replayed')::boolean,replay::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','reconcile_payment','paymentId',fin_a->>'paymentId',
  'bankStatementRef','BANK-STATEMENT-3E-002',
  'idempotencyKey','3e-reconcile-2'));
 exception when unique_violation then denied:=true;end;
 insert into phase3e_checks values('FIN31 another reconciliation rejected',
  denied,'Expected unique violation');

 fin_statement:=public.get_finance_customer_statement(
   'CUS-201',today-1,today);
 insert into phase3e_checks values('FIN32 statement contains invoice and both cash receipts',
  jsonb_array_length(fin_statement->'entries')=3,fin_statement::text);
 insert into phase3e_checks values('FIN33 statement includes unapplied customer advances',
  (fin_statement->>'closingBalanceKes')::numeric=-2000,fin_statement::text);
 fin_report:=public.get_finance_snapshot();
 insert into phase3e_checks values('FIN34 invoiced handoff leaves readiness queue',
  jsonb_array_length(fin_report->'readyHandoffs')=0,fin_report->'readyHandoffs'::text);
 insert into phase3e_checks values('FIN35 finance snapshot includes persisted invoice',
  jsonb_array_length(fin_report->'invoices')=1,fin_report->'invoices'::text);
 insert into phase3e_checks values('FIN36 AR payment exposure reconciles',
  (fin_report->'summary'->>'totalReceivablesKes')::numeric=0
   and (fin_report->'summary'->>'unappliedCustomerCashKes')::numeric=2000,
  fin_report->'summary'::text);
 insert into phase3e_checks values('FIN37 AP net balance reconciles',
  (fin_report->'summary'->>'supplierPayablesKes')::numeric=0,
  fin_report->'summary'::text);
 insert into phase3e_checks values('FIN38 payment ledger includes 4 real cash events',
  jsonb_array_length(fin_report->'payments')=4,
  fin_report->'payments'::text);

 select role_id into fin_role_original from public.users where id=actor;
 select id into fin_role_viewer from public.roles where name='Viewer';
 update public.users set role_id=fin_role_viewer where id=actor;
 fin_report:=public.get_finance_snapshot();
 insert into phase3e_checks values('FIN39 finance Viewer retains read-only snapshot',
  jsonb_array_length(fin_report->'invoices')=1
   and not (fin_report->'capabilities'->>'canIssueInvoice')::boolean,
  fin_report->'capabilities'::text);
 denied:=false;
 begin perform public.finance_action(jsonb_build_object(
  'action','record_customer_receipt','customerId','CUS-201',
  'reference','BLOCKED-VIEWER','paymentDate',today,
  'method','Cash','amountKes',10,'idempotencyKey','3e-rbac-viewer'));
 exception when insufficient_privilege then denied:=true;end;
 insert into phase3e_checks values('FIN40 Viewer cannot post cash',denied,'Expected 42501');
 update public.users set role_id=fin_role_original where id=actor;

 select count(*) into count_rows from public.audit_logs
  where entity_type='Finance Operation';
 insert into phase3e_checks values('FIN41 financial posting emits immutable audit events',
  count_rows>=8,count_rows::text);

end $test$;
select name,passed,left(detail,130) as detail from phase3e_checks order by name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from phase3e_checks;
do $verify$ begin if exists(select 1 from phase3e_checks where passed is not true) then
 raise exception 'Phase 3E full-stack financial verification failed';
 end if;end$verify$;
rollback;

[executed on device: HOME-DEVICE (9c1af46d-36e2-4bff-89e5-e4771df56600)]