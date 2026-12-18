-- Phase 3D.3-3D.7 persistent operational entities.
begin;

create table public.fleet_drivers (
 id uuid primary key default gen_random_uuid(),
 full_name text not null check(length(btrim(full_name)) between 3 and 160),
 phone text,
 license_number text not null unique check(length(btrim(license_number)) between 4 and 80),
 status text not null default 'Active' check(status in ('Active','Inactive')),
 created_at timestamptz not null default now()
);
create table public.fleet_vehicles (
 id uuid primary key default gen_random_uuid(),
 registration text not null unique check(length(btrim(registration)) between 4 and 40),
 description text not null default '',
 capacity_kg numeric(14,3) check(capacity_kg>0),
 status text not null default 'Active' check(status in ('Active','Maintenance','Inactive')),
 created_at timestamptz not null default now()
);

create table public.fulfillment_packs (
 id uuid primary key default gen_random_uuid(),
 order_id text not null references public.orders(id) on delete restrict,
 status text not null default 'Packed' check(status in ('Packed')),
 packed_by uuid not null references auth.users(id) on delete restrict,
 packed_at timestamptz not null default now()
);
create index fulfillment_packs_order_idx on public.fulfillment_packs(order_id,packed_at desc);
create table public.fulfillment_pack_lines (
 id uuid primary key default gen_random_uuid(),
 pack_id uuid not null references public.fulfillment_packs(id) on delete restrict,
 source_id uuid not null references public.fulfillment_sources(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 quantity numeric(14,3) not null check(quantity>0),
 unique(pack_id,source_id)
);
create index fulfillment_pack_lines_source_idx on public.fulfillment_pack_lines(source_id);

create table public.delivery_runs (
 id uuid primary key default gen_random_uuid(),
 driver_id uuid not null references public.fleet_drivers(id) on delete restrict,
 vehicle_id uuid not null references public.fleet_vehicles(id) on delete restrict,
 delivery_date date not null,
 status text not null default 'Scheduled'
  check(status in ('Scheduled','Dispatched','Completed')),
 created_by uuid not null references auth.users(id) on delete restrict,
 dispatched_by uuid references auth.users(id) on delete restrict,
 dispatched_at timestamptz,
 created_at timestamptz not null default now()
);
create index delivery_runs_status_idx on public.delivery_runs(status,delivery_date);
create table public.delivery_run_stops (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.delivery_runs(id) on delete restrict,
 pack_id uuid not null unique references public.fulfillment_packs(id) on delete restrict,
 order_id text not null references public.orders(id) on delete restrict,
 stop_sequence integer not null check(stop_sequence>0),
 delivery_address text not null check(length(btrim(delivery_address))>=6),
 status text not null default 'Scheduled' check(status in ('Scheduled','Dispatched','Completed')),
 unique(run_id,stop_sequence),
 unique(run_id,order_id)
);
create index delivery_run_stops_order_idx on public.delivery_run_stops(order_id);

create table public.delivery_dispatch_lines (
 id uuid primary key default gen_random_uuid(),
 stop_id uuid not null references public.delivery_run_stops(id) on delete restrict,
 pack_line_id uuid not null unique references public.fulfillment_pack_lines(id) on delete restrict,
 source_id uuid not null references public.fulfillment_sources(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 dispatched_qty numeric(14,3) not null check(dispatched_qty>0),
 dispatched_at timestamptz not null default now()
);
create index delivery_dispatch_lines_order_line_idx on public.delivery_dispatch_lines(order_line_id);
create index delivery_dispatch_lines_source_idx on public.delivery_dispatch_lines(source_id);

create table public.delivery_pods (
 id uuid primary key default gen_random_uuid(),
 stop_id uuid not null unique references public.delivery_run_stops(id) on delete restrict,
 order_id text not null references public.orders(id) on delete restrict,
 recipient_name text not null check(length(btrim(recipient_name)) between 2 and 160),
 recipient_role text not null default '',
 notes text not null default '',
 evidence_urls jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence_urls)='array'),
 status text not null default 'Submitted' check(status in ('Submitted','Verified')),
 has_discrepancies boolean not null default false,
 resolution_action text check(resolution_action in ('Accept Final Quantities','Schedule Re-delivery')),
 resolution_notes text,
 recorded_by uuid not null references auth.users(id) on delete restrict,
 recorded_at timestamptz not null default now(),
 verified_by uuid references auth.users(id) on delete restrict,
 verified_at timestamptz
);
create index delivery_pods_order_idx on public.delivery_pods(order_id,status);
create table public.delivery_pod_lines (
 id uuid primary key default gen_random_uuid(),
 pod_id uuid not null references public.delivery_pods(id) on delete restrict,
 dispatch_line_id uuid not null unique references public.delivery_dispatch_lines(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 source_id uuid not null references public.fulfillment_sources(id) on delete restrict,
 expected_qty numeric(14,3) not null check(expected_qty>0),
 received_qty numeric(14,3) not null check(received_qty>=0),
 accepted_qty numeric(14,3) not null check(accepted_qty>=0),
 rejected_qty numeric(14,3) not null check(rejected_qty>=0),
 shortage_qty numeric(14,3) not null check(shortage_qty>=0),
 excess_qty numeric(14,3) not null check(excess_qty>=0),
 check(accepted_qty<=expected_qty and accepted_qty<=received_qty
  and accepted_qty+rejected_qty<=received_qty),
 unique(pod_id,dispatch_line_id)
);
create index delivery_pod_lines_order_line_idx on public.delivery_pod_lines(order_line_id);

create table public.delivery_replacement_cases (
 id uuid primary key default gen_random_uuid(),
 pod_id uuid not null references public.delivery_pods(id) on delete restrict,
 order_id text not null references public.orders(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 required_qty numeric(14,3) not null check(required_qty>0),
 requested_date date,
 status text not null default 'Open' check(status in ('Open','Fulfilled','Cancelled')),
 created_at timestamptz not null default now(),
 unique(pod_id,order_line_id)
);
create table public.delivery_billing_handoffs (
 id uuid primary key default gen_random_uuid(),
 pod_id uuid not null unique references public.delivery_pods(id) on delete restrict,
 order_id text not null references public.orders(id) on delete restrict,
 billable_total_kes numeric(16,2) not null check(billable_total_kes>0),
 status text not null default 'Ready' check(status in ('Ready','Invoiced')),
 created_at timestamptz not null default now()
);
create table public.delivery_billing_handoff_lines (
 id uuid primary key default gen_random_uuid(),
 handoff_id uuid not null references public.delivery_billing_handoffs(id) on delete restrict,
 pod_line_id uuid not null unique references public.delivery_pod_lines(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 billable_qty numeric(14,3) not null check(billable_qty>0),
 unit_price_kes numeric(14,2) not null check(unit_price_kes>0),
 line_total_kes numeric(16,2) not null check(line_total_kes>0)
);
create index delivery_billing_handoff_lines_order_idx on public.delivery_billing_handoff_lines(order_line_id);

create table public.fulfillment_operation_requests (
 id uuid primary key default gen_random_uuid(),
 actor_id uuid not null references auth.users(id) on delete restrict,
 idempotency_key text not null check(length(btrim(idempotency_key)) between 1 and 160),
 action text not null check(action in (
 'register_driver','register_vehicle','create_order','pack','schedule','dispatch','record_pod','verify_pod'
 )),
 request_payload jsonb not null,
 response_payload jsonb not null,
 created_at timestamptz not null default now(),
 unique(actor_id,idempotency_key)
);

-- All new business tables use RLS; direct mutation is not exposed.
do $$
declare v_table text;v_perm text;
begin
 for v_table in
  select unnest(array[
    'fleet_drivers','fleet_vehicles','fulfillment_packs','fulfillment_pack_lines',
    'delivery_runs','delivery_run_stops','delivery_dispatch_lines','delivery_pods',
    'delivery_pod_lines','delivery_replacement_cases','delivery_billing_handoffs',
    'delivery_billing_handoff_lines','fulfillment_operation_requests'
  ])
 loop
  execute format('alter table public.%I enable row level security',v_table);
  execute format('revoke all on public.%I from public,anon,authenticated',v_table);
  execute format('grant select on public.%I to authenticated',v_table);
  v_perm:=case
   when v_table like 'fleet_%' then 'fleet.view'
   when v_table like 'delivery_billing_%' then 'finance.view'
   when v_table='fulfillment_operation_requests' then 'fulfillment.view'
   when v_table like 'delivery_%' then 'deliveries.view'
   else 'fulfillment.view' end;
  if v_table='delivery_billing_handoffs' or v_table='delivery_billing_handoff_lines' then
   execute format('create policy business_read on public.%I for select to authenticated using ((select private.has_permission(%L)) or (select private.has_permission(%L)))',
    v_table,'finance.view','fulfillment.view');
  elsif v_table='fulfillment_operation_requests' then
   execute format('create policy business_read on public.%I for select to authenticated using (actor_id=(select auth.uid()))',v_table);
  else
   execute format('create policy business_read on public.%I for select to authenticated using ((select private.has_permission(%L)) or (select private.has_permission(%L)))',
    v_table,v_perm,'fulfillment.view');
  end if;
 end loop;
end$$;

-- Deliveries verified and finalized remove corresponding source commitments.
-- Accepted quantities are now counted *only* in fulfilled_qty; finalised
-- dispatched quantities are subtracted from the original supply commitment.
-- Underlying warehouse reservations remain physical history, not demand anew.
create or replace function private.get_order_line_demand(p_order_line_id text)
returns table(
 ordered_qty numeric,fulfilled_qty numeric,
 warehouse_committed_qty numeric,direct_committed_qty numeric,unallocated_qty numeric
) language sql stable set search_path=''
as $$
with demand as(
 select l.id,l.ordered_quantity,l.fulfilled_quantity,
  coalesce((select sum(r.reserved_qty-r.released_qty)
   from public.stock_reservations r where r.order_line_id=l.id),0) warehouse_raw,
  coalesce((select sum(x.qty) from (
   select prl.quantity qty from public.purchase_request_lines prl
    join public.purchase_requests pr on pr.id=prl.purchase_request_id
    where prl.customer_order_line_id=l.id and pr.purpose='Direct Customer Fulfillment'
      and pr.status in ('Pending Approval','Approved')
   union all
   select case when po.status in ('Issued','Receiving','Partially Received') then pol.ordered_quantity
    else coalesce((select sum(grl.received_quantity) from public.goods_receipt_lines grl
       where grl.purchase_order_line_id=pol.id),0) end
   from public.purchase_order_lines pol join public.purchase_orders po on po.id=pol.purchase_order_id
   where pol.customer_order_line_id=l.id and po.purpose='Direct Customer Fulfillment'
     and po.status<>'Cancelled'
  ) x),0) direct_raw
 from public.customer_order_lines l where l.id=p_order_line_id
), settled as (
 select fs.order_line_id,
 coalesce(sum(case when fs.source_type='Warehouse Pick' then dl.dispatched_qty else 0 end),0) w,
 coalesce(sum(case when fs.source_type='Direct Supplier Collection' then dl.dispatched_qty else 0 end),0) d
 from public.fulfillment_sources fs
 join public.delivery_dispatch_lines dl on dl.source_id=fs.id
 join public.delivery_pod_lines pl on pl.dispatch_line_id=dl.id
 join public.delivery_pods pod on pod.id=pl.pod_id and pod.status='Verified'
 where fs.order_line_id=p_order_line_id group by fs.order_line_id
)
select demand.ordered_quantity,demand.fulfilled_quantity,
 greatest(0,demand.warehouse_raw-coalesce(settled.w,0)),
 greatest(0,demand.direct_raw-coalesce(settled.d,0)),
 greatest(0,demand.ordered_quantity-demand.fulfilled_quantity
  -greatest(0,demand.warehouse_raw-coalesce(settled.w,0))
  -greatest(0,demand.direct_raw-coalesce(settled.d,0)))
from demand left join settled on settled.order_line_id=demand.id;
$$;

-- No client may directly mutate order status or fulfilled quantity; the
-- authorized private fulfilment lifecycle controls both columns.
create function private.protect_order_lifecycle_fields()
returns trigger language plpgsql set search_path=''
as $$
begin
 if current_user not in ('postgres','service_role') and (
  new.status is distinct from old.status
  or exists(select 1 from public.customer_order_lines l
    where l.order_id=old.id and l.fulfilled_quantity<0)
 ) then
  raise exception using errcode='42501',message='Order status must use the authorized fulfillment lifecycle.';
 end if;
 return new;
end;$$;
create trigger enforce_order_lifecycle before update of status on public.orders
 for each row execute function private.protect_order_lifecycle_fields();
create function private.protect_fulfilled_quantity()
returns trigger language plpgsql set search_path=''
as $$
begin
 if new.fulfilled_quantity is distinct from old.fulfilled_quantity
  and current_user not in ('postgres','service_role') then
  raise exception using errcode='42501',message='Fulfilled quantity is derived from verified POD only.';
 end if;
 return new;
end;$$;
create trigger enforce_pod_accepted_qty before update of fulfilled_quantity on public.customer_order_lines
 for each row execute function private.protect_fulfilled_quantity();

comment on function private.get_order_line_demand(text) is
 'Demand = ordered - verified accepted - outstanding warehouse commitments - direct commitments. Verified POD dispatch quantities settle the original source commitments exactly once.';
commit;
