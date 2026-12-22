begin;
create temporary table pick_receiving_regression(test_name text,passed boolean,detail text);
do $t$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 wh text:='TEST-PICK-REC-WH';
 prod text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 today date:=timezone('Africa/Nairobi',now())::date;
 po_result jsonb; receipt jsonb;
 po text; po_line uuid; n bigint; amount numeric; batch text;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values(wh,'Picking receiving regression','TPREGR','Ambient','Active');
 po_result:=public.create_purchase_request(jsonb_build_object(
 'purpose','Bulk Stock Procurement','warehouse_id',wh,'supplier_id','SUP-0001','expected_date',today+1,
 'lines',jsonb_build_array(jsonb_build_object('product_id',prod,'quantity',300,'unit_cost_kes',120))));
 po:=po_result->>'purchaseOrderId';
 insert into pick_receiving_regression values
 ('REG01 bulk procurement produces PO',po is not null,po_result::text);
 select id into po_line from public.purchase_order_lines where purchase_order_id=po;
 insert into pick_receiving_regression values('REG02 PO line exists',po_line is not null,po_line::text);
 receipt:=public.record_goods_receipt(
 po,today,'TEST-PICK-REC-REF','TEST-PICK-INV-REF','TEST-PICK-GR-KEY',
 jsonb_build_array(jsonb_build_object('purchase_order_line_id',po_line,'quantity',300,'unit_cost_kes',120,'expiry_date',today+50)),today+30);
 insert into pick_receiving_regression values('REG03 bulk receiving succeeds',(receipt->>'totalKes')::numeric=36000,receipt::text);
 select count(*) into n from public.stock_batches where warehouse_id=wh and available_qty=300 and reserved_qty=0;
 insert into pick_receiving_regression values('REG04 batch physical 300 reserved zero',n=1,n::text);
 select id into batch from public.stock_batches where warehouse_id=wh;
 select count(*) into n from public.stock_batches b
 join public.goods_receipt_lines gl on gl.id=b.source_goods_receipt_line_id
 where b.id=batch and gl.received_quantity=300;
 insert into pick_receiving_regression values('REG05 supplier receipt provenance',n=1,n::text);
 select count(*) into n from public.stock_movements
 where batch_id=batch and movement_type='Receipt' and quantity_delta=300
 and reference_type='Goods Receipt';
 insert into pick_receiving_regression values('REG06 positive receiving movement retained',n=1,n::text);
 select count(*) into n from public.supplier_payables
 where supplier_invoice_id=(receipt->>'supplierInvoiceId') and total_amount_kes=36000;
 insert into pick_receiving_regression values('REG07 invoice and payable unchanged',n=1,n::text);
 select count(*) into n from public.stock_picking_requests where warehouse_id=wh;
 insert into pick_receiving_regression values('REG08 receiving never creates picking request',n=0,n::text);
end;$t$;
select test_name,passed,case when passed then left(detail,100) else detail end from pick_receiving_regression order by test_name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from pick_receiving_regression;
do $verify$ begin
 if exists (select 1 from pick_receiving_regression where passed is not true) then
  raise exception 'Phase 3C.3.4 receiving suite failed';
 end if;
end $verify$;
rollback;
