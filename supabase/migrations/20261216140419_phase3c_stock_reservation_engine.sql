-- Phase 3C.3.2: atomic stock reservation engine.
begin;
lock table public.stock_batches, public.stock_reservations in share row exclusive mode;
do $$
begin
 if exists (
 select 1 from public.stock_batches b
 left join (select batch_id,sum(reserved_qty-picked_qty-released_qty) qty from public.stock_reservations group by batch_id) r on r.batch_id=b.id
 where b.reserved_qty<>coalesce(r.qty,0)
 ) then raise exception 'Reconcile existing reservation balances before migration'; end if;
end $$;
revoke insert,update,delete,truncate on public.stock_batches from public,anon,authenticated;
revoke insert (available_qty,batch_number,bin_code,expiry_date,fefo_rank,id,product_id,quality_status,received_date,reserved_qty,source_goods_receipt_line_id,supplier_id,unit_cost_kes,warehouse_id),
 update (available_qty,batch_number,bin_code,expiry_date,fefo_rank,id,product_id,quality_status,received_date,reserved_qty,source_goods_receipt_line_id,supplier_id,unit_cost_kes,warehouse_id)
 on public.stock_batches from public,anon,authenticated;
drop policy if exists rbac_stock_batches_insert on public.stock_batches;
drop policy if exists rbac_stock_batches_update on public.stock_batches;

create table public.stock_reservation_requests (
 id uuid primary key default gen_random_uuid(),
 idempotency_key text not null check(length(btrim(idempotency_key)) between 1 and 160),
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 warehouse_id text not null references public.warehouses(id) on delete restrict,
 requested_qty numeric(14,3) not null check(requested_qty>0),
 allocated_qty numeric(14,3) not null check(allocated_qty>0 and allocated_qty<=requested_qty),
 allow_partial boolean not null,
 request_payload jsonb not null,
 response_payload jsonb not null,
 created_by uuid not null references auth.users(id) on delete restrict,
 created_at timestamptz not null default now(),
 unique(created_by,idempotency_key),
 unique(id,order_line_id,warehouse_id),
 check(allow_partial or allocated_qty=requested_qty)
);
alter table public.stock_reservations add column reservation_request_id uuid;
alter table public.stock_reservations add constraint stock_reservations_request_fk
 foreign key(reservation_request_id,order_line_id,warehouse_id)
 references public.stock_reservation_requests(id,order_line_id,warehouse_id)
 on delete restrict deferrable initially deferred;
create unique index stock_reservations_request_batch_uidx on public.stock_reservations(reservation_request_id,batch_id) where reservation_request_id is not null;
create index stock_reservation_requests_order_line_idx on public.stock_reservation_requests(order_line_id);
alter table public.stock_reservation_requests enable row level security;
revoke all on public.stock_reservation_requests from public,anon,authenticated;
grant select on public.stock_reservation_requests to authenticated;
create policy stock_reservation_requests_select on public.stock_reservation_requests for select to authenticated
 using ((select private.has_permission('inventory.view')) or (select private.has_permission('fulfillment.view')) or (select private.has_permission('orders.view')));

create function private.reserve_order_stock(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid := auth.uid();
 v_actor_name text;
 v_actor_role text;
 v_line_id text;
 v_order_id text;
 v_product_id text;
 v_warehouse_id text;
 v_key text;
 v_qty numeric;
 v_partial boolean;
 v_payload jsonb;
 v_existing public.stock_reservation_requests%rowtype;
 v_order public.orders%rowtype;
 v_line public.customer_order_lines%rowtype;
 v_product public.products%rowtype;
 v_batch public.stock_batches%rowtype;
 v_demand numeric;
 v_left numeric;
 v_take numeric;
 v_request_id uuid := gen_random_uuid();
 v_reservation_id uuid;
 v_allocations jsonb := '[]'::jsonb;
 v_response jsonb;
 v_today date := timezone('Africa/Nairobi',now())::date;
begin
 if v_actor is null or not private.is_active_user() or not private.has_permission('fulfillment.manage') then
  raise exception using errcode='42501',message='Active operator with fulfillment.manage permission required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='Reservation payload must be an object.';
 end if;
 if jsonb_typeof(p_payload->'quantity') is distinct from 'number'
 or jsonb_typeof(p_payload->'order_line_id') is distinct from 'string'
 or jsonb_typeof(p_payload->'warehouse_id') is distinct from 'string'
 or jsonb_typeof(p_payload->'idempotency_key') is distinct from 'string'
 or (p_payload ? 'allow_partial' and jsonb_typeof(p_payload->'allow_partial') is distinct from 'boolean') then
  raise exception using errcode='22023',message='Invalid reservation payload types.';
 end if;
 v_line_id:=nullif(btrim(p_payload->>'order_line_id'),'');
 v_warehouse_id:=nullif(btrim(p_payload->>'warehouse_id'),'');
 v_key:=nullif(btrim(p_payload->>'idempotency_key'),'');
 v_qty:=(p_payload->>'quantity')::numeric;
 v_partial:=coalesce((p_payload->>'allow_partial')::boolean,false);
 if v_line_id is null or v_warehouse_id is null or v_key is null or length(v_key)>160
 or v_qty is null or v_qty<=0 or v_qty>99999999999.999 or v_qty<>round(v_qty,3) then
  raise exception using errcode='22023',message='Invalid reservation identifiers or quantity.';
 end if;
 v_payload:=jsonb_build_object('order_line_id',v_line_id,'warehouse_id',v_warehouse_id,'quantity',v_qty,'allow_partial',v_partial);
 perform pg_advisory_xact_lock(hashtextextended('stock-reservation:'||v_actor::text||':'||v_key,0));
 select * into v_existing from public.stock_reservation_requests where created_by=v_actor and idempotency_key=v_key;
 if found then
  if v_existing.request_payload is distinct from v_payload then
   raise exception using errcode='23505',message='Idempotency key already used with a different reservation payload.';
  end if;
  return v_existing.response_payload||jsonb_build_object('replayed',true);
 end if;
 -- Match procurement's order -> product -> order line lock order.
 select order_id,product_id into v_order_id,v_product_id from public.customer_order_lines where id=v_line_id;
 if not found then raise exception using errcode='P0002',message='Customer order line not found.'; end if;
 select * into v_order from public.orders where id=v_order_id for share;
 if not found or v_order.status not in ('Confirmed','Picking','Partially Fulfilled') then
  raise exception using errcode='22023',message='Order is not eligible for reservation.';
 end if;
 select * into v_product from public.products where id=v_product_id for share;
 if not found or v_product.status<>'Active' or v_product.archived_at is not null then
  raise exception using errcode='22023',message='Product is not eligible for reservation.';
 end if;
 select * into v_line from public.customer_order_lines where id=v_line_id for update;
 if not found or v_line.order_id<>v_order_id or v_line.product_id<>v_product_id or v_line.unit<>v_product.unit then
  raise exception using errcode='22023',message='Order line changed or unit does not match catalogue.';
 end if;
 perform 1 from public.warehouses where id=v_warehouse_id and status='Active' for share;
 if not found then raise exception using errcode='22023',message='An active warehouse is required.'; end if;
 select d.unallocated_qty into strict v_demand from private.get_order_line_demand(v_line_id) d;
 if v_qty>v_demand then raise exception using errcode='22023',message='Requested quantity exceeds unallocated order demand.'; end if;
 select u.full_name,r.name into v_actor_name,v_actor_role from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 v_left:=v_qty;
 -- Row locks serialize competing allocations; READ COMMITTED rechecks updated rows.
 for v_batch in
  select b.* from public.stock_batches b
  where b.product_id=v_product_id and b.warehouse_id=v_warehouse_id
   and b.quality_status='Approved' and b.available_qty>b.reserved_qty
   and (b.expiry_date is null or b.expiry_date>=v_today)
   and (not v_product.expiry_tracked or b.expiry_date is not null)
  order by case when v_product.expiry_tracked then b.expiry_date end nulls last,b.received_date,b.id
  for update of b
 loop
  v_take:=least(v_left,v_batch.available_qty-v_batch.reserved_qty);
  if v_take<=0 then continue; end if;
  update public.stock_batches set reserved_qty=reserved_qty+v_take where id=v_batch.id;
  insert into public.stock_reservations(order_id,order_line_id,batch_id,product_id,warehouse_id,reserved_qty,reserved_by,reserved_by_name,reservation_request_id)
  values(v_order_id,v_line_id,v_batch.id,v_product_id,v_warehouse_id,v_take,v_actor,coalesce(v_actor_name,'Operator'),v_request_id)
  returning id into v_reservation_id;
  v_allocations:=v_allocations||jsonb_build_array(jsonb_build_object('reservationId',v_reservation_id,'batchId',v_batch.id,'quantity',v_take));
  v_left:=v_left-v_take;
  exit when v_left=0;
 end loop;
 if v_left=v_qty or (v_left>0 and not v_partial) then
  raise exception using errcode='22023',message='Insufficient eligible stock for reservation.';
 end if;
 v_response:=jsonb_build_object('reservationRequestId',v_request_id,'orderLineId',v_line_id,'warehouseId',v_warehouse_id,
 'requestedQuantity',v_qty,'reservedQuantity',v_qty-v_left,'shortfallQuantity',v_left,'remainingOrderDemand',v_demand-v_qty+v_left,
 'allocationStrategy',case when v_product.expiry_tracked then 'FEFO' else 'FIFO' end,
 'status',case when v_left=0 then 'Reserved' else 'Partially Reserved' end,'allocations',v_allocations,'replayed',false);
 insert into public.stock_reservation_requests(id,idempotency_key,order_line_id,warehouse_id,requested_qty,allocated_qty,allow_partial,request_payload,response_payload,created_by)
 values(v_request_id,v_key,v_line_id,v_warehouse_id,v_qty,v_qty-v_left,v_partial,v_payload,v_response,v_actor);
 insert into public.audit_logs(id,actor_id,actor_name,actor_role,entity_type,entity_id,action,before_state,after_state)
 values(gen_random_uuid()::text,v_actor::text,coalesce(v_actor_name,'Operator'),coalesce(v_actor_role,'Unknown'),'Stock Reservation',v_request_id::text,'Stock reserved',
 jsonb_build_object('remainingOrderDemand',v_demand),v_response);
 return v_response;
end;
$$;
create function public.reserve_order_stock(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.reserve_order_stock(p_payload); $$;
revoke all on function private.reserve_order_stock(jsonb),public.reserve_order_stock(jsonb) from public,anon,authenticated;
grant execute on function private.reserve_order_stock(jsonb),public.reserve_order_stock(jsonb) to authenticated;
comment on function private.reserve_order_stock(jsonb) is 'Atomic FEFO/FIFO allocation; actor-scoped idempotency; no physical stock deduction.';
commit;
