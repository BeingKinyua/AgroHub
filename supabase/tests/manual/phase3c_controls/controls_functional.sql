begin;
create temporary table control_checks(name text,passed boolean,detail text);
do $test$
declare
 actor uuid:='8160267c-40eb-472b-93d4-dee5c738cac3';
 viewer uuid:='60cce829-ef74-44be-8ae0-4df9b8bd1188';
 prod text:='PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3';
 wa text:='TEST-CTRL-A'; wb text:='TEST-CTRL-B'; batch text:='TEST-CTRL-BATCH';
 today date:=timezone('Africa/Nairobi',now())::date;
 a jsonb;b jsonb;c jsonb;d jsonb;e jsonb;f jsonb;g jsonb;h jsonb;
 req jsonb;ord jsonb;release_result jsonb;pick_result jsonb;
 line_id text; did text;n numeric; k bigint; denied boolean;
begin
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 insert into public.warehouses(id,name,code,zone_type,status)values
 (wa,'Controls A','TESTCA','Ambient','Active'),(wb,'Controls B','TESTCB','Ambient','Active');
 insert into public.stock_batches(
  id,product_id,warehouse_id,batch_number,bin_code,received_date,expiry_date,
  available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank
 ) values (batch,prod,wa,'TEST-CTRL-LOT','A01',today-2,today+50,500,0,120,'Approved',1);
 a:=public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
   'quantity',50,'reason','Counted overage after receiving','idempotency_key','ctrl-adj-01'));
 insert into control_checks values
 ('F01 positive adjustment',(a->>'quantityDelta')::numeric=50,a::text),
 ('F02 adjustment before',(a->>'physicalBefore')::numeric=500,a::text),
 ('F03 adjustment after',(a->>'physicalAfter')::numeric=550,a::text);
 b:=public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
   'quantity',-50,'reason','Correction to counted pallets','idempotency_key','ctrl-adj-02'));
 insert into control_checks values('F04 negative adjustment',(b->>'physicalAfter')::numeric=500,b::text);
 c:=public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',100,'reason','Inter-hub replenishment order','idempotency_key','ctrl-tr-01'));
 did:=c->>'destinationBatchId';
 insert into control_checks values
 ('F05 transfer source -100',(c->>'physicalAfter')::numeric=400,c::text),
 ('F06 transfer destination ID',did is not null,c::text);
 select count(*) into k from public.stock_batches where id=did and available_qty=100 and reserved_qty=0
 and source_stock_batch_id=batch and warehouse_id=wb and unit_cost_kes=120 and expiry_date=today+50;
 insert into control_checks values('F07 transfer preserves provenance',k=1,k::text);
 select coalesce(sum(quantity_delta),0) into n from public.stock_movements
 where reference_id=c->>'operationId' and movement_type='Transfer';
 insert into control_checks values('F08 transfer movement net zero',n=0,n::text);
 select count(*) into k from public.stock_movements
 where reference_id=c->>'operationId' and transfer_group_id=(c->>'operationId')::uuid and
 ((batch_id=batch and quantity_delta=-100) or (batch_id=did and quantity_delta=100));
 insert into control_checks values('F09 paired transfer movements',k=2,k::text);
 d:=public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',batch,
  'quantity',20,'reason','Damaged packaging written off','idempotency_key','ctrl-waste-01'));
 insert into control_checks values('F10 wastage reduces physical',(d->>'physicalAfter')::numeric=380,d::text);
 select count(*) into k from public.stock_movements where reference_id=d->>'operationId'
 and movement_type='Wastage' and quantity_delta=-20;
 insert into control_checks values('F11 wastage movement negative',k=1,k::text);
 e:=public.apply_stock_control(jsonb_build_object('action','reconcile','batch_id',batch,
   'counted_qty',360,'reason','Verified scheduled physical count','idempotency_key','ctrl-count-01'));
 insert into control_checks values
 ('F12 reconciled count 360',(e->>'physicalAfter')::numeric=360,e::text),
 ('F13 count difference -20',(e->>'quantityDelta')::numeric=-20,e::text);
 f:=public.apply_stock_control(jsonb_build_object('action','reconcile','batch_id',batch,
   'counted_qty',360,'reason','Independent recount matches stock','idempotency_key','ctrl-count-02'));
 insert into control_checks values('F14 zero difference count recorded',(f->>'quantityDelta')::numeric=0,f::text);
 select count(*) into k from public.stock_movements where reference_id=f->>'operationId';
 insert into control_checks values('F15 zero difference no movement',k=0,k::text);
 g:=public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
   'quantity',50,'reason','Counted overage after receiving','idempotency_key','ctrl-adj-01'));
 insert into control_checks values
 ('F16 idempotent replay',g->>'replayed'='true' and g->>'operationId'=a->>'operationId',g::text);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',51,'reason','Counted overage after receiving','idempotency_key','ctrl-adj-01'));
 exception when unique_violation then denied:=true;end;
 insert into control_checks values('F17 conflicting idempotency rejected',denied,'Expected 23505');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',batch,
  'quantity',1,'reason','Counted overage after receiving','idempotency_key','ctrl-adj-01'));
 exception when unique_violation then denied:=true;end;
 insert into control_checks values('F18 cross-operation key rejected',denied,'Expected 23505');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',0.0001,'reason','Precision exceeds three decimals','idempotency_key','ctrl-prec'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F19 rejects fourth decimal place',denied,'Expected 22023');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',batch,
  'quantity',-1,'reason','Invalid negative wastage quantity','idempotency_key','ctrl-neg-waste'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F20 rejects negative wastage request',denied,'Expected 22023');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wa,'quantity',1,'reason','Same hub is not transfer','idempotency_key','ctrl-self'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F21 rejects self-transfer',denied,'Expected 22023');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id','NO-SUCH-WH','quantity',1,'reason','Unknown destination warehouse','idempotency_key','ctrl-no-dest'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F22 rejects unknown destination',denied,'Expected 22023');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id','NO-SUCH-BATCH',
  'quantity',10,'reason','Missing batch adjustment attempt','idempotency_key','ctrl-no-batch'));
 exception when sqlstate 'P0002' then denied:=true;end;
 insert into control_checks values('F23 rejects missing batch',denied,'Expected P0002');
 ord:=public.create_customer_order(jsonb_build_object('customer_id','CUS-201',
   'channel','Institutional Contract','status','Confirmed','requested_delivery_date',today+1,
   'lines',jsonb_build_array(jsonb_build_object('product_id',prod,'quantity',300,'unit_price_kes',150))));
 line_id:=ord->'lines'->0->>'id';
 req:=public.reserve_order_stock(jsonb_build_object('order_line_id',line_id,'warehouse_id',wa,
   'quantity',200,'idempotency_key','ctrl-res-01'));
 insert into control_checks values('F24 actual customer reservation',(req->>'reservedQuantity')::numeric=200,req::text);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',-161,'reason','Would consume reserved customer goods','idempotency_key','ctrl-adj-over'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F25 adjustment cannot consume reserved stock',denied,'Expected 23514');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',batch,
  'quantity',161,'reason','Would consume reserved customer goods','idempotency_key','ctrl-waste-over'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F26 wastage cannot consume reserved stock',denied,'Expected 23514');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',161,'reason','Would transfer committed customer goods','idempotency_key','ctrl-trans-over'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F27 transfer cannot consume reserved stock',denied,'Expected 23514');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','reconcile','batch_id',batch,
  'counted_qty',199,'reason','Count understates reserved physical goods','idempotency_key','ctrl-count-under'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F28 count cannot undercut reserved stock',denied,'Expected 23514');
 h:=public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',120,'reason','Transfer only uncommitted physical stock','idempotency_key','ctrl-tr-02'));
 insert into control_checks values('F29 transfer permitted ATP',(h->>'physicalAfter')::numeric=240,h::text);
 b:=public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',-40,'reason','Correct shrinkage within uncommitted stock','idempotency_key','ctrl-adj-03'));
 insert into control_checks values('F30 adjustment to reserved boundary',(b->>'physicalAfter')::numeric=200,b::text);
 release_result:=public.release_order_stock(jsonb_build_object('reservation_request_id',req->>'reservationRequestId',
  'quantity',60,'idempotency_key','ctrl-release-01'));
 insert into control_checks values('F31 release restores ATP',(release_result->>'releasedQuantity')::numeric=60,release_result::text);
 pick_result:=public.pick_order_stock(jsonb_build_object('reservation_request_id',req->>'reservationRequestId',
  'quantity',70,'idempotency_key','ctrl-pick-01'));
 insert into control_checks values('F32 picking after stock controls',(pick_result->>'pickedQuantity')::numeric=70,pick_result::text);
 select available_qty into n from public.stock_batches where id=batch;
 insert into control_checks values('F33 physical post pick 130',n=130,n::text);
 select reserved_qty into n from public.stock_batches where id=batch;
 insert into control_checks values('F34 outstanding reserved 70',n=70,n::text);
 c:=public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',60,'reason','Transfer remaining uncommitted batch stock','idempotency_key','ctrl-tr-03'));
 insert into control_checks values('F35 all ATP transferable',(c->>'physicalAfter')::numeric=70,c::text);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','wastage','batch_id',batch,
  'quantity',1,'reason','Cannot wastage fully committed quantity','idempotency_key','ctrl-no-atp'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F36 zero ATP protects reservations',denied,'Expected 23514');
 release_result:=public.release_order_stock(jsonb_build_object('reservation_request_id',req->>'reservationRequestId',
   'idempotency_key','ctrl-release-02'));
 insert into control_checks values('F37 release final reservation',(release_result->>'releasedQuantity')::numeric=70,release_result::text);
 d:=public.apply_stock_control(jsonb_build_object('action','reconcile','batch_id',batch,
  'counted_qty',80,'reason','Final cycle-count verified adjustment','idempotency_key','ctrl-count-03'));
 insert into control_checks values('F38 positive count difference',(d->>'quantityDelta')::numeric=10,d::text);
 select sum(available_qty) into n from public.stock_batches where warehouse_id in (wa,wb);
 insert into control_checks values('F39 physical quantity reconciles across hubs',n=360,n::text);
 select count(*) into k from public.stock_batches sb
 left join(select batch_id,sum(reserved_qty-picked_qty-released_qty) committed
  from public.stock_reservations group by batch_id) s on s.batch_id=sb.id
 where sb.warehouse_id in (wa,wb) and (sb.reserved_qty<>coalesce(s.committed,0) or sb.reserved_qty>sb.available_qty);
 insert into control_checks values('F40 no reservation anomalies',k=0,k::text);
 select count(*) into k from public.get_inventory_reconciliation(wa,prod) where requires_attention;
 insert into control_checks values('F41 reconciliation report no anomalies',k=0,k::text);
 select count(*) into k from public.stock_control_operations
 where source_batch_id=batch;
 insert into control_checks values('F42 durable control records exactly 10',k=10,k::text);
 select count(*) into k from public.audit_logs al join public.stock_control_operations co
  on al.entity_id=co.id::text and al.entity_type='Stock Control' where co.source_batch_id=batch;
 insert into control_checks values('F43 audit trail per operation',k=10,k::text);
 select coalesce(sum(quantity_delta),0) into n from public.stock_movements
  where reference_type='Stock Control' and movement_type='Transfer';
 insert into control_checks values('F44 all transfers conserve total stock',n=0,n::text);
 -- Legacy positive bin-to-bin movements in the same warehouse must continue
 -- satisfying the transfer constraint. Roll back this synthetic ledger row.
 denied:=false;
 begin
  insert into public.stock_movements(
   id,batch_id,product_id,movement_type,quantity_delta,unit,
   from_warehouse_id,to_warehouse_id,from_bin_code,to_bin_code,
   reason,actor_id,actor_name,actor_role
  ) values (gen_random_uuid(),batch,prod,'Transfer',1,'kilograms',
   wa,wa,'A01','A02','Legacy within-hub bin relocation',
   actor,'Local Test Operator','Administrator');
  denied:=true;
  raise exception using errcode='P0001',message='Rollback compatibility probe';
 exception when sqlstate 'P0001' then null;end;
 insert into control_checks values('F54 legacy intra-warehouse bin transfer preserved',denied,'Positive same-warehouse bin transfer accepted');
 -- Inject a corrupted balance as a privileged local test fixture. It must
 -- be detected by the report AND blocked by the mutation RPC.
 update public.stock_batches set reserved_qty=1 where id=batch;
 select count(*) into k from public.get_inventory_reconciliation(wa,prod) where requires_attention;
 insert into control_checks values('F48 mismatch visible in reconciliation report',k=1,k::text);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',1,'reason','Reject corrupted reserved-stock balance','idempotency_key','ctrl-corrupt'));
 exception when check_violation then denied:=true;end;
 insert into control_checks values('F49 mismatched commitment blocks mutations',denied,'Expected 23514');
 update public.stock_batches set reserved_qty=0 where id=batch;
 update public.stock_batches set quality_status='Quarantined' where id=batch;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',1,'reason','Quarantined source not transfer eligible','idempotency_key','ctrl-quarantine'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F50 quarantine transfer prohibited',denied,'Expected 22023');
 update public.stock_batches set quality_status='Approved',expiry_date=today-1 where id=batch;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',1,'reason','Expired source not transfer eligible','idempotency_key','ctrl-expire'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F51 expired stock transfer prohibited',denied,'Expected 22023');
 update public.stock_batches set expiry_date=today+50 where id=batch;
 update public.warehouses set status='Inactive' where id=wb;
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',1,'reason','Inactive destination is not eligible','idempotency_key','ctrl-dest-inactive'));
 exception when sqlstate '22023' then denied:=true;end;
 insert into control_checks values('F52 inactive destination prohibited',denied,'Expected 22023');
 update public.warehouses set status='Active' where id=wb;
 select count(*) into k from public.stock_control_operations where source_batch_id=batch;
 insert into control_checks values('F53 invalid operations remain unposted',k=10,k::text);
 perform set_config('request.jwt.claim.sub',viewer::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',viewer,'role','authenticated')::text,true);
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','adjust','batch_id',batch,
  'quantity',1,'reason','Unauthorized viewer stock adjustment','idempotency_key','ctrl-viewer'));
 exception when insufficient_privilege then denied:=true;end;
 insert into control_checks values('F45 Viewer blocked from adjustment',denied,'Expected 42501');
 denied:=false;
 begin perform public.apply_stock_control(jsonb_build_object('action','transfer','batch_id',batch,
  'destination_warehouse_id',wb,'quantity',1,'reason','Unauthorized viewer warehouse transfer','idempotency_key','ctrl-viewer-tr'));
 exception when insufficient_privilege then denied:=true;end;
 insert into control_checks values('F46 Viewer blocked from transfer',denied,'Expected 42501');
 select count(*) into k from public.get_inventory_reconciliation(wa,prod);
 insert into control_checks values('F47 Viewer may inspect reconciliation',k=1,k::text);
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
end $test$;
select name,passed,case when passed then left(detail,110) else detail end from control_checks order by name;
select count(*) total,count(*)filter(where passed)passed,count(*)filter(where passed is not true)failed from control_checks;
do $verify$ begin
 if exists(select 1 from control_checks where passed is not true) then
  raise exception 'Phase 3C.4 stock controls test failure';
 end if;
end $verify$;
rollback;
