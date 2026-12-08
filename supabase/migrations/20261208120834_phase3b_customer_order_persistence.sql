-- Phase 3B.3: persistent customer orders and normalized order lines.
-- Direct fulfilment orders do not require a warehouse. Procurement requests
-- reserve order-line demand transactionally to prevent duplicate sourcing.
begin;

create sequence if not exists public.customer_order_number_seq;

do $$
declare
  v_max bigint;
begin
  select coalesce(max(substring(order_number from '^ORD-[0-9]{4}-([0-9]+)$')::bigint), 0)
    into v_max
  from public.orders
  where order_number ~ '^ORD-[0-9]{4}-[0-9]+$';
  perform setval(
    'public.customer_order_number_seq',
    greatest(v_max, 1),
    v_max > 0
  );
end;
$$;

-- Legacy orders required a warehouse, which prevented direct fulfilment for a
-- business that has not yet opened a warehouse. Warehouse assignment is now
-- optional; bulk-stock procurement still requires a receiving warehouse.
alter table public.orders
  alter column warehouse_id drop not null,
  add column if not exists order_date date not null default current_date,
  add column if not exists delivery_address text,
  add column if not exists notes text,
  add column if not exists updated_at timestamptz not null default now();

-- Preserve legacy values while accepting the channel vocabulary used by the
-- current BOS order composer.
alter table public.orders drop constraint if exists orders_channel_check;
alter table public.orders
  add constraint orders_channel_check check (
    channel in (
      'Institutional Contract',
      'Recurring Schedule',
      'Walk-In Retail',
      'Manual Desk',
      'Recurring Weekly',
      'Tender Supply',
      'Walk-In / Manual'
    )
  );

create table if not exists public.customer_order_lines (
  id text primary key default gen_random_uuid()::text,
  order_id text not null references public.orders(id) on delete restrict,
  line_number integer not null check (line_number > 0),
  product_id text not null references public.products(id) on delete restrict,
  product_name text not null,
  sku text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  ordered_quantity numeric(14,3) not null check (ordered_quantity > 0),
  fulfilled_quantity numeric(14,3) not null default 0
    check (fulfilled_quantity >= 0 and fulfilled_quantity <= ordered_quantity),
  unit_price_kes numeric(14,2) not null check (unit_price_kes > 0),
  line_total_kes numeric(14,2) not null check (line_total_kes > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, line_number)
);

create index if not exists customer_order_lines_order_idx
  on public.customer_order_lines (order_id, line_number);
create index if not exists customer_order_lines_product_idx
  on public.customer_order_lines (product_id, order_id);

alter table public.customer_order_lines enable row level security;
revoke all on table public.customer_order_lines from public, anon, authenticated;
grant select on table public.customer_order_lines to authenticated;

drop policy if exists customer_order_lines_select on public.customer_order_lines;
create policy customer_order_lines_select
on public.customer_order_lines for select to authenticated
using (
  (select private.has_permission('orders.view'))
  or (select private.has_permission('procurement.view'))
);

-- The parent orders table already has an orders.view policy in the legacy
-- schema. Its SELECT privilege is explicit here; writes remain RPC-only.
grant select on table public.orders to authenticated;

create or replace function private.create_customer_order(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_customer public.customers%rowtype;
  v_product public.products%rowtype;
  v_line jsonb;
  v_line_id text;
  v_order_id text;
  v_order_number text;
  v_order_status text;
  v_channel text;
  v_delivery_date date;
  v_warehouse_id text;
  v_delivery_address text;
  v_notes text;
  v_quantity numeric(14,3);
  v_unit_price numeric(14,2);
  v_scheduled_price numeric(14,2);
  v_requires_approval boolean := false;
  v_line_total numeric(14,2);
  v_total numeric(14,2) := 0;
  v_line_count integer := 0;
  v_actor_name text;
  v_actor_role text;
  v_order public.orders%rowtype;
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not private.has_permission('order.create') then
    raise exception using errcode = '42501', message = 'Missing order.create permission.';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Provide a valid customer order object.';
  end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Customer order lines must be an array.';
  end if;
  if jsonb_array_length(p_payload->'lines') = 0 then
    raise exception using errcode = '22023', message = 'A customer order must contain at least one line.';
  end if;

  select * into v_customer
  from public.customers
  where id = nullif(trim(p_payload->>'customer_id'), '')
  for share;
  if not found or v_customer.status <> 'Active' then
    raise exception using errcode = '22023', message = 'Select an active customer.';
  end if;

  v_channel := nullif(trim(p_payload->>'channel'), '');
  if v_channel is null or v_channel not in (
    'Institutional Contract', 'Recurring Schedule', 'Walk-In Retail',
    'Manual Desk', 'Recurring Weekly', 'Tender Supply', 'Walk-In / Manual'
  ) then
    raise exception using errcode = '22023', message = 'Select a valid order channel.';
  end if;

  v_order_status := coalesce(nullif(trim(p_payload->>'status'), ''), 'Confirmed');
  if v_order_status not in ('Draft', 'Pending Payment', 'Confirmed', 'On Hold') then
    raise exception using errcode = '22023', message = 'New orders may only start as Draft, Pending Payment, Confirmed or On Hold.';
  end if;

  begin
    v_delivery_date := (p_payload->>'requested_delivery_date')::date;
  exception when others then
    raise exception using errcode = '22023', message = 'Enter a valid requested delivery date.';
  end;
  if v_delivery_date is null then
    raise exception using errcode = '22023', message = 'Enter a requested delivery date.';
  end if;

  v_warehouse_id := nullif(trim(p_payload->>'warehouse_id'), '');
  if v_warehouse_id is not null and not exists (
    select 1 from public.warehouses where id = v_warehouse_id
  ) then
    raise exception using errcode = '22023', message = 'The selected warehouse does not exist.';
  end if;
  v_delivery_address := nullif(trim(p_payload->>'delivery_address'), '');
  v_notes := nullif(trim(p_payload->>'notes'), '');

  -- Validate and price every line from the canonical product catalogue.
  for v_line in select value from jsonb_array_elements(p_payload->'lines')
  loop
    if jsonb_typeof(v_line) is distinct from 'object' then
      raise exception using errcode = '22023', message = 'Each customer order line must be an object.';
    end if;
    begin
      v_quantity := (v_line->>'quantity')::numeric;
      v_unit_price := (v_line->>'unit_price_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid line quantities and selling prices.';
    end;
    if v_quantity is null or v_unit_price is null
       or v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
       or v_unit_price <= 0 or v_unit_price <> round(v_unit_price, 2) then
      raise exception using errcode = '22023', message = 'Quantities must be positive (up to 3 decimals) and prices positive (up to 2 decimals).';
    end if;

    select * into v_product
    from public.products
    where id = nullif(trim(v_line->>'product_id'), '')
    for share;
    if not found or v_product.status <> 'Active' then
      raise exception using errcode = '22023', message = 'Select an active catalogue product for every order line.';
    end if;

    v_scheduled_price := case
      when v_customer.is_institutional then v_product.institutional_price_kes
      when v_channel in ('Recurring Weekly', 'Tender Supply', 'Recurring Schedule') then v_product.wholesale_price_kes
      else v_product.retail_price_kes
    end;
    if v_unit_price < v_scheduled_price then
      v_requires_approval := true;
    end if;

    v_line_total := round(v_quantity * v_unit_price, 2);
    if v_line_total <= 0 then
      raise exception using errcode = '22023', message = 'Each order line total must be positive.';
    end if;
    v_total := v_total + v_line_total;
    v_line_count := v_line_count + 1;
  end loop;

  if v_line_count = 0 or v_total <= 0 then
    raise exception using errcode = '22023', message = 'The customer order must have a positive total.';
  end if;
  if v_requires_approval then
    v_order_status := 'On Hold';
  end if;

  v_order_id := gen_random_uuid()::text;
  v_order_number := 'ORD-' || to_char(timezone('Africa/Nairobi', now()), 'YYYY') ||
    '-' || lpad(nextval('public.customer_order_number_seq')::text, 6, '0');

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = v_actor;

  insert into public.orders (
    id, order_number, customer_id, channel, status, total_kes,
    payment_status, requested_delivery_date, warehouse_id,
    requires_approval, created_by, order_date, delivery_address, notes
  ) values (
    v_order_id, v_order_number, v_customer.id, v_channel, v_order_status,
    round(v_total, 2),
    case
      when v_customer.payment_terms = 'Prepaid / M-Pesa' then 'Pending Payment'
      else 'Invoiced (Net 30)'
    end,
    v_delivery_date, v_warehouse_id,
    v_requires_approval,
    v_actor, coalesce((p_payload->>'order_date')::date, (timezone('Africa/Nairobi', now()))::date),
    v_delivery_address, v_notes
  );

  v_line_count := 0;
  for v_line in select value from jsonb_array_elements(p_payload->'lines')
  loop
    v_line_count := v_line_count + 1;
    select * into v_product
    from public.products
    where id = nullif(trim(v_line->>'product_id'), '');

    v_quantity := (v_line->>'quantity')::numeric;
    v_unit_price := (v_line->>'unit_price_kes')::numeric;
    v_line_total := round(v_quantity * v_unit_price, 2);
    v_line_id := gen_random_uuid()::text;

    insert into public.customer_order_lines (
      id, order_id, line_number, product_id, product_name, sku, unit,
      ordered_quantity, unit_price_kes, line_total_kes
    ) values (
      v_line_id, v_order_id, v_line_count, v_product.id, v_product.name,
      v_product.sku, v_product.unit, v_quantity, v_unit_price, v_line_total
    );
  end loop;

  select * into v_order from public.orders where id = v_order_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Customer Order', v_order_id,
    'Customer order created', null,
    jsonb_build_object(
      'order', to_jsonb(v_order),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(col) order by col.line_number)
        from public.customer_order_lines col where col.order_id = v_order_id
      ), '[]'::jsonb)
    )
  );

  return jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_order_number,
    'status', v_order.status,
    'totalKes', round(v_total, 2),
    'lineCount', v_line_count,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', col.id,
        'productId', col.product_id,
        'productName', col.product_name,
        'sku', col.sku,
        'unit', col.unit,
        'quantity', col.ordered_quantity,
        'fulfilledQuantity', col.fulfilled_quantity,
        'unitPriceKes', col.unit_price_kes,
        'lineTotalKes', col.line_total_kes
      ) order by col.line_number)
      from public.customer_order_lines col
      where col.order_id = v_order_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.create_customer_order(p_payload jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.create_customer_order(p_payload); $$;

revoke all on function private.create_customer_order(jsonb) from public, anon, authenticated;
grant execute on function private.create_customer_order(jsonb) to authenticated;
revoke all on function public.create_customer_order(jsonb) from public, anon;
grant execute on function public.create_customer_order(jsonb) to authenticated;

comment on function public.create_customer_order(jsonb) is
  'Creates a customer order and immutable product/price line snapshots atomically; warehouse assignment is optional for direct fulfilment.';

-- Enforce that procurement's line-level customer-order references resolve to
-- a real order line. The FK is restrictive to preserve procurement history.
alter table public.purchase_request_lines
  add constraint purchase_request_lines_customer_order_line_fk
  foreign key (customer_order_line_id)
  references public.customer_order_lines(id)
  on delete restrict;

alter table public.purchase_order_lines
  add constraint purchase_order_lines_customer_order_line_fk
  foreign key (customer_order_line_id)
  references public.customer_order_lines(id)
  on delete restrict;

-- Patch the existing procurement workflow without replacing its approval,
-- pricing, audit, auto-issue or receipt logic. The order-line row lock makes
-- outstanding-demand validation serializable for concurrent requests.
do $migration$
declare
  v_definition text;
  v_original text;
  v_insert text := $patch$
    if v_purpose = 'Direct Customer Fulfillment' then
      select * into v_order_line
      from public.customer_order_lines
      where id = nullif(trim(v_line->>'customer_order_line_id'), '')
        and order_id = v_customer_order_id
      for update;
      if not found then
        raise exception using errcode = '22023',
          message = 'The selected customer order line does not belong to this order.';
      end if;
      if v_order_line.product_id <> v_offer.product_id
         or v_order_line.unit <> v_offer.offering_unit then
        raise exception using errcode = '22023',
          message = 'The supplier product and unit must match the selected customer order line.';
      end if;

      select coalesce(sum(prl.quantity), 0)
        into v_reserved_qty
      from public.purchase_request_lines prl
      join public.purchase_requests pr on pr.id = prl.purchase_request_id
      where prl.customer_order_line_id = v_order_line.id
        and pr.status in ('Pending Approval', 'Approved', 'Converted');

      if v_quantity > (
        v_order_line.ordered_quantity
        - v_order_line.fulfilled_quantity
        - v_reserved_qty
      ) then
        raise exception using errcode = '22023',
          message = format(
            'Requested procurement quantity exceeds remaining demand. Remaining quantity: %s %s.',
            greatest(
              v_order_line.ordered_quantity - v_order_line.fulfilled_quantity - v_reserved_qty,
              0
            ),
            v_order_line.unit
          );
      end if;
    end if;

$patch$;
begin
  v_definition := pg_get_functiondef('private.create_purchase_request(jsonb)'::regprocedure);
  v_original := v_definition;

  if position('v_order public.orders%rowtype;' in v_definition) = 0 then
    raise exception 'Could not locate create_purchase_request order declaration.';
  end if;
  if position(
    'if v_purpose = ''Direct Customer Fulfillment''
       and nullif(trim(v_line->>''customer_order_line_id''), '''') is null then',
    v_definition
  ) = 0 then
    raise exception 'Could not locate direct-fulfilment customer order-line validation.';
  end if;

  v_definition := replace(
    v_definition,
    'v_order public.orders%rowtype;',
    'v_order public.orders%rowtype;
  v_order_line public.customer_order_lines%rowtype;
  v_reserved_qty numeric(14,3) := 0;'
  );

  v_definition := replace(
    v_definition,
    'if v_purpose = ''Direct Customer Fulfillment''
       and nullif(trim(v_line->>''customer_order_line_id''), '''') is null then
      raise exception using errcode = ''22023'', message = ''Each direct-fulfilment line must reference its customer order line.'';
    end if;',
    'if v_purpose = ''Direct Customer Fulfillment''
       and nullif(trim(v_line->>''customer_order_line_id''), '''') is null then
      raise exception using errcode = ''22023'', message = ''Each direct-fulfilment line must reference its customer order line.'';
    end if;

' || v_insert
  );

  if v_definition = v_original then
    raise exception 'Customer order line validation patch made no changes.';
  end if;
  execute v_definition;
end;
$migration$;

comment on table public.customer_order_lines is
  'Normalized customer order demand with immutable catalogue and price snapshots; direct procurement references these lines.';
comment on function private.create_purchase_request(jsonb) is
  'Creates a purchase request and validates direct fulfilment against locked customer order lines and outstanding unreserved demand.';

commit;
