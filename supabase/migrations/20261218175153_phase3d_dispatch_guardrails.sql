-- Phase 3D operational guardrails:
-- One active run per driver and vehicle per service day, with partial
-- uniqueness enforcing the rule even under concurrent schedule requests.
begin;
create unique index delivery_runs_active_driver_date_unique
 on public.delivery_runs(driver_id,delivery_date)
 where status in ('Scheduled','Dispatched');
create unique index delivery_runs_active_vehicle_date_unique
 on public.delivery_runs(vehicle_id,delivery_date)
 where status in ('Scheduled','Dispatched');

-- Redefinition of the private read function follows. It retains all source
-- joins and pagination while redacting sensitive data by live role grants.
create or replace function private.get_fulfillment_snapshot(
 p_order_id text default null,
 p_run_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
 v_order_id text;
 v_run_id uuid;
 v_orders jsonb;
 v_lines jsonb;
 v_sources jsonb;
 v_packs jsonb;
 v_pack_lines jsonb;
 v_runs jsonb;
 v_stops jsonb;
 v_dispatch jsonb;
 v_pods jsonb;
 v_pod_lines jsonb;
 v_billing jsonb;
 v_replacements jsonb;
 v_fleet_drivers jsonb;
 v_fleet_vehicles jsonb;
 v_customers jsonb;
 v_products jsonb;
begin
 if auth.uid() is null or not private.is_active_user() or not (
  private.has_permission('orders.view')
  or private.has_permission('fulfillment.view')
  or private.has_permission('deliveries.view')) then
  raise exception using errcode='42501',message='Order, fulfillment or delivery visibility required.';
 end if;
 if p_order_id is not null and length(p_order_id)>160 then
  raise exception using errcode='22023',message='Invalid order identifier.';
 end if;
 select coalesce(p_order_id,(select id from public.orders order by created_at desc,id desc limit 1))
 into v_order_id;
 select coalesce(p_run_id,(select id from public.delivery_runs
  order by created_at desc,id desc limit 1)) into v_run_id;

 select coalesce(jsonb_agg(jsonb_build_object(
   'id',t.id,'number',t.order_number,'status',t.status,
   'customerId',t.customer_id,'customerName',t.customer_name,
   'date',t.order_date,'requestedDate',t.requested_delivery_date,
   'deliveryAddress',t.delivery_address,'totalKes',t.total_kes,
   'paymentStatus',t.payment_status
 ) order by t.created_at desc,t.id desc),'[]'::jsonb) into v_orders
 from (select o.*,c.name customer_name from public.orders o
  join public.customers c on c.id=o.customer_id
  order by o.created_at desc,o.id desc limit 100) t;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',l.id,'orderId',l.order_id,'productId',l.product_id,
  'productName',l.product_name,'sku',l.sku,'unit',l.unit,
  'orderedQty',l.ordered_quantity,'fulfilledQty',l.fulfilled_quantity,
  'unitPriceKes',l.unit_price_kes,'warehouseCommittedQty',d.warehouse_committed_qty,
  'directCommittedQty',d.direct_committed_qty,'unallocatedQty',d.unallocated_qty
 ) order by l.line_number,l.id),'[]'::jsonb) into v_lines
 from public.customer_order_lines l
 cross join lateral private.get_order_line_demand(l.id) d
 where l.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',s.id,'orderLineId',s.order_line_id,'productId',s.product_id,
  'sourceType',s.source_type,'sourceRecordId',s.source_record_id,
  'batchId',s.batch_id,'purchaseOrderLineId',s.purchase_order_line_id,
  'sourceQty',s.source_qty,'packedQty',coalesce(k.packed_qty,0),
  'remainingToPack',greatest(s.source_qty-coalesce(k.packed_qty,0),0),
  'dispatchedQty',coalesce(k.dispatched_qty,0),
  'settledQty',coalesce(k.settled_qty,0)
 ) order by s.created_at,s.id),'[]'::jsonb) into v_sources
 from public.fulfillment_sources s
 left join lateral (
  select coalesce(sum(pl.quantity),0) packed_qty,
   coalesce(sum(case when dl.id is not null then pl.quantity else 0 end),0) dispatched_qty,
   coalesce(sum(case when pod.status='Verified' then pl.quantity else 0 end),0) settled_qty
  from public.fulfillment_pack_lines pl
  left join public.delivery_dispatch_lines dl on dl.pack_line_id=pl.id
  left join public.delivery_pod_lines pol on pol.dispatch_line_id=dl.id
  left join public.delivery_pods pod on pod.id=pol.pod_id
  where pl.source_id=s.id
 ) k on true
 where s.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',p.id,'orderId',p.order_id,'status',p.status,
  'packedAt',p.packed_at,'packedBy',p.packed_by,
  'quantity',coalesce((select sum(quantity) from public.fulfillment_pack_lines
    where pack_id=p.id),0),
  'scheduled',exists(select 1 from public.delivery_run_stops where pack_id=p.id)
 ) order by p.packed_at desc,p.id desc),'[]'::jsonb) into v_packs
 from public.fulfillment_packs p where p.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',pl.id,'packId',pl.pack_id,'sourceId',pl.source_id,
  'orderLineId',pl.order_line_id,'quantity',pl.quantity
 ) order by pl.pack_id,pl.id),'[]'::jsonb) into v_pack_lines
 from public.fulfillment_pack_lines pl
 join public.fulfillment_packs p on p.id=pl.pack_id
 where p.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',t.id,'status',t.status,'deliveryDate',t.delivery_date,
  'driverId',t.driver_id,'driverName',t.driver_name,
  'vehicleId',t.vehicle_id,'vehicleRegistration',t.registration,
  'dispatchedAt',t.dispatched_at,
  'stopCount',t.stop_count
 ) order by t.created_at desc,t.id desc),'[]'::jsonb) into v_runs
 from (select r.*,d.full_name driver_name,v.registration,
    (select count(*) from public.delivery_run_stops s where s.run_id=r.id) stop_count
   from public.delivery_runs r
   join public.fleet_drivers d on d.id=r.driver_id
   join public.fleet_vehicles v on v.id=r.vehicle_id
   order by r.created_at desc,r.id desc limit 100) t;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',s.id,'runId',s.run_id,'packId',s.pack_id,'orderId',s.order_id,
  'orderNumber',o.order_number,'status',s.status,
  'sequence',s.stop_sequence,'address',s.delivery_address
 ) order by s.stop_sequence,s.id),'[]'::jsonb) into v_stops
 from public.delivery_run_stops s join public.orders o on o.id=s.order_id
 where s.run_id=v_run_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',dl.id,'stopId',dl.stop_id,'orderLineId',dl.order_line_id,
  'sourceId',dl.source_id,'quantity',dl.dispatched_qty,
  'productName',l.product_name,'unit',l.unit
 ) order by dl.id),'[]'::jsonb) into v_dispatch
 from public.delivery_dispatch_lines dl
 join public.delivery_run_stops s on s.id=dl.stop_id
 join public.customer_order_lines l on l.id=dl.order_line_id
 where s.run_id=v_run_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',p.id,'stopId',p.stop_id,'orderId',p.order_id,
  'recipientName',p.recipient_name,'recipientRole',p.recipient_role,
  'notes',p.notes,'evidenceUrls',p.evidence_urls,'status',p.status,
  'hasDiscrepancies',p.has_discrepancies,'resolutionAction',p.resolution_action,
  'resolutionNotes',p.resolution_notes,'recordedAt',p.recorded_at,'verifiedAt',p.verified_at
 ) order by p.recorded_at desc,p.id desc),'[]'::jsonb) into v_pods
 from public.delivery_pods p
 where p.order_id=v_order_id or p.stop_id in (
  select id from public.delivery_run_stops where run_id=v_run_id);

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',pl.id,'podId',pl.pod_id,'dispatchLineId',pl.dispatch_line_id,
  'orderLineId',pl.order_line_id,'sourceId',pl.source_id,
  'expectedQty',pl.expected_qty,'receivedQty',pl.received_qty,
  'acceptedQty',pl.accepted_qty,'rejectedQty',pl.rejected_qty,
  'shortageQty',pl.shortage_qty,'excessQty',pl.excess_qty
 ) order by pl.pod_id,pl.id),'[]'::jsonb) into v_pod_lines
 from public.delivery_pod_lines pl
 join public.delivery_pods p on p.id=pl.pod_id
 where p.order_id=v_order_id or p.stop_id in (
  select id from public.delivery_run_stops where run_id=v_run_id);

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',h.id,'podId',h.pod_id,'orderId',h.order_id,
  'status',h.status,'billableTotalKes',h.billable_total_kes,
  'createdAt',h.created_at,
  'lines',coalesce((select jsonb_agg(jsonb_build_object(
    'orderLineId',hl.order_line_id,'billableQty',hl.billable_qty,
    'unitPriceKes',hl.unit_price_kes,'lineTotalKes',hl.line_total_kes
   ) order by hl.id) from public.delivery_billing_handoff_lines hl
   where hl.handoff_id=h.id),'[]'::jsonb)
 ) order by h.created_at desc),'[]'::jsonb) into v_billing
 from public.delivery_billing_handoffs h where h.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',c.id,'podId',c.pod_id,'orderId',c.order_id,
  'orderLineId',c.order_line_id,'requiredQty',c.required_qty,
  'requestedDate',c.requested_date,'status',c.status
 ) order by c.created_at desc),'[]'::jsonb) into v_replacements
 from public.delivery_replacement_cases c where c.order_id=v_order_id;

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',d.id,'name',d.full_name,'license',d.license_number,
  'phone',d.phone,'status',d.status
 ) order by d.full_name),'[]'::jsonb) into v_fleet_drivers
 from public.fleet_drivers d where d.status='Active';
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',v.id,'registration',v.registration,'description',v.description,
  'capacityKg',v.capacity_kg,'status',v.status
 ) order by v.registration),'[]'::jsonb) into v_fleet_vehicles
 from public.fleet_vehicles v where v.status='Active';

 select coalesce(jsonb_agg(jsonb_build_object(
  'id',c.id,'name',c.name,'status',c.status
 ) order by c.name),'[]'::jsonb) into v_customers
 from public.customers c where c.status='Active' limit 100;
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',p.id,'name',p.name,'sku',p.sku,'unit',p.unit,
  'priceKes',p.institutional_price_kes
 ) order by p.name),'[]'::jsonb) into v_products
 from (select id,name,sku,unit,institutional_price_kes from public.products
  where status='Active' and archived_at is null order by name limit 150) p;

 return jsonb_build_object(
  'orders',v_orders,'selectedOrderId',v_order_id,
  'lines',v_lines,'sources',case when private.has_permission('fulfillment.view') or private.has_permission('deliveries.view') then v_sources else '[]'::jsonb end,'packs',case when private.has_permission('fulfillment.view') or private.has_permission('deliveries.view') then v_packs else '[]'::jsonb end,'packLines',case when private.has_permission('fulfillment.view') or private.has_permission('deliveries.view') then v_pack_lines else '[]'::jsonb end,
  'runs',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_runs else '[]'::jsonb end,'selectedRunId',v_run_id,'stops',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_stops else '[]'::jsonb end,
  'dispatchLines',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_dispatch else '[]'::jsonb end,'pods',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_pods else '[]'::jsonb end,'podLines',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_pod_lines else '[]'::jsonb end,
  'billingHandoffs',case when private.has_permission('finance.view') or private.has_permission('fulfillment.view') then v_billing else '[]'::jsonb end,'replacementCases',case when private.has_permission('deliveries.view') or private.has_permission('fulfillment.view') then v_replacements else '[]'::jsonb end,
  'drivers',case when private.has_permission('fleet.view') or private.has_permission('fleet.manage') or private.has_permission('deliveries.assign') then v_fleet_drivers else '[]'::jsonb end,'vehicles',case when private.has_permission('fleet.view') or private.has_permission('fleet.manage') or private.has_permission('deliveries.assign') then v_fleet_vehicles else '[]'::jsonb end,
  'customers',v_customers,'products',v_products,
  'capabilities',jsonb_build_object(
   'canCreateOrder',private.has_permission('orders.create'),
   'canPack',private.has_permission('fulfillment.manage'),
   'canAssign',private.has_permission('deliveries.assign'),
   'canDispatch',private.has_permission('deliveries.dispatch'),
   'canManageFleet',private.has_permission('fleet.manage'),
   'canIssueInvoice',private.has_permission('finance.issue_invoice')
  )
 );
end;$$;


commit;
