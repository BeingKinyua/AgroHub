-- Phase 3C.1: inventory data foundation.
-- Adds a durable stock movement ledger and order-to-batch reservations while
-- preserving the existing stock_batches balance model.
-- Mutations will be exposed only through validated transactional RPCs in
-- subsequent Phase 3C slices.
begin;

-- Warehouses are configurable operating locations; the business may continue
-- with direct fulfilment and no active warehouse.
alter table public.warehouses
  add column if not exists status text not null default 'Active',
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.warehouses'::regclass
      and conname = 'warehouses_status_check'
  ) then
    alter table public.warehouses
      add constraint warehouses_status_check
      check (status in ('Active', 'Inactive')) not valid;
  end if;
end
$$;

alter table public.warehouses
  validate constraint warehouses_status_check;

-- Strengthen existing batch invariants without changing the meaning of the
-- established available_qty and reserved_qty columns.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stock_batches'::regclass
      and conname = 'stock_batches_available_qty_nonnegative'
  ) then
    alter table public.stock_batches
      add constraint stock_batches_available_qty_nonnegative
      check (available_qty >= 0) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stock_batches'::regclass
      and conname = 'stock_batches_reserved_qty_nonnegative'
  ) then
    alter table public.stock_batches
      add constraint stock_batches_reserved_qty_nonnegative
      check (reserved_qty >= 0) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stock_batches'::regclass
      and conname = 'stock_batches_expiry_after_received'
  ) then
    alter table public.stock_batches
      add constraint stock_batches_expiry_after_received
      check (expiry_date is null or expiry_date >= received_date) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.stock_batches'::regclass
      and conname = 'stock_batches_unit_cost_nonnegative'
  ) then
    alter table public.stock_batches
      add constraint stock_batches_unit_cost_nonnegative
      check (unit_cost_kes >= 0) not valid;
  end if;
end
$$;

alter table public.stock_batches
  validate constraint stock_batches_available_qty_nonnegative;
alter table public.stock_batches
  validate constraint stock_batches_reserved_qty_nonnegative;
alter table public.stock_batches
  validate constraint stock_batches_expiry_after_received;
alter table public.stock_batches
  validate constraint stock_batches_unit_cost_nonnegative;

create index if not exists stock_batches_product_warehouse_fefo_idx
  on public.stock_batches (product_id, warehouse_id, expiry_date, received_date, id)
  where quality_status = 'Approved' and available_qty > 0;

create index if not exists stock_batches_warehouse_product_idx
  on public.stock_batches (warehouse_id, product_id);

-- Optional source receipt line provides a durable link from an inventory lot
-- back to the exact accepted procurement line. Phase 3C.2 will populate it
-- for newly received bulk stock.
alter table public.stock_batches
  add column if not exists source_goods_receipt_line_id uuid
    references public.goods_receipt_lines(id) on delete restrict;

create unique index if not exists stock_batches_source_receipt_line_uidx
  on public.stock_batches (source_goods_receipt_line_id)
  where source_goods_receipt_line_id is not null;

-- Append-only physical stock ledger. quantity_delta is signed for receipts,
-- picks, adjustments and wastage. Transfers use a positive moved quantity and
-- record both source and destination locations in one atomic ledger row.
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  batch_id text not null references public.stock_batches(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  movement_type text not null check (
    movement_type in ('Receipt', 'Pick', 'Transfer', 'Adjustment', 'Wastage', 'Opening Balance', 'Return')
  ),
  quantity_delta numeric(14,3) not null check (quantity_delta <> 0),
  unit text not null check (
    unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')
  ),
  from_warehouse_id text references public.warehouses(id) on delete restrict,
  to_warehouse_id text references public.warehouses(id) on delete restrict,
  from_bin_code text,
  to_bin_code text,
  reference_type text,
  reference_id text,
  reference_line_id text,
  transfer_group_id uuid,
  idempotency_key text unique,
  reason text not null check (length(btrim(reason)) > 0),
  actor_id uuid not null references auth.users(id) on delete restrict,
  actor_name text not null,
  actor_role text not null,
  created_at timestamptz not null default now(),
  constraint stock_movements_direction_check check (
    (movement_type in ('Receipt', 'Opening Balance', 'Return') and quantity_delta > 0)
    or (movement_type in ('Pick', 'Wastage') and quantity_delta < 0)
    or (movement_type = 'Transfer' and quantity_delta > 0
        and from_warehouse_id is not null and to_warehouse_id is not null
        and (from_warehouse_id <> to_warehouse_id
          or coalesce(from_bin_code, '') <> coalesce(to_bin_code, '')))
    or (movement_type = 'Adjustment')
  )
);

create index if not exists stock_movements_batch_date_idx
  on public.stock_movements (batch_id, created_at desc);

create index if not exists stock_movements_product_date_idx
  on public.stock_movements (product_id, created_at desc);

create index if not exists stock_movements_reference_idx
  on public.stock_movements (reference_type, reference_id)
  where reference_id is not null;

create index if not exists stock_movements_transfer_group_idx
  on public.stock_movements (transfer_group_id)
  where transfer_group_id is not null;

-- Reservations bind customer demand to specific physical batches. Quantities
-- picked or released cannot exceed the original reservation. Physical stock
-- deductions and reservation lifecycle RPCs arrive in Phase 3C.3.
create table if not exists public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.orders(id) on delete restrict,
  order_line_id text not null references public.customer_order_lines(id) on delete restrict,
  batch_id text not null references public.stock_batches(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  warehouse_id text not null references public.warehouses(id) on delete restrict,
  reserved_qty numeric(14,3) not null check (reserved_qty > 0),
  picked_qty numeric(14,3) not null default 0 check (picked_qty >= 0),
  released_qty numeric(14,3) not null default 0 check (released_qty >= 0),
  status text not null default 'Reserved'
    check (status in ('Reserved', 'Partially Picked', 'Picked', 'Released')),
  reserved_by uuid not null references auth.users(id) on delete restrict,
  reserved_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_reservations_consumption_check
    check (picked_qty + released_qty <= reserved_qty)
);

create index if not exists stock_reservations_order_line_idx
  on public.stock_reservations (order_line_id, status);

create index if not exists stock_reservations_batch_active_idx
  on public.stock_reservations (batch_id, created_at)
  where status in ('Reserved', 'Partially Picked');

create index if not exists stock_reservations_order_status_idx
  on public.stock_reservations (order_id, status);

-- A reservation must reference the same order, order line, product,
-- batch and warehouse. Composite foreign keys make these relationships
-- database invariants rather than application-only assumptions.
create unique index if not exists customer_order_lines_id_order_product_uidx
  on public.customer_order_lines (id, order_id, product_id);

create unique index if not exists stock_batches_id_product_warehouse_uidx
  on public.stock_batches (id, product_id, warehouse_id);

alter table public.stock_reservations
  add constraint stock_reservations_order_line_product_fk
  foreign key (order_line_id, order_id, product_id)
  references public.customer_order_lines (id, order_id, product_id)
  on delete restrict;

alter table public.stock_reservations
  add constraint stock_reservations_batch_product_warehouse_fk
  foreign key (batch_id, product_id, warehouse_id)
  references public.stock_batches (id, product_id, warehouse_id)
  on delete restrict;

-- Inventory ledger and reservations are readable only by authenticated
-- employees with relevant operational visibility. All writes are RPC-only.
alter table public.stock_movements enable row level security;
alter table public.stock_reservations enable row level security;

revoke all on table public.stock_movements, public.stock_reservations
  from public, anon, authenticated;

grant select on table public.stock_movements, public.stock_reservations
  to authenticated;

create policy stock_movements_select
on public.stock_movements for select to authenticated
using ((select private.has_permission('inventory.view')));

create policy stock_reservations_select
on public.stock_reservations for select to authenticated
using (
  (select private.has_permission('inventory.view'))
  or (select private.has_permission('fulfillment.view'))
  or (select private.has_permission('orders.view'))
);

comment on table public.stock_movements is
  'Append-only physical inventory ledger. Writes are performed only by transactional inventory RPCs.';
comment on table public.stock_reservations is
  'Batch-level allocations of customer order lines. Reservations are distinct from physical stock deductions.';
comment on column public.stock_batches.available_qty is
  'Physical available quantity on the batch; reservation quantities are tracked separately in reserved_qty.';
comment on column public.stock_batches.source_goods_receipt_line_id is
  'Accepted goods receipt line that created this stock batch; populated for new bulk receipts from Phase 3C.2.';
comment on column public.stock_movements.quantity_delta is
  'Signed physical quantity change; transfers use a positive moved quantity and explicit from/to locations.';

commit;
