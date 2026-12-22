-- Phase 3C.3.3: idempotent and auditable reservation release.
-- A release restores ATP only. It never increases physical stock and never posts
-- a physical stock movement. Reservations remain immutable in their original size.
begin;

-- A release is defined against one original reservation request. The actor-scoped
-- key guarantees replay of the exact response, even after subsequent releases.
create table public.stock_reservation_releases (
 id uuid primary key default gen_random_uuid(),
 reservation_request_id uuid not null references public.stock_reservation_requests(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 idempotency_key text not null check(length(btrim(idempotency_key)) between 1 and 160),
 released_qty numeric(14,3) not null check(released_qty>0),
 request_payload jsonb not null,
 response_payload jsonb not null,
 released_by uuid not null references auth.users(id) on delete restrict,
 released_by_name text not null,
 created_at timestamptz not null default now(),
 unique(released_by,idempotency_key)
);
create index stock_reservation_releases_request_idx
 on public.stock_reservation_releases(reservation_request_id,created_at);

create table public.stock_reservation_release_lines (
 id uuid primary key default gen_random_uuid(),
 release_id uuid not null references public.stock_reservation_releases(id) on delete restrict,
 reservation_id uuid not null references public.stock_reservations(id) on delete restrict,
 released_qty numeric(14,3) not null check(released_qty>0),
 created_at timestamptz not null default now(),
 unique(release_id,reservation_id)
);
create index stock_reservation_release_lines_reservation_idx
 on public.stock_reservation_release_lines(reservation_id);

alter table public.stock_reservation_releases enable row level security;
alter table public.stock_reservation_release_lines enable row level security;
revoke all on public.stock_reservation_releases,public.stock_reservation_release_lines from public,anon,authenticated;
grant select on public.stock_reservation_releases,public.stock_reservation_release_lines to authenticated;
create policy stock_reservation_releases_select on public.stock_reservation_releases
 for select to authenticated
 using ((select private.has_permission('inventory.view')) or
        (select private.has_permission('fulfillment.view')) or
        (select private.has_permission('orders.view')));
create policy stock_reservation_release_lines_select on public.stock_reservation_release_lines
 for select to authenticated
 using ((select private.has_permission('inventory.view')) or
        (select private.has_permission('fulfillment.view')) or
        (select private.has_permission('orders.view')));

create function private.release_order_stock(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid := auth.uid();
 v_actor_name text;
 v_actor_role text;
 v_key text;
 v_target uuid;
 v_requested numeric;
 v_original public.stock_reservation_requests%rowtype;
 v_existing public.stock_reservation_releases%rowtype;
 v_order public.orders%rowtype;
 v_product public.products%rowtype;
 v_line public.customer_order_lines%rowtype;
 v_entry record;
 v_payload jsonb;
 v_before numeric;
 v_left numeric;
 v_take numeric;
 v_unallocated numeric;
 v_release_id uuid := gen_random_uuid();
 v_items jsonb := '[]'::jsonb;
 v_response jsonb;
 v_now timestamptz := now();
begin
 if v_actor is null or not private.is_active_user() or not private.has_permission('fulfillment.manage') then
  raise exception using errcode='42501',message='Active operator with fulfillment.manage permission required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'reservation_request_id') is distinct from 'string'
    or jsonb_typeof(p_payload->'idempotency_key') is distinct from 'string'
    or ((p_payload ? 'quantity') and jsonb_typeof(p_payload->'quantity') is distinct from 'number') then
  raise exception using errcode='22023',message='Release payload must contain a reservation_request_id and idempotency_key; quantity must be numeric when supplied.';
 end if;
 v_key:=nullif(btrim(p_payload->>'idempotency_key'),'');
 if v_key is null or length(v_key)>160 then
  raise exception using errcode='22023',message='Release idempotency key must be 1-160 characters.';
 end if;
 begin
  v_target:=(p_payload->>'reservation_request_id')::uuid;
  if p_payload ? 'quantity' then
   v_requested:=(p_payload->>'quantity')::numeric;
  end if;
 exception when others then
  raise exception using errcode='22023',message='Invalid release reservation request or quantity.';
 end;
 if v_requested is not null and (v_requested<=0 or v_requested>99999999999.999
      or v_requested<>round(v_requested,3)) then
  raise exception using errcode='22023',message='Release quantity must be positive with at most three decimals.';
 end if;
 v_payload:=jsonb_build_object('reservation_request_id',v_target,'quantity',v_requested);
 perform pg_advisory_xact_lock(hashtextextended('stock-reservation-release:'||v_actor::text||':'||v_key,0));
 select * into v_existing from public.stock_reservation_releases
  where released_by=v_actor and idempotency_key=v_key;
 if found then
  if v_existing.request_payload is distinct from v_payload then
   raise exception using errcode='23505',message='Release idempotency key already used with a different payload.';
  end if;
  return v_existing.response_payload||jsonb_build_object('replayed',true);
 end if;
 select * into v_original from public.stock_reservation_requests where id=v_target;
 if not found then
  raise exception using errcode='P0002',message='Reservation request not found.';
 end if;
 -- Preserve reservation/procurement order -> product -> order line locking order.
 select * into v_line from public.customer_order_lines where id=v_original.order_line_id;
 if not found then raise exception using errcode='P0002',message='Customer order line not found.'; end if;
 select * into v_order from public.orders where id=v_line.order_id for share;
 if not found then raise exception using errcode='P0002',message='Customer order not found.'; end if;
 select * into v_product from public.products where id=v_line.product_id for share;
 if not found then raise exception using errcode='P0002',message='Product not found.'; end if;
 select * into v_line from public.customer_order_lines where id=v_original.order_line_id for update;
 if v_line.order_id<>v_order.id or v_line.product_id<>v_product.id then
  raise exception using errcode='40001',message='Order line changed during release.';
 end if;
 perform 1 from public.warehouses where id=v_original.warehouse_id for share;
 if not found then raise exception using errcode='P0002',message='Warehouse no longer exists.'; end if;
 select coalesce(sum(reserved_qty-picked_qty-released_qty),0) into v_before
 from public.stock_reservations where reservation_request_id=v_target;
 if v_before<=0 then
  raise exception using errcode='22023',message='There is no outstanding stock to release for this request.';
 end if;
 if v_requested is null then v_requested:=v_before; end if;
 if v_requested>v_before then
  raise exception using errcode='22023',message='Release quantity exceeds outstanding reservation quantity.';
 end if;
 select u.full_name,r.name into v_actor_name,v_actor_role
 from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 v_left:=v_requested;
 -- Lock batches in the SAME FEFO/FIFO order as reservation to avoid inversions.
 -- Do not require active/approved/unexpired stock: those are valid release cases.
 for v_entry in
  select r.id reservation_id,r.batch_id,r.reserved_qty,r.picked_qty,r.released_qty,
         b.expiry_date,b.received_date,b.id batch_order_id
  from public.stock_reservations r
  join public.stock_batches b on b.id=r.batch_id
  where r.reservation_request_id=v_target and r.reserved_qty>r.picked_qty+r.released_qty
  order by case when v_product.expiry_tracked then b.expiry_date end nulls last,b.received_date,b.id
  for update of b,r
 loop
  v_take:=least(v_left,v_entry.reserved_qty-v_entry.picked_qty-v_entry.released_qty);
  if v_take<=0 then continue; end if;
  update public.stock_reservations
   set released_qty=released_qty+v_take,
       status=case
          when reserved_qty-picked_qty-released_qty-v_take=0 then
            case when picked_qty>0 then 'Picked' else 'Released' end
          when picked_qty>0 then 'Partially Picked'
          else 'Reserved' end,
       updated_at=v_now
   where id=v_entry.reservation_id;
  update public.stock_batches set reserved_qty=reserved_qty-v_take
    where id=v_entry.batch_id and reserved_qty>=v_take;
  if not found then
   raise exception using errcode='23514',message='Batch balance reconciliation failed during release.';
  end if;
  v_items:=v_items||jsonb_build_array(jsonb_build_object(
   'reservationId',v_entry.reservation_id,'batchId',v_entry.batch_id,'releasedQuantity',v_take));
  v_left:=v_left-v_take;
  exit when v_left=0;
 end loop;
 if v_left<>0 then
  raise exception using errcode='23514',message='Reservation release quantities failed to reconcile.';
 end if;
 select d.unallocated_qty into strict v_unallocated from private.get_order_line_demand(v_line.id) d;
 v_response:=jsonb_build_object(
  'releaseId',v_release_id,'reservationRequestId',v_target,'orderLineId',v_line.id,
  'warehouseId',v_original.warehouse_id,'releasedQuantity',v_requested,
  'remainingReservedQuantity',v_before-v_requested,'remainingOrderDemand',v_unallocated,
  'allocations',v_items,'status',case when v_before=v_requested then 'Fully Released' else 'Partially Released' end,
  'replayed',false);
 insert into public.stock_reservation_releases(
  id,reservation_request_id,order_line_id,idempotency_key,released_qty,
  request_payload,response_payload,released_by,released_by_name)
 values(v_release_id,v_target,v_line.id,v_key,v_requested,
        v_payload,v_response,v_actor,coalesce(v_actor_name,'Operator'));
 insert into public.stock_reservation_release_lines(release_id,reservation_id,released_qty)
 select v_release_id,(x->>'reservationId')::uuid,(x->>'releasedQuantity')::numeric
 from jsonb_array_elements(v_items) x;
 insert into public.audit_logs(id,actor_id,actor_name,actor_role,entity_type,entity_id,action,before_state,after_state)
 values(gen_random_uuid()::text,v_actor::text,coalesce(v_actor_name,'Operator'),
        coalesce(v_actor_role,'Unknown'),'Stock Reservation Release',v_release_id::text,
        'Reserved stock released',
        jsonb_build_object('reservationRequestId',v_target,'outstandingQuantity',v_before),v_response);
 return v_response;
end;
$$;

create function public.release_order_stock(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.release_order_stock(p_payload); $$;
revoke all on function private.release_order_stock(jsonb),public.release_order_stock(jsonb) from public,anon,authenticated;
grant execute on function private.release_order_stock(jsonb),public.release_order_stock(jsonb) to authenticated;
comment on function private.release_order_stock(jsonb) is
 'Atomic partial/full stock reservation release with actor-scoped idempotency; restores ATP, never changes physical stock.';
commit;
