-- Phase 3D commands. Every operation: active actor, DB permission, actor-key
-- idempotency, row locks, immutable supply provenance and an audit record.
begin;
create function private.fulfillment_action(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_action text;
 v_key text;
 v_perm text;
 v_request jsonb;
 v_previous public.fulfillment_operation_requests%rowtype;
 v_result jsonb;
 v_order public.orders%rowtype;
 v_pack public.fulfillment_packs%rowtype;
 v_run public.delivery_runs%rowtype;
 v_stop public.delivery_run_stops%rowtype;
 v_pod public.delivery_pods%rowtype;
 v_line public.customer_order_lines%rowtype;
 v_source public.fulfillment_sources%rowtype;
 v_dispatch public.delivery_dispatch_lines%rowtype;
 v_item jsonb;
 v_pack_id uuid;
 v_run_id uuid;
 v_stop_id uuid;
 v_pod_id uuid;
 v_driver_id uuid;
 v_vehicle_id uuid;
 v_handoff_id uuid;
 v_id uuid;
 v_order_id text;
 v_order_line_id text;
 v_qty numeric;
 v_remaining numeric;
 v_used numeric;
 v_take numeric;
 v_received numeric;
 v_accepted numeric;
 v_rejected numeric;
 v_expected numeric;
 v_amount numeric;
 v_atp numeric;
 v_allocated numeric;
 v_count integer:=0;
 v_index integer:=0;
 v_seen text[]:=array[]::text[];
 v_discrepant boolean:=false;
 v_resolution text;
 v_date date;
 v_warehouse_kg numeric;
 v_actor_name text;
 v_actor_role text;
 v_today date:=timezone('Africa/Nairobi',now())::date;
 v_customer_status text;
 v_pending_qty numeric;
begin
 if v_actor is null or not private.is_active_user() then
  raise exception using errcode='42501',message='An active authenticated employee is required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='Fulfillment command must be a JSON object.';
 end if;
 v_action:=p_payload->>'action';
 v_perm:=case v_action
  when 'register_driver' then 'fleet.manage'
  when 'register_vehicle' then 'fleet.manage'
  when 'create_order' then 'orders.create'
  when 'pack' then 'fulfillment.manage'
  when 'schedule' then 'deliveries.assign'
  when 'dispatch' then 'deliveries.dispatch'
  when 'record_pod' then 'deliveries.dispatch'
  when 'verify_pod' then 'fulfillment.manage' end;
 if v_perm is null then raise exception using errcode='22023',message='Unsupported fulfillment action.'; end if;
 if not private.has_permission(v_perm) then
  raise exception using errcode='42501',message='Missing required fulfillment permission: '||v_perm;
 end if;
 v_key:=nullif(btrim(p_payload->>'idempotencyKey'),'');
 if jsonb_typeof(p_payload->'idempotencyKey') is distinct from 'string'
  or v_key is null or length(v_key)>160 then
  raise exception using errcode='22023',message='A unique idempotencyKey (1-160 characters) is required.';
 end if;
 v_request:=p_payload-'idempotencyKey';
 perform pg_advisory_xact_lock(hashtextextended('fulfillment-command:'||v_actor::text||':'||v_key,0));
 select * into v_previous from public.fulfillment_operation_requests
  where actor_id=v_actor and idempotency_key=v_key;
 if found then
  if v_previous.request_payload is distinct from v_request then
   raise exception using errcode='23505',message='Idempotency key already used for a different fulfillment command.';
  end if;
  return v_previous.response_payload||jsonb_build_object('replayed',true);
 end if;
 select u.full_name,r.name into v_actor_name,v_actor_role
 from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 if v_actor_name is null then raise exception using errcode='42501',message='Operator profile not found.'; end if;

 if v_action='register_driver' then
  if length(btrim(coalesce(p_payload->>'fullName',''))) not between 3 and 160
   or length(btrim(coalesce(p_payload->>'licenseNumber',''))) not between 4 and 80 then
   raise exception using errcode='22023',message='Full name and driving licence are required.';
  end if;
  insert into public.fleet_drivers(full_name,license_number,phone)
   values(btrim(p_payload->>'fullName'),upper(btrim(p_payload->>'licenseNumber')),
    nullif(btrim(p_payload->>'phone'),''))
   returning id into v_id;
  v_result:=jsonb_build_object('driverId',v_id,'status','Active');

 elsif v_action='register_vehicle' then
  if length(btrim(coalesce(p_payload->>'registration',''))) not between 4 and 40 then
   raise exception using errcode='22023',message='Vehicle registration is required.';
  end if;
  v_qty:=nullif(p_payload->>'capacityKg','')::numeric;
  if v_qty is not null and (v_qty<=0 or v_qty>99999999999.999
    or v_qty<>round(v_qty,3)) then
   raise exception using errcode='22023',message='Vehicle capacity must be positive with three-decimal precision.';
  end if;
  insert into public.fleet_vehicles(registration,description,capacity_kg)
  values(upper(btrim(p_payload->>'registration')),btrim(coalesce(p_payload->>'description','')),
   v_qty) returning id into v_id;
  v_result:=jsonb_build_object('vehicleId',v_id,'status','Active');

 elsif v_action='create_order' then
  if jsonb_typeof(p_payload->'order') is distinct from 'object' then
   raise exception using errcode='22023',message='Order payload required.';
  end if;
  -- The existing order RPC remains authoritative for order prices and lines.
  v_result:=private.create_customer_order(p_payload->'order');

 elsif v_action='pack' then
  v_order_id:=nullif(btrim(p_payload->>'orderId'),'');
  if v_order_id is null or jsonb_typeof(p_payload->'lines') is distinct from 'array'
   or jsonb_array_length(p_payload->'lines')=0
   or jsonb_array_length(p_payload->'lines')>100 then
   raise exception using errcode='22023',message='Order ID and 1-100 pack-line quantities required.';
  end if;
  select * into v_order from public.orders where id=v_order_id for update;
  if not found then raise exception using errcode='P0002',message='Customer order not found.'; end if;
  if v_order.status not in ('Confirmed','Picking','Packed','Partially Fulfilled') then
   raise exception using errcode='23514',message='Order is not eligible for packing.';
  end if;
  v_pack_id:=gen_random_uuid();
  insert into public.fulfillment_packs(id,order_id,packed_by)
   values(v_pack_id,v_order_id,v_actor);
  for v_item in select value from jsonb_array_elements(p_payload->'lines') loop
   v_order_line_id:=nullif(btrim(v_item->>'orderLineId'),'');
   if v_order_line_id is null or v_order_line_id=any(v_seen)
    or jsonb_typeof(v_item->'quantity') is distinct from 'number' then
    raise exception using errcode='22023',message='Each order line must appear once with a numeric quantity.';
   end if;
   v_seen:=array_append(v_seen,v_order_line_id);
   v_qty:=(v_item->>'quantity')::numeric;
   if v_qty<=0 or v_qty>99999999999.999 or v_qty<>round(v_qty,3) then
    raise exception using errcode='22023',message='Invalid pack-line quantity.';
   end if;
   select * into v_line from public.customer_order_lines
    where id=v_order_line_id and order_id=v_order.id for update;
   if not found then raise exception using errcode='P0002',message='Order line not found.'; end if;
   if v_qty>v_line.ordered_quantity-v_line.fulfilled_quantity then
    raise exception using errcode='23514',message='Packing exceeds outstanding customer order quantity.';
   end if;
   v_remaining:=v_qty;
   for v_source in select * from public.fulfillment_sources
    where order_line_id=v_line.id order by created_at,id for update
   loop
    select coalesce(sum(quantity),0) into v_used
    from public.fulfillment_pack_lines where source_id=v_source.id;
    v_take:=least(greatest(v_source.source_qty-v_used,0),v_remaining);
    if v_take>0 then
     insert into public.fulfillment_pack_lines(pack_id,source_id,order_line_id,quantity)
     values(v_pack_id,v_source.id,v_line.id,v_take);
     v_remaining:=v_remaining-v_take;
    end if;
    exit when v_remaining=0;
   end loop;
   if v_remaining>0 then
    raise exception using errcode='23514',message='Insufficient verified picked or collected source quantities to pack.';
   end if;
  end loop;
  update public.orders set status='Packed',updated_at=now() where id=v_order.id;
  v_result:=jsonb_build_object('packId',v_pack_id,'orderId',v_order.id,
    'status','Packed','lineCount',jsonb_array_length(p_payload->'lines'));

 elsif v_action='schedule' then
  if jsonb_typeof(p_payload->'stops') is distinct from 'array'
   or jsonb_array_length(p_payload->'stops') not between 1 and 30 then
   raise exception using errcode='22023',message='Delivery run requires 1-30 packed stops.';
  end if;
  v_date:=(p_payload->>'deliveryDate')::date;
  if v_date<v_today then raise exception using errcode='22023',message='Delivery date cannot be in the past.'; end if;
  v_driver_id:=(p_payload->>'driverId')::uuid;
  v_vehicle_id:=(p_payload->>'vehicleId')::uuid;
  if not exists(select 1 from public.fleet_drivers
    where id=v_driver_id and status='Active' for share) or
    not exists(select 1 from public.fleet_vehicles
     where id=v_vehicle_id and status='Active' for share) then
   raise exception using errcode='23514',message='An active registered driver and vehicle are required.';
  end if;
  v_run_id:=gen_random_uuid();
  insert into public.delivery_runs(id,driver_id,vehicle_id,delivery_date,created_by)
   values(v_run_id,v_driver_id,v_vehicle_id,v_date,v_actor);
  v_seen:=array[]::text[];
  v_index:=0;
  v_warehouse_kg:=0;
  for v_item in select value from jsonb_array_elements(p_payload->'stops') loop
   v_pack_id:=(v_item->>'packId')::uuid;
   select * into v_pack from public.fulfillment_packs where id=v_pack_id for update;
   if not found then raise exception using errcode='P0002',message='Packed fulfillment not found.'; end if;
   if v_pack.order_id=any(v_seen) then
    raise exception using errcode='22023',message='Only one pack per customer order in a delivery run.';
   end if;
   v_seen:=array_append(v_seen,v_pack.order_id);
   select * into v_order from public.orders where id=v_pack.order_id for update;
   if v_order.status not in ('Packed','Partially Fulfilled') then
    raise exception using errcode='23514',message='Order must be packed before run assignment.';
   end if;
   if exists(select 1 from public.delivery_run_stops where pack_id=v_pack_id) then
    raise exception using errcode='23505',message='Pack already assigned to a delivery run.';
   end if;
   if length(btrim(coalesce(v_item->>'deliveryAddress',v_order.delivery_address,'')))<6 then
    raise exception using errcode='22023',message='Each delivery stop requires an address.';
   end if;
   v_index:=v_index+1;
   insert into public.delivery_run_stops(
    run_id,pack_id,order_id,stop_sequence,delivery_address
   ) values(v_run_id,v_pack_id,v_pack.order_id,v_index,
    btrim(coalesce(nullif(v_item->>'deliveryAddress',''),v_order.delivery_address,'')));
   select v_warehouse_kg+coalesce(sum(pl.quantity),0) into v_warehouse_kg
   from public.fulfillment_pack_lines pl
   join public.customer_order_lines l on l.id=pl.order_line_id
   where pl.pack_id=v_pack_id and l.unit='kilograms';
  end loop;
  if exists(select 1 from public.fleet_vehicles
    where id=v_vehicle_id and capacity_kg is not null and capacity_kg<v_warehouse_kg) then
   raise exception using errcode='23514',message='Run exceeds verified vehicle kilogram capacity.';
  end if;
  v_result:=jsonb_build_object('runId',v_run_id,'status','Scheduled','stops',v_index);

 elsif v_action='dispatch' then
  v_run_id:=(p_payload->>'runId')::uuid;
  select * into v_run from public.delivery_runs where id=v_run_id for update;
  if not found then raise exception using errcode='P0002',message='Delivery run not found.'; end if;
  if v_run.status<>'Scheduled' then
   raise exception using errcode='23514',message='Delivery run must be Scheduled before dispatch.';
  end if;
  if not exists(select 1 from public.fleet_drivers where id=v_run.driver_id and status='Active')
   or not exists(select 1 from public.fleet_vehicles where id=v_run.vehicle_id and status='Active') then
   raise exception using errcode='23514',message='Driver and vehicle must remain active at dispatch.';
  end if;
  v_index:=0;
  for v_stop in select * from public.delivery_run_stops
    where run_id=v_run.id order by order_id,id for update
  loop
   select * into v_order from public.orders where id=v_stop.order_id for update;
   if v_order.status not in ('Packed','Partially Fulfilled') then
    raise exception using errcode='23514',message='Assigned order is no longer ready for dispatch.';
   end if;
   if v_stop.status<>'Scheduled' then
    raise exception using errcode='23514',message='Delivery stop already dispatched.';
   end if;
   insert into public.delivery_dispatch_lines(
    stop_id,pack_line_id,source_id,order_line_id,dispatched_qty
   )
   select v_stop.id,pl.id,pl.source_id,pl.order_line_id,pl.quantity
   from public.fulfillment_pack_lines pl where pl.pack_id=v_stop.pack_id;
   if not found then raise exception using errcode='23514',message='Delivery stop has no packed goods.'; end if;
   update public.delivery_run_stops set status='Dispatched' where id=v_stop.id;
   update public.orders set status='Dispatched',updated_at=now() where id=v_order.id;
   v_index:=v_index+1;
  end loop;
  if v_index=0 then raise exception using errcode='23514',message='Cannot dispatch empty delivery run.'; end if;
  update public.delivery_runs set status='Dispatched',dispatched_by=v_actor,
    dispatched_at=now() where id=v_run.id;
  v_result:=jsonb_build_object('runId',v_run.id,'status','Dispatched','stopCount',v_index);

 elsif v_action='record_pod' then
  v_stop_id:=(p_payload->>'stopId')::uuid;
  select * into v_stop from public.delivery_run_stops where id=v_stop_id for update;
  if not found then raise exception using errcode='P0002',message='Delivery stop not found.'; end if;
  select * into v_run from public.delivery_runs where id=v_stop.run_id for update;
  if v_stop.status<>'Dispatched' or v_run.status<>'Dispatched' then
   raise exception using errcode='23514',message='Only dispatched stops accept POD.';
  end if;
  if exists(select 1 from public.delivery_pods where stop_id=v_stop.id) then
   raise exception using errcode='23505',message='POD already recorded for this stop.';
  end if;
  if length(btrim(coalesce(p_payload->>'recipientName',''))) not between 2 and 160
   or jsonb_typeof(p_payload->'lines') is distinct from 'array'
   or jsonb_array_length(p_payload->'lines')=0 then
   raise exception using errcode='22023',message='Recipient and received quantity lines required.';
  end if;
  select count(*) into v_count from public.delivery_dispatch_lines where stop_id=v_stop.id;
  if v_count<>jsonb_array_length(p_payload->'lines') then
   raise exception using errcode='23514',message='POD must account for every dispatched source line exactly once.';
  end if;
  if p_payload ? 'evidenceUrls' and
    (jsonb_typeof(p_payload->'evidenceUrls')<>'array'
      or jsonb_array_length(p_payload->'evidenceUrls')>10) then
   raise exception using errcode='22023',message='Invalid POD evidence manifest.';
  end if;
  v_pod_id:=gen_random_uuid();
  insert into public.delivery_pods(
   id,stop_id,order_id,recipient_name,recipient_role,notes,evidence_urls,recorded_by
  ) values(v_pod_id,v_stop.id,v_stop.order_id,btrim(p_payload->>'recipientName'),
   left(btrim(coalesce(p_payload->>'recipientRole','')),160),
   left(btrim(coalesce(p_payload->>'notes','')),2000),
   coalesce(p_payload->'evidenceUrls','[]'::jsonb),v_actor);
  v_discrepant:=false;
  for v_item in select value from jsonb_array_elements(p_payload->'lines') loop
   if jsonb_typeof(v_item->'receivedQty') is distinct from 'number'
    or jsonb_typeof(v_item->'acceptedQty') is distinct from 'number'
    or jsonb_typeof(v_item->'rejectedQty') is distinct from 'number' then
    raise exception using errcode='22023',message='POD received, accepted and rejected amounts must be numeric.';
   end if;
   v_received:=(v_item->>'receivedQty')::numeric;
   v_accepted:=(v_item->>'acceptedQty')::numeric;
   v_rejected:=(v_item->>'rejectedQty')::numeric;
   if v_received<0 or v_accepted<0 or v_rejected<0
    or greatest(v_received,v_accepted,v_rejected)>99999999999.999
    or v_received<>round(v_received,3) or v_accepted<>round(v_accepted,3)
    or v_rejected<>round(v_rejected,3) then
    raise exception using errcode='22023',message='Invalid POD quantity or decimal precision.';
   end if;
   select * into v_dispatch from public.delivery_dispatch_lines
    where id=(v_item->>'dispatchLineId')::uuid and stop_id=v_stop.id;
   if not found then raise exception using errcode='P0002',message='POD line is not part of this stop.'; end if;
   v_expected:=v_dispatch.dispatched_qty;
   if v_accepted>least(v_received,v_expected) or v_accepted+v_rejected>v_received then
    raise exception using errcode='23514',message='POD accepted and rejected quantities exceed observed/dispatched quantities.';
   end if;
   insert into public.delivery_pod_lines(
    pod_id,dispatch_line_id,order_line_id,source_id,
    expected_qty,received_qty,accepted_qty,rejected_qty,shortage_qty,excess_qty
   ) values(v_pod_id,v_dispatch.id,v_dispatch.order_line_id,v_dispatch.source_id,
    v_expected,v_received,v_accepted,v_rejected,greatest(v_expected-v_received,0),
    greatest(v_received-v_expected,0));
   if v_expected<>v_received or v_rejected>0 or v_accepted<v_expected then
    v_discrepant:=true;
   end if;
  end loop;
  update public.delivery_pods set has_discrepancies=v_discrepant where id=v_pod_id;
  v_result:=jsonb_build_object('podId',v_pod_id,'stopId',v_stop.id,
   'status','Submitted','hasDiscrepancies',v_discrepant);

 elsif v_action='verify_pod' then
  v_pod_id:=(p_payload->>'podId')::uuid;
  v_resolution:=coalesce(p_payload->>'resolution','Accept Final Quantities');
  if v_resolution not in ('Accept Final Quantities','Schedule Re-delivery') then
   raise exception using errcode='22023',message='Invalid discrepancy resolution.';
  end if;
  select * into v_pod from public.delivery_pods where id=v_pod_id;
  if not found then raise exception using errcode='P0002',message='POD not found.'; end if;
  select * into v_stop from public.delivery_run_stops where id=v_pod.stop_id;
  select * into v_run from public.delivery_runs where id=v_stop.run_id for update;
  select * into v_order from public.orders where id=v_pod.order_id for update;
  select * into v_pod from public.delivery_pods where id=v_pod_id for update;
  if v_pod.status<>'Submitted' then
   raise exception using errcode='23505',message='POD already verified; acceptance may not be posted twice.';
  end if;
  if v_pod.has_discrepancies and
   length(btrim(coalesce(p_payload->>'resolutionNotes','')))<8 then
   raise exception using errcode='22023',message='Discrepancy resolution requires explanatory notes.';
  end if;
  if not v_pod.has_discrepancies and v_resolution='Schedule Re-delivery' then
   raise exception using errcode='22023',message='There is no discrepancy requiring replacement delivery.';
  end if;
  v_amount:=0;
  for v_line in select l.* from public.customer_order_lines l
    where l.order_id=v_order.id order by l.id for update
  loop
   select coalesce(sum(pl.accepted_qty),0) into v_qty from public.delivery_pod_lines pl
    where pl.pod_id=v_pod.id and pl.order_line_id=v_line.id;
   if v_qty>0 then
    if v_line.fulfilled_quantity+v_qty>v_line.ordered_quantity then
     raise exception using errcode='23514',message='Verified POD acceptance would overfulfill order line.';
    end if;
    update public.customer_order_lines set fulfilled_quantity=fulfilled_quantity+v_qty,
      updated_at=now() where id=v_line.id;
    v_amount:=v_amount+(v_qty*v_line.unit_price_kes);
   end if;
  end loop;
  update public.delivery_pods set status='Verified',resolution_action=v_resolution,
   resolution_notes=nullif(btrim(p_payload->>'resolutionNotes'),''),
   verified_by=v_actor,verified_at=now() where id=v_pod.id;
  update public.delivery_run_stops set status='Completed' where id=v_stop.id;
  if not exists(select 1 from public.delivery_run_stops
     where run_id=v_run.id and status<>'Completed') then
   update public.delivery_runs set status='Completed' where id=v_run.id;
  end if;
  if (select bool_and(fulfilled_quantity=ordered_quantity)
      from public.customer_order_lines where order_id=v_order.id) then
   v_customer_status:='Delivered';
  else
   v_customer_status:='Partially Fulfilled';
  end if;
  update public.orders set status=v_customer_status,updated_at=now() where id=v_order.id;
  if v_amount>0 then
   v_handoff_id:=gen_random_uuid();
   insert into public.delivery_billing_handoffs(id,pod_id,order_id,billable_total_kes)
   values(v_handoff_id,v_pod.id,v_order.id,round(v_amount,2));
   insert into public.delivery_billing_handoff_lines(
    handoff_id,pod_line_id,order_line_id,billable_qty,unit_price_kes,line_total_kes
   )
   select v_handoff_id,pl.id,pl.order_line_id,pl.accepted_qty,l.unit_price_kes,
    round(pl.accepted_qty*l.unit_price_kes,2)
   from public.delivery_pod_lines pl join public.customer_order_lines l on l.id=pl.order_line_id
   where pl.pod_id=v_pod.id and pl.accepted_qty>0;
  end if;
  v_count:=0;
  if v_resolution='Schedule Re-delivery' then
   for v_line in select l.* from public.customer_order_lines l
     where l.id in (select distinct pl.order_line_id from public.delivery_pod_lines pl
                    where pl.pod_id=v_pod.id)
     order by l.id
   loop
    select unallocated_qty into v_pending_qty
     from private.get_order_line_demand(v_line.id);
    if v_pending_qty>0 then
     insert into public.delivery_replacement_cases(pod_id,order_id,order_line_id,required_qty,
      requested_date) values(v_pod.id,v_order.id,v_line.id,v_pending_qty,
      nullif(p_payload->>'replacementDate','')::date);
     v_count:=v_count+1;
    end if;
   end loop;
  end if;
  v_result:=jsonb_build_object('podId',v_pod.id,'orderId',v_order.id,
   'orderStatus',v_customer_status,'status','Verified',
   'resolution',v_resolution,'billableTotalKes',round(v_amount,2),
   'billingHandoffId',v_handoff_id,'replacementCaseCount',v_count);

 else
  raise exception 'Unimplemented fulfillment action.';
 end if;

 insert into public.fulfillment_operation_requests(
  actor_id,idempotency_key,action,request_payload,response_payload
 ) values(v_actor,v_key,v_action,v_request,v_result);
 insert into public.audit_logs(
  id,actor_id,actor_name,actor_role,entity_type,entity_id,action,
  before_state,after_state
 ) values(
  gen_random_uuid()::text,v_actor::text,v_actor_name,v_actor_role,
  'Fulfillment Operation',coalesce(v_result->>'packId',v_result->>'runId',
  v_result->>'podId',v_result->>'vehicleId',v_result->>'driverId',
  v_result->>'orderId',v_key),v_action,
  jsonb_build_object('idempotencyKey',v_key),v_result
 );
 return v_result||jsonb_build_object('replayed',false);
end;
$$;

create function public.fulfillment_action(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$select private.fulfillment_action(p_payload);$$;
revoke all on function private.fulfillment_action(jsonb),
 public.fulfillment_action(jsonb) from public,anon,authenticated;
grant execute on function private.fulfillment_action(jsonb),
 public.fulfillment_action(jsonb) to authenticated;
commit;
