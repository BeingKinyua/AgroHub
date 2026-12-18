-- Phase 3C.3.4: transactional picking of already-reserved inventory.
begin;

-- Keep the original reservation quantity immutable. A terminal mixed
-- reservation is distinct from a fully picked or fully released reservation.
alter table public.stock_reservations
 drop constraint stock_reservations_status_check;
alter table public.stock_reservations
 add constraint stock_reservations_status_check
 check(status in ('Reserved','Partially Picked','Picked','Released','Picked and Released'));

create function private.derive_stock_reservation_status(
 p_reserved numeric,p_picked numeric,p_released numeric
) returns text language sql immutable security invoker set search_path=''
as $$
 select case
  when p_picked+p_released=p_reserved then
    case when p_picked>0 and p_released>0 then 'Picked and Released'
         when p_picked>0 then 'Picked' else 'Released' end
  when p_picked>0 then 'Partially Picked'
  else 'Reserved' end
$$;
revoke all on function private.derive_stock_reservation_status(numeric,numeric,numeric)
 from public,anon,authenticated;

create function private.enforce_stock_reservation_status()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
 if tg_op='UPDATE' then
  if new.reserved_qty is distinct from old.reserved_qty
   or new.order_id is distinct from old.order_id
   or new.order_line_id is distinct from old.order_line_id
   or new.batch_id is distinct from old.batch_id
   or new.product_id is distinct from old.product_id
   or new.warehouse_id is distinct from old.warehouse_id
   or new.reservation_request_id is distinct from old.reservation_request_id
   or new.reserved_by is distinct from old.reserved_by then
   raise exception using errcode='23514',message='Reservation identity and original quantity are immutable.';
  end if;
  if new.picked_qty<old.picked_qty or new.released_qty<old.released_qty then
   raise exception using errcode='23514',message='Picked and released quantities cannot decrease.';
  end if;
 end if;
 new.status:=private.derive_stock_reservation_status(new.reserved_qty,new.picked_qty,new.released_qty);
 return new;
end;
$$;
revoke all on function private.enforce_stock_reservation_status() from public,anon,authenticated;
create trigger enforce_stock_reservation_status
 before insert or update on public.stock_reservations
 for each row execute function private.enforce_stock_reservation_status();

-- Existing rows are expected to follow their quantitative state. Do not silently
-- rewrite a potentially incorrect history: abort if reconciliation is required.
do $$
begin
 if exists (
  select 1 from public.stock_reservations r
  where r.status is distinct from
   private.derive_stock_reservation_status(r.reserved_qty,r.picked_qty,r.released_qty)
 ) then
  raise exception 'Reconcile existing reservation statuses before enabling picking.';
 end if;
 if exists (
  select 1 from public.stock_batches b
  left join (
   select batch_id,sum(reserved_qty-picked_qty-released_qty) qty
   from public.stock_reservations group by batch_id
  ) r on r.batch_id=b.id
  where b.reserved_qty<>coalesce(r.qty,0)
 ) then raise exception 'Reconcile batch reservation balances before enabling picking.'; end if;
end $$;

create table public.stock_picking_requests(
 id uuid primary key default gen_random_uuid(),
 reservation_request_id uuid not null references public.stock_reservation_requests(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 warehouse_id text not null references public.warehouses(id) on delete restrict,
 idempotency_key text not null check(length(btrim(idempotency_key)) between 1 and 160),
 picked_qty numeric(14,3) not null check(picked_qty>0),
 request_payload jsonb not null,
 response_payload jsonb not null,
 picked_by uuid not null references auth.users(id) on delete restrict,
 picked_by_name text not null,
 created_at timestamptz not null default now(),
 unique(picked_by,idempotency_key),
 foreign key(reservation_request_id,order_line_id,warehouse_id)
  references public.stock_reservation_requests(id,order_line_id,warehouse_id) on delete restrict
);
create index stock_picking_requests_reservation_idx
 on public.stock_picking_requests(reservation_request_id,created_at);

create table public.stock_picking_lines(
 id uuid primary key default gen_random_uuid(),
 picking_request_id uuid not null references public.stock_picking_requests(id) on delete restrict,
 reservation_id uuid not null references public.stock_reservations(id) on delete restrict,
 batch_id text not null references public.stock_batches(id) on delete restrict,
 movement_id uuid not null unique references public.stock_movements(id) on delete restrict,
 picked_qty numeric(14,3) not null check(picked_qty>0),
 created_at timestamptz not null default now(),
 unique(picking_request_id,reservation_id)
);
create index stock_picking_lines_reservation_idx on public.stock_picking_lines(reservation_id);

alter table public.stock_picking_requests enable row level security;
alter table public.stock_picking_lines enable row level security;
revoke all on public.stock_picking_requests,public.stock_picking_lines from public,anon,authenticated;
grant select on public.stock_picking_requests,public.stock_picking_lines to authenticated;
create policy stock_picking_requests_select on public.stock_picking_requests for select to authenticated
 using ((select private.has_permission('inventory.view')) or
        (select private.has_permission('fulfillment.view')) or
        (select private.has_permission('orders.view')));
create policy stock_picking_lines_select on public.stock_picking_lines for select to authenticated
 using ((select private.has_permission('inventory.view')) or
        (select private.has_permission('fulfillment.view')) or
        (select private.has_permission('orders.view')));

create function private.pick_order_stock(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_name text;
 v_role text;
 v_key text;
 v_target uuid;
 v_requested numeric;
 v_original public.stock_reservation_requests%rowtype;
 v_replay public.stock_picking_requests%rowtype;
 v_order public.orders%rowtype;
 v_product public.products%rowtype;
 v_line public.customer_order_lines%rowtype;
 v_warehouse public.warehouses%rowtype;
 v_entry record;
 v_payload jsonb;
 v_before numeric;
 v_left numeric;
 v_take numeric;
 v_demand numeric;
 v_pick_id uuid:=gen_random_uuid();
 v_pick_line_id uuid;
 v_movement_id uuid;
 v_items jsonb:='[]'::jsonb;
 v_response jsonb;
 v_today date:=timezone('Africa/Nairobi',now())::date;
begin
 if v_actor is null or not private.is_active_user() or not private.has_permission('fulfillment.manage') then
  raise exception using errcode='42501',message='Active operator with fulfillment.manage permission required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'reservation_request_id') is distinct from 'string'
    or jsonb_typeof(p_payload->'idempotency_key') is distinct from 'string'
    or jsonb_typeof(p_payload->'quantity') is distinct from 'number' then
  raise exception using errcode='22023',message='Picking requires reservation_request_id, numeric quantity and idempotency_key.';
 end if;
 v_key:=nullif(btrim(p_payload->>'idempotency_key'),'');
 if v_key is null or length(v_key)>160 then
  raise exception using errcode='22023',message='Picking idempotency key must be 1-160 characters.';
 end if;
 begin
  v_target:=(p_payload->>'reservation_request_id')::uuid;
  v_requested:=(p_payload->>'quantity')::numeric;
 exception when others then
  raise exception using errcode='22023',message='Invalid picking request identifier or quantity.';
 end;
 if v_requested is null or v_requested<=0 or v_requested>99999999999.999
    or v_requested<>round(v_requested,3) then
  raise exception using errcode='22023',message='Pick quantity must be positive with at most three decimals.';
 end if;
 v_payload:=jsonb_build_object('reservation_request_id',v_target,'quantity',v_requested);
 perform pg_advisory_xact_lock(hashtextextended('stock-pick:'||v_actor::text||':'||v_key,0));
 select * into v_replay from public.stock_picking_requests
 where picked_by=v_actor and idempotency_key=v_key;
 if found then
  if v_replay.request_payload is distinct from v_payload then
   raise exception using errcode='23505',message='Picking idempotency key used with a different payload.';
  end if;
  return v_replay.response_payload||jsonb_build_object('replayed',true);
 end if;
 select * into v_original from public.stock_reservation_requests where id=v_target;
 if not found then raise exception using errcode='P0002',message='Reservation request not found.'; end if;
 -- Lock sequence compatible with reservation and release: order, product, order
 -- line, warehouse, then batches in initial allocation order.
 select * into v_line from public.customer_order_lines where id=v_original.order_line_id;
 if not found then raise exception using errcode='P0002',message='Customer order line not found.'; end if;
 select * into v_order from public.orders where id=v_line.order_id for share;
 if not found then raise exception using errcode='P0002',message='Customer order not found.'; end if;
 if v_order.status not in ('Confirmed','Picking','Partially Fulfilled') then
  raise exception using errcode='22023',message='Order is not in an eligible picking state.';
 end if;
 select * into v_product from public.products where id=v_line.product_id for share;
 if not found then raise exception using errcode='P0002',message='Product not found.'; end if;
 if v_product.status<>'Active' or v_product.archived_at is not null then
  raise exception using errcode='22023',message='Archived or inactive products cannot be picked.';
 end if;
 select * into v_line from public.customer_order_lines where id=v_original.order_line_id for update;
 if v_line.order_id<>v_order.id or v_line.product_id<>v_product.id then
  raise exception using errcode='40001',message='Order line changed during picking.';
 end if;
 select * into v_warehouse from public.warehouses where id=v_original.warehouse_id for share;
 if not found or v_warehouse.status<>'Active' then
  raise exception using errcode='22023',message='Warehouse is inactive or unavailable for picking.';
 end if;
 select coalesce(sum(reserved_qty-picked_qty-released_qty),0) into v_before
 from public.stock_reservations where reservation_request_id=v_target;
 if v_requested>v_before then
  raise exception using errcode='22023',message='Pick quantity exceeds outstanding reservation.';
 end if;
 select u.full_name,r.name into v_name,v_role from public.users u join public.roles r on r.id=u.role_id
 where u.id=v_actor;
 v_left:=v_requested;
 for v_entry in
  select r.id reservation_id,r.batch_id,r.reserved_qty,r.picked_qty,r.released_qty,
    b.available_qty,b.reserved_qty batch_reserved_qty,b.quality_status,b.expiry_date,b.received_date,
    b.bin_code,b.warehouse_id
  from public.stock_reservations r join public.stock_batches b on b.id=r.batch_id
  where r.reservation_request_id=v_target and r.reserved_qty>r.picked_qty+r.released_qty
  order by case when v_product.expiry_tracked then b.expiry_date end nulls last,b.received_date,b.id
  for update of b,r
 loop
  -- Never replace an unsafe reserved batch with unreserved stock.
  if v_entry.quality_status<>'Approved'
   or v_entry.expiry_date<v_today
   or (v_product.expiry_tracked and v_entry.expiry_date is null) then
   raise exception using errcode='22023',message='Reserved batch expired, unapproved or missing required expiry; release or quarantine instead.';
  end if;
  v_take:=least(v_left,v_entry.reserved_qty-v_entry.picked_qty-v_entry.released_qty);
  if v_take<=0 then continue; end if;
  update public.stock_batches
   set available_qty=available_qty-v_take,reserved_qty=reserved_qty-v_take
   where id=v_entry.batch_id and available_qty>=v_take and reserved_qty>=v_take;
  if not found then
   raise exception using errcode='23514',message='Insufficient physical or reserved stock during pick.';
  end if;
  update public.stock_reservations
   set picked_qty=picked_qty+v_take,updated_at=now()
   where id=v_entry.reservation_id;
  v_pick_line_id:=gen_random_uuid();
  v_movement_id:=gen_random_uuid();
  insert into public.stock_movements(
   id,batch_id,product_id,movement_type,quantity_delta,unit,
   from_warehouse_id,from_bin_code,reference_type,reference_id,reference_line_id,
   idempotency_key,reason,actor_id,actor_name,actor_role
  ) values(
   v_movement_id,v_entry.batch_id,v_product.id,'Pick',-v_take,v_line.unit,
   v_entry.warehouse_id,v_entry.bin_code,'Stock Picking',v_pick_id::text,v_pick_line_id::text,
   'pick-line:'||v_pick_line_id::text,'Customer order warehouse picking',
   v_actor,coalesce(v_name,'Operator'),coalesce(v_role,'Unknown')
  );
  v_items:=v_items||jsonb_build_array(jsonb_build_object(
   'pickingLineId',v_pick_line_id,'reservationId',v_entry.reservation_id,
   'batchId',v_entry.batch_id,'pickedQuantity',v_take,'movementId',v_movement_id
  ));
  v_left:=v_left-v_take;
  exit when v_left=0;
 end loop;
 if v_left<>0 then
  raise exception using errcode='23514',message='Picking allocation reconciliation failed.';
 end if;
 select d.unallocated_qty into strict v_demand from private.get_order_line_demand(v_line.id) d;
 v_response:=jsonb_build_object(
  'pickingRequestId',v_pick_id,'reservationRequestId',v_target,
  'orderLineId',v_line.id,'warehouseId',v_original.warehouse_id,
  'requestedQuantity',v_requested,'pickedQuantity',v_requested,
  'remainingReservedQuantity',v_before-v_requested,'remainingOrderDemand',v_demand,
  'status',case when v_before=v_requested then 'Picked' else 'Partially Picked' end,
  'allocations',v_items,'replayed',false
 );
 insert into public.stock_picking_requests(
  id,reservation_request_id,order_line_id,warehouse_id,idempotency_key,
  picked_qty,request_payload,response_payload,picked_by,picked_by_name
 ) values(
  v_pick_id,v_target,v_line.id,v_original.warehouse_id,v_key,
  v_requested,v_payload,v_response,v_actor,coalesce(v_name,'Operator')
 );
 insert into public.stock_picking_lines(
  id,picking_request_id,reservation_id,batch_id,movement_id,picked_qty
 )
 select (x->>'pickingLineId')::uuid,v_pick_id,
  (x->>'reservationId')::uuid,x->>'batchId',(x->>'movementId')::uuid,
  (x->>'pickedQuantity')::numeric
 from jsonb_array_elements(v_items) x;
 insert into public.audit_logs(
  id,actor_id,actor_name,actor_role,entity_type,entity_id,action,before_state,after_state
 ) values(
  gen_random_uuid()::text,v_actor::text,coalesce(v_name,'Operator'),
  coalesce(v_role,'Unknown'),'Stock Picking',v_pick_id::text,'Reserved stock physically picked',
  jsonb_build_object('reservationRequestId',v_target,'outstandingQuantity',v_before),
  v_response
 );
 return v_response;
end;
$$;

create function public.pick_order_stock(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.pick_order_stock(p_payload); $$;
revoke all on function private.pick_order_stock(jsonb),public.pick_order_stock(jsonb)
 from public,anon,authenticated;
grant execute on function private.pick_order_stock(jsonb),public.pick_order_stock(jsonb) to authenticated;
comment on function private.pick_order_stock(jsonb) is
 'Atomic physically deducted pick against prior reservations; negative stock movement per batch; idempotent and audited.';
commit;
