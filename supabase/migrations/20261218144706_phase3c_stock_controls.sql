-- Phase 3C.4: atomic, auditable stock controls.
-- No direct writes by authenticated users; all mutations are authorized RPCs.
begin;

-- Keep the physical ledger signed. Every transfer posts BOTH the negative
-- source movement and positive destination movement under one transfer group.
alter table public.stock_movements drop constraint stock_movements_direction_check;
alter table public.stock_movements add constraint stock_movements_direction_check check (
 (movement_type in ('Receipt','Opening Balance','Return') and quantity_delta > 0)
 or (movement_type in ('Pick','Wastage') and quantity_delta < 0)
 or (movement_type='Transfer' and quantity_delta <> 0
     and from_warehouse_id is not null and to_warehouse_id is not null
     and (from_warehouse_id<>to_warehouse_id
       or coalesce(from_bin_code,'')<>coalesce(to_bin_code,'')))
 or (movement_type='Adjustment')
);

alter table public.stock_batches add column source_stock_batch_id text
 references public.stock_batches(id) on delete restrict;
create index stock_batches_transfer_source_idx on public.stock_batches(source_stock_batch_id)
 where source_stock_batch_id is not null;
comment on column public.stock_batches.source_stock_batch_id is
 'For warehouse transfers: the originating batch. The immutable transfer movements provide the operation-level chain.';

create index stock_reservations_outstanding_by_batch_idx
 on public.stock_reservations(batch_id)
 where reserved_qty>picked_qty+released_qty;

create table public.stock_control_operations (
 id uuid primary key default gen_random_uuid(),
 operation_type text not null check (operation_type in ('Adjustment','Transfer','Wastage','Reconciliation')),
 idempotency_key text not null check (length(btrim(idempotency_key)) between 1 and 160),
 performed_by uuid not null references auth.users(id) on delete restrict,
 performed_by_name text not null,
 source_batch_id text not null references public.stock_batches(id) on delete restrict,
 destination_batch_id text references public.stock_batches(id) on delete restrict,
 source_warehouse_id text not null references public.warehouses(id) on delete restrict,
 destination_warehouse_id text references public.warehouses(id) on delete restrict,
 quantity_delta numeric(14,3) not null,
 counted_qty numeric(14,3),
 reason text not null check (length(btrim(reason)) between 8 and 1000),
 request_payload jsonb not null,
 response_payload jsonb not null,
 created_at timestamptz not null default now(),
 unique(performed_by,idempotency_key),
 check (
  (operation_type='Transfer' and quantity_delta<0 and destination_batch_id is not null
    and destination_warehouse_id is not null and source_warehouse_id<>destination_warehouse_id and counted_qty is null)
  or (operation_type='Wastage' and quantity_delta<0 and destination_batch_id is null
    and destination_warehouse_id is null and counted_qty is null)
  or (operation_type='Adjustment' and quantity_delta<>0 and destination_batch_id is null
    and destination_warehouse_id is null and counted_qty is null)
  or (operation_type='Reconciliation' and destination_batch_id is null
    and destination_warehouse_id is null and counted_qty is not null and counted_qty>=0)
 )
);
create index stock_control_operations_batch_date_idx
 on public.stock_control_operations(source_batch_id,created_at desc);
create index stock_control_operations_destination_date_idx
 on public.stock_control_operations(destination_batch_id,created_at desc)
 where destination_batch_id is not null;
create index stock_control_operations_type_date_idx
 on public.stock_control_operations(operation_type,created_at desc);

alter table public.stock_control_operations enable row level security;
revoke all on public.stock_control_operations from public,anon,authenticated;
grant select on public.stock_control_operations to authenticated;
create policy stock_control_operations_select on public.stock_control_operations
 for select to authenticated using ((select private.has_permission('inventory.view')));

create function private.apply_stock_control(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_action text;
 v_type text;
 v_key text;
 v_reason text;
 v_source_id text;
 v_destination_id text;
 v_qty numeric;
 v_counted numeric;
 v_delta numeric;
 v_before numeric;
 v_after numeric;
 v_committed numeric;
 v_batch public.stock_batches%rowtype;
 v_product public.products%rowtype;
 v_dest_batch_id text;
 v_dest_batch_number text;
 v_operation_id uuid:=gen_random_uuid();
 v_from text;
 v_to text;
 v_lock record;
 v_actor_name text;
 v_actor_role text;
 v_replay public.stock_control_operations%rowtype;
 v_normalized jsonb;
 v_result jsonb;
 v_movement_out uuid;
 v_movement_in uuid;
 v_today date:=timezone('Africa/Nairobi',now())::date;
begin
 if v_actor is null or not private.is_active_user() then
  raise exception using errcode='42501',message='Active authenticated inventory operator required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='A JSON object is required.';
 end if;
 v_action:=p_payload->>'action';
 v_type:=case v_action when 'adjust' then 'Adjustment'
   when 'transfer' then 'Transfer'
   when 'wastage' then 'Wastage'
   when 'reconcile' then 'Reconciliation' else null end;
 if v_type is null then raise exception using errcode='22023',message='Unsupported inventory control action.'; end if;
 if not private.has_permission(case when v_action='transfer' then 'inventory.transfer' else 'inventory.adjust' end) then
  raise exception using errcode='42501',message='Required inventory control permission is missing.';
 end if;
 if jsonb_typeof(p_payload->'idempotency_key') is distinct from 'string'
   or jsonb_typeof(p_payload->'batch_id') is distinct from 'string'
   or jsonb_typeof(p_payload->'reason') is distinct from 'string' then
  raise exception using errcode='22023',message='Batch, reason and idempotency key are required.';
 end if;
 v_source_id:=nullif(btrim(p_payload->>'batch_id'),'');
 v_key:=nullif(btrim(p_payload->>'idempotency_key'),'');
 v_reason:=nullif(btrim(p_payload->>'reason'),'');
 if v_source_id is null or length(v_source_id)>160
   or v_key is null or length(v_key)>160
   or v_reason is null or length(v_reason) not between 8 and 1000 then
  raise exception using errcode='22023',message='Invalid batch, idempotency key or reason.';
 end if;
 if v_action='transfer' then
  if jsonb_typeof(p_payload->'destination_warehouse_id') is distinct from 'string' then
   raise exception using errcode='22023',message='Destination warehouse required.';
  end if;
  v_destination_id:=nullif(btrim(p_payload->>'destination_warehouse_id'),'');
  if v_destination_id is null or length(v_destination_id)>160 then
   raise exception using errcode='22023',message='Invalid destination warehouse.';
  end if;
 end if;
 if v_action='reconcile' then
  if jsonb_typeof(p_payload->'counted_qty') is distinct from 'number' then
   raise exception using errcode='22023',message='Nonnegative physical count required.';
  end if;
  v_counted:=(p_payload->>'counted_qty')::numeric;
  if v_counted<0 or v_counted>99999999999.999
    or v_counted<>round(v_counted,3) then
   raise exception using errcode='22023',message='Count must be nonnegative and have at most three decimals.';
  end if;
 else
  if jsonb_typeof(p_payload->'quantity') is distinct from 'number' then
   raise exception using errcode='22023',message='Numeric quantity required.';
  end if;
  v_qty:=(p_payload->>'quantity')::numeric;
  if v_qty=0 or abs(v_qty)>99999999999.999 or v_qty<>round(v_qty,3)
    or (v_action in ('transfer','wastage') and v_qty<=0) then
   raise exception using errcode='22023',message='Invalid signed quantity or decimal precision.';
  end if;
 end if;
 v_normalized:=jsonb_build_object('action',v_action,'batch_id',v_source_id,'reason',v_reason)
  ||case when v_counted is not null then jsonb_build_object('counted_qty',v_counted)
    else jsonb_build_object('quantity',v_qty) end
  ||case when v_destination_id is null then '{}'::jsonb
    else jsonb_build_object('destination_warehouse_id',v_destination_id) end;
 -- Actor-scoped advisory lock protects retries even when the target batch changes.
 perform pg_advisory_xact_lock(hashtextextended('stock-control:'||v_actor::text||':'||v_key,0));
 select * into v_replay from public.stock_control_operations
 where performed_by=v_actor and idempotency_key=v_key;
 if found then
  if v_replay.request_payload is distinct from v_normalized then
   raise exception using errcode='23505',message='Stock-control idempotency key used with a different payload.';
  end if;
  return v_replay.response_payload||jsonb_build_object('replayed',true);
 end if;
 -- Lock product/warehouses before batch. Reservation and picking RPCs follow
 -- this order; warehouse lock ordering also avoids opposing transfer deadlocks.
 select * into v_batch from public.stock_batches where id=v_source_id;
 if not found then raise exception using errcode='P0002',message='Stock batch not found.'; end if;
 select * into v_product from public.products where id=v_batch.product_id for share;
 if not found then raise exception using errcode='P0002',message='Batch product not found.'; end if;
 v_from:=v_batch.warehouse_id;
 if v_destination_id=v_from then
  raise exception using errcode='22023',message='Destination must differ from source warehouse.';
 end if;
 for v_lock in
  select id,status from public.warehouses
  where id=v_from or id=v_destination_id order by id for share
 loop
  if v_lock.status<>'Active' then
   raise exception using errcode='22023',message='Source and destination warehouses must be Active.';
  end if;
 end loop;
 if not exists (select 1 from public.warehouses where id=v_from and status='Active') then
  raise exception using errcode='22023',message='Source warehouse is not Active.';
 end if;
 if v_destination_id is not null and not exists
  (select 1 from public.warehouses where id=v_destination_id and status='Active') then
  raise exception using errcode='22023',message='Destination warehouse is not Active.';
 end if;
 select * into v_batch from public.stock_batches where id=v_source_id for update;
 if v_batch.warehouse_id<>v_from or v_batch.product_id<>v_product.id then
  raise exception using errcode='40001',message='Source batch changed during inventory operation.';
 end if;
 select coalesce(sum(r.reserved_qty-r.picked_qty-r.released_qty),0)
 into v_committed from public.stock_reservations r
 where r.batch_id=v_batch.id and r.reserved_qty>r.picked_qty+r.released_qty;
 if v_committed<>v_batch.reserved_qty then
  raise exception using errcode='23514',
   message='Batch reservation balance does not match outstanding commitments; reconcile before physical changes.';
 end if;
 if v_action='transfer' and (
  v_product.status<>'Active' or v_product.archived_at is not null
  or v_batch.quality_status<>'Approved'
  or v_batch.expiry_date<v_today
  or (v_product.expiry_tracked and v_batch.expiry_date is null)) then
  raise exception using errcode='22023',message='Only eligible approved, unexpired batches may be transferred.';
 end if;
 v_before:=v_batch.available_qty;
 v_delta:=case v_action when 'adjust' then v_qty
  when 'transfer' then -v_qty when 'wastage' then -v_qty
  when 'reconcile' then v_counted-v_before end;
 v_after:=v_before+v_delta;
 if v_after<0 or v_after<v_batch.reserved_qty then
  raise exception using errcode='23514',message='Operation would consume reserved stock or create negative physical inventory.';
 end if;
 select u.full_name,r.name into v_actor_name,v_actor_role
 from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 if v_actor_name is null then
  raise exception using errcode='42501',message='Active operator profile required.';
 end if;
 if v_delta<>0 then
  update public.stock_batches set available_qty=v_after where id=v_batch.id
   and available_qty=v_before and reserved_qty<=v_after;
  if not found then raise exception using errcode='40001',message='Batch balance changed concurrently.'; end if;
 end if;
 if v_action='transfer' then
  v_dest_batch_id:='SB-TR-'||v_operation_id::text;
  v_dest_batch_number:='TR-'||v_operation_id::text;
  insert into public.stock_batches(
   id,batch_number,product_id,warehouse_id,bin_code,supplier_id,received_date,expiry_date,
   available_qty,reserved_qty,unit_cost_kes,quality_status,fefo_rank,source_stock_batch_id
  ) values (
   v_dest_batch_id,v_dest_batch_number,v_batch.product_id,v_destination_id,v_batch.bin_code,
   v_batch.supplier_id,v_batch.received_date,v_batch.expiry_date,v_qty,0,
   v_batch.unit_cost_kes,v_batch.quality_status,v_batch.fefo_rank,v_batch.id
  );
 end if;
 if v_delta<>0 then
  v_movement_out:=gen_random_uuid();
  insert into public.stock_movements(
   id,batch_id,product_id,movement_type,quantity_delta,unit,
   from_warehouse_id,to_warehouse_id,from_bin_code,to_bin_code,
   reference_type,reference_id,transfer_group_id,idempotency_key,
   reason,actor_id,actor_name,actor_role
  ) values (
   v_movement_out,v_batch.id,v_batch.product_id,
   case when v_action in ('adjust','reconcile') then 'Adjustment' else v_type end,
   v_delta,v_product.unit,
   v_from,case when v_action='transfer' then v_destination_id end,
   v_batch.bin_code,case when v_action='transfer' then v_batch.bin_code end,
   'Stock Control',v_operation_id::text,case when v_action='transfer' then v_operation_id end,
   'stock-control-out:'||v_operation_id::text,v_reason,v_actor,v_actor_name,v_actor_role
  );
 end if;
 if v_action='transfer' then
  v_movement_in:=gen_random_uuid();
  insert into public.stock_movements(
   id,batch_id,product_id,movement_type,quantity_delta,unit,
   from_warehouse_id,to_warehouse_id,from_bin_code,to_bin_code,
   reference_type,reference_id,transfer_group_id,idempotency_key,
   reason,actor_id,actor_name,actor_role
  ) values (
   v_movement_in,v_dest_batch_id,v_batch.product_id,'Transfer',v_qty,v_product.unit,
   v_from,v_destination_id,v_batch.bin_code,v_batch.bin_code,
   'Stock Control',v_operation_id::text,v_operation_id,
   'stock-control-in:'||v_operation_id::text,v_reason,v_actor,v_actor_name,v_actor_role
  );
 end if;
 v_result:=jsonb_build_object(
  'operationId',v_operation_id,'action',v_action,'batchId',v_batch.id,
  'sourceWarehouseId',v_from,'destinationWarehouseId',v_destination_id,
  'destinationBatchId',v_dest_batch_id,'quantityDelta',v_delta,
  'countedQuantity',v_counted,'physicalBefore',v_before,'physicalAfter',v_after,
  'reservedQuantity',v_batch.reserved_qty,
  'availableToPromiseAfter',v_after-v_batch.reserved_qty,
  'outboundMovementId',v_movement_out,'inboundMovementId',v_movement_in,'replayed',false
 );
 insert into public.stock_control_operations(
  id,operation_type,idempotency_key,performed_by,performed_by_name,
  source_batch_id,destination_batch_id,source_warehouse_id,destination_warehouse_id,
  quantity_delta,counted_qty,reason,request_payload,response_payload
 ) values (
  v_operation_id,v_type,v_key,v_actor,v_actor_name,
  v_batch.id,v_dest_batch_id,v_from,v_destination_id,
  v_delta,v_counted,v_reason,v_normalized,v_result
 );
 insert into public.audit_logs(
  id,actor_id,actor_name,actor_role,entity_type,entity_id,action,before_state,after_state
 ) values (
  gen_random_uuid()::text,v_actor::text,v_actor_name,v_actor_role,
  'Stock Control',v_operation_id::text,v_type,
  jsonb_build_object('batchId',v_batch.id,'onHand',v_before,'reserved',v_batch.reserved_qty),
  v_result
 );
 return v_result;
end;
$$;

create function public.apply_stock_control(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.apply_stock_control(p_payload); $$;
revoke all on function private.apply_stock_control(jsonb),public.apply_stock_control(jsonb)
 from public,anon,authenticated;
grant execute on function private.apply_stock_control(jsonb),public.apply_stock_control(jsonb)
 to authenticated;

-- Read-only current-balance reconciliation. Uses the same outstanding
-- reservation definition as the reservation/pick/release engines.
create function private.get_inventory_reconciliation(
 p_warehouse_id text default null, p_product_id text default null
) returns table (
 batch_id text,product_id text,warehouse_id text,batch_number text,
 physical_qty numeric,reserved_qty numeric,reservation_commitments numeric,
 available_to_promise numeric,quantity_discrepancy numeric,
 requires_attention boolean
) language plpgsql stable security definer set search_path=''
as $$
begin
 if auth.uid() is null or not private.is_active_user()
    or not private.has_permission('inventory.view') then
  raise exception using errcode='42501',message='Inventory viewing permission required.';
 end if;
 return query
 select b.id,b.product_id,b.warehouse_id,b.batch_number,b.available_qty,b.reserved_qty,
  coalesce(s.committed,0)::numeric,
  (b.available_qty-b.reserved_qty)::numeric,
  (b.reserved_qty-coalesce(s.committed,0))::numeric,
  (b.reserved_qty<>coalesce(s.committed,0) or b.reserved_qty>b.available_qty)::boolean
 from public.stock_batches b
 left join (
  select r.batch_id,sum(r.reserved_qty-r.picked_qty-r.released_qty) committed
  from public.stock_reservations r group by r.batch_id
 ) s on s.batch_id=b.id
 where (p_warehouse_id is null or b.warehouse_id=p_warehouse_id)
 and (p_product_id is null or b.product_id=p_product_id)
 order by b.warehouse_id,b.product_id,b.id
 limit 1000;
end;
$$;
create function public.get_inventory_reconciliation(
 p_warehouse_id text default null,p_product_id text default null
) returns table (
 batch_id text,product_id text,warehouse_id text,batch_number text,
 physical_qty numeric,reserved_qty numeric,reservation_commitments numeric,
 available_to_promise numeric,quantity_discrepancy numeric,
 requires_attention boolean
) language sql stable security invoker set search_path=''
as $$
 select * from private.get_inventory_reconciliation(p_warehouse_id,p_product_id);
$$;
revoke all on function private.get_inventory_reconciliation(text,text),
 public.get_inventory_reconciliation(text,text) from public,anon,authenticated;
grant execute on function private.get_inventory_reconciliation(text,text),
 public.get_inventory_reconciliation(text,text) to authenticated;
comment on function private.apply_stock_control(jsonb) is
 'Authorized atomic adjustment, transfer, wastage and physical cycle-count reconciliation. Never consumes reserved inventory.';
commit;
