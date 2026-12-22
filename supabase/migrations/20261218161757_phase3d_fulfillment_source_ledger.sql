-- Phase 3D.0-3D.2: persisted fulfilment attribution and demand correction.
-- A picked batch or directly received supplier lot becomes one immutable source
-- of goods. This table is never a second physical-inventory ledger.
begin;
create table public.fulfillment_sources (
 id uuid primary key default gen_random_uuid(),
 order_id text not null references public.orders(id) on delete restrict,
 order_line_id text not null references public.customer_order_lines(id) on delete restrict,
 product_id text not null references public.products(id) on delete restrict,
 source_type text not null check(source_type in ('Warehouse Pick','Direct Supplier Collection')),
 source_record_id uuid not null,
 batch_id text references public.stock_batches(id) on delete restrict,
 purchase_order_line_id uuid references public.purchase_order_lines(id) on delete restrict,
 source_qty numeric(14,3) not null check(source_qty>0),
 created_at timestamptz not null default now(),
 unique(source_type,source_record_id),
 check ((source_type='Warehouse Pick' and batch_id is not null and purchase_order_line_id is null)
 or (source_type='Direct Supplier Collection' and batch_id is null and purchase_order_line_id is not null))
);
create index fulfillment_sources_order_line_idx on public.fulfillment_sources(order_line_id,id);
create index fulfillment_sources_order_idx on public.fulfillment_sources(order_id);
alter table public.fulfillment_sources enable row level security;
revoke all on public.fulfillment_sources from public,anon,authenticated;
grant select on public.fulfillment_sources to authenticated;
create policy fulfillment_sources_read on public.fulfillment_sources
 for select to authenticated using ((select private.has_permission('fulfillment.view')));
comment on table public.fulfillment_sources is
 'Immutable attribution per picked warehouse lot or collected direct-supplier lot. No warehouse stock posted for direct procurement.';

-- The existing picking and direct receiving RPCs do not need to be rewritten:
-- trigger capture is part of their existing physical/posting transaction.
create function private.capture_warehouse_pick_source()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_line text;v_order text;v_product text;
begin
 select pr.order_line_id,l.order_id,l.product_id into v_line,v_order,v_product
 from public.stock_picking_requests pr
 join public.customer_order_lines l on l.id=pr.order_line_id
 where pr.id=new.picking_request_id;
 if v_line is null then raise exception 'Picked fulfilment source has no order line'; end if;
 insert into public.fulfillment_sources(
  order_id,order_line_id,product_id,source_type,source_record_id,batch_id,source_qty
 ) values(v_order,v_line,v_product,'Warehouse Pick',new.id,new.batch_id,new.picked_qty);
 return new;
end;$$;
create trigger capture_fulfillment_pick after insert on public.stock_picking_lines
 for each row execute function private.capture_warehouse_pick_source();

create function private.capture_direct_receipt_source()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_line text;v_order text;v_product text;
begin
 select pol.customer_order_line_id,po.customer_order_id,pol.product_id
 into v_line,v_order,v_product from public.purchase_order_lines pol
 join public.purchase_orders po on po.id=pol.purchase_order_id
 where pol.id=new.purchase_order_line_id and po.purpose='Direct Customer Fulfillment'
  and po.status<>'Cancelled';
 if v_line is null then return new; end if;
 if not exists (
  select 1 from public.customer_order_lines l
  where l.id=v_line and l.order_id=v_order and l.product_id=v_product
 ) then raise exception 'Direct supplier collection must match the customer order'; end if;
 insert into public.fulfillment_sources(
  order_id,order_line_id,product_id,source_type,source_record_id,purchase_order_line_id,source_qty
 ) values(v_order,v_line,v_product,'Direct Supplier Collection',new.id,new.purchase_order_line_id,
 new.received_quantity);
 return new;
end;$$;
create trigger capture_fulfillment_direct after insert on public.goods_receipt_lines
 for each row execute function private.capture_direct_receipt_source();

-- Existing locally persisted records are backfilled once; unique provenance
-- prevents a migration or retry from duplicating a physical source.
insert into public.fulfillment_sources(
 order_id,order_line_id,product_id,source_type,source_record_id,batch_id,source_qty
)
select l.order_id,l.id,l.product_id,'Warehouse Pick',pl.id,pl.batch_id,pl.picked_qty
from public.stock_picking_lines pl
join public.stock_picking_requests pr on pr.id=pl.picking_request_id
join public.customer_order_lines l on l.id=pr.order_line_id
on conflict(source_type,source_record_id) do nothing;
insert into public.fulfillment_sources(
 order_id,order_line_id,product_id,source_type,source_record_id,purchase_order_line_id,source_qty
)
select l.order_id,l.id,l.product_id,'Direct Supplier Collection',grl.id,grl.purchase_order_line_id,
 grl.received_quantity
from public.goods_receipt_lines grl
join public.purchase_order_lines pol on pol.id=grl.purchase_order_line_id
join public.purchase_orders po on po.id=pol.purchase_order_id
join public.customer_order_lines l on l.id=pol.customer_order_line_id
where po.purpose='Direct Customer Fulfillment'
on conflict(source_type,source_record_id) do nothing;

-- Follow-up migrations create delivery dispatch lines, verified PODs and
-- receipts. Demand adjustment is installed alongside those structures.
commit;
