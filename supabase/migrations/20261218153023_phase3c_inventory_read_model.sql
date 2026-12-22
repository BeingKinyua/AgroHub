-- Phase 3C.5: Inventory module persistent read model.
-- Entire UI now consumes these authorized, paginated database snapshots;
-- no local BOS demo arrays are consulted for business state.
begin;

create function private.get_inventory_snapshot(
 p_tab text default 'direct',
 p_warehouse_id text default null,
 p_search text default '',
 p_risk text default 'all',
 p_page integer default 1,
 p_page_size integer default 30
) returns jsonb
language plpgsql stable security definer set search_path=''
as $$
declare
 v_tab text:=coalesce(p_tab,'direct');
 v_wh text:=nullif(btrim(coalesce(p_warehouse_id,'')),'');
 v_search text:=btrim(coalesce(p_search,''));
 v_pattern text;
 v_risk text:=coalesce(p_risk,'all');
 v_page int:=coalesce(p_page,1);
 v_size int:=coalesce(p_page_size,30);
 v_offset int;
 v_today date:=timezone('Africa/Nairobi',now())::date;
 v_can_proc boolean;
 v_summary jsonb;
 v_rows jsonb:='[]'::jsonb;
 v_total bigint:=0;
 v_warehouses jsonb;
begin
 if auth.uid() is null or not private.is_active_user()
    or not private.has_permission('inventory.view') then
  raise exception using errcode='42501',message='Active inventory.view permission is required.';
 end if;
 if v_tab not in ('direct','batches','products','movements','warehouses','inbound')
   or v_risk not in ('all','at-risk','expiring','expired','unavailable')
   or v_page not between 1 and 10000 or v_size not between 1 and 50
   or length(v_search)>120 or (v_wh is not null and length(v_wh)>160) then
  raise exception using errcode='22023',message='Invalid inventory pagination or filters.';
 end if;
 v_offset:=(v_page-1)*v_size;
 v_pattern:='%'||v_search||'%';
 v_can_proc:=private.has_permission('procurement.view');

 -- Only true storage facilities are shown. Capacity % is deliberately not
 -- returned because its legacy default is synthetic, not a sensor measurement.
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',w.id,'code',w.code,'name',w.name,'status',w.status,'zoneType',w.zone_type
 ) order by w.name,w.id),'[]'::jsonb) into v_warehouses
 from (select id,code,name,status,zone_type from public.warehouses
       order by name,id limit 100) w;

 with lots as (
  select b.*,p.category,p.status product_status,p.archived_at,p.expiry_tracked,
   w.status warehouse_status,
   (w.status='Active' and p.status='Active' and p.archived_at is null
     and b.quality_status='Approved'
     and (b.expiry_date is null or b.expiry_date>=v_today)
     and (not p.expiry_tracked or b.expiry_date is not null)) eligible
  from public.stock_batches b
  join public.products p on p.id=b.product_id
  join public.warehouses w on w.id=b.warehouse_id
  where v_wh is null or b.warehouse_id=v_wh
 ), product_rollup as (
  select p.id,p.reorder_point,coalesce(sum(
    case when l.eligible then greatest(l.available_qty-l.reserved_qty,0) else 0 end
  ),0) atp
  from public.products p
  left join lots l on l.product_id=p.id
  where p.status='Active' and p.archived_at is null
  group by p.id,p.reorder_point
 )
 select jsonb_build_object(
  'availableSkus',(select count(distinct product_id) from lots
    where eligible and available_qty>reserved_qty),
  'reservedSkus',(select count(distinct product_id) from lots where reserved_qty>0),
  'lowStockSkus',(select count(*) from product_rollup where atp<reorder_point),
  'batchCount',(select count(*) from lots),
  'expiringBatches',(select count(*) from lots
    where available_qty>0 and expiry_date between v_today and v_today+7),
  'expiredBatches',(select count(*) from lots
    where available_qty>0 and expiry_date<v_today),
  'quarantinedBatches',(select count(*) from lots
    where available_qty>0 and quality_status<>'Approved'),
  'stockValueKes',(select coalesce(sum(available_qty*unit_cost_kes),0) from lots),
  'availableValueKes',(select coalesce(sum(
    case when eligible then greatest(available_qty-reserved_qty,0)*unit_cost_kes else 0 end
  ),0) from lots),
  'inboundPoCount',case when v_can_proc then (
   select count(*) from public.purchase_orders po where po.purpose='Bulk Stock Procurement'
    and po.status in ('Issued','Receiving','Partially Received')
    and (v_wh is null or po.warehouse_id=v_wh)
  ) else null end,
  'categoryValue',coalesce((
   select jsonb_agg(jsonb_build_object('category',category,'value',value) order by value desc,category)
   from (select category,sum(available_qty*unit_cost_kes) value
     from lots group by category) c
  ),'[]'::jsonb),
  'movementMix',coalesce((
   select jsonb_agg(jsonb_build_object('type',movement_type,'count',entries)
     order by movement_type)
   from (select m.movement_type,count(*) entries
     from public.stock_movements m
     join public.stock_batches b on b.id=m.batch_id
     where v_wh is null or b.warehouse_id=v_wh
     group by m.movement_type) mm
  ),'[]'::jsonb)
 ) into v_summary;

 if v_tab='batches' then
  with filtered as (
   select b.id,b.batch_number,b.product_id,b.warehouse_id,b.bin_code,
    b.available_qty,b.reserved_qty,b.unit_cost_kes,b.quality_status,
    b.received_date,b.expiry_date,b.source_goods_receipt_line_id,
    b.source_stock_batch_id,
    p.name product_name,p.sku,p.unit,p.category,p.expiry_tracked,
    w.name warehouse_name,w.code warehouse_code,w.status warehouse_status,
    (w.status='Active' and p.status='Active' and p.archived_at is null
     and b.quality_status='Approved'
     and (b.expiry_date is null or b.expiry_date>=v_today)
     and (not p.expiry_tracked or b.expiry_date is not null)) eligible
   from public.stock_batches b
   join public.products p on p.id=b.product_id
   join public.warehouses w on w.id=b.warehouse_id
   where (v_wh is null or b.warehouse_id=v_wh)
    and (v_search='' or b.batch_number ilike v_pattern or b.bin_code ilike v_pattern
      or p.name ilike v_pattern or p.sku ilike v_pattern or w.name ilike v_pattern)
  ), scoped as (
   select * from filtered f where
    v_risk='all'
    or (v_risk='expiring' and f.expiry_date between v_today and v_today+7 and f.available_qty>0)
    or (v_risk='expired' and f.expiry_date<v_today and f.available_qty>0)
    or (v_risk='unavailable' and (not f.eligible or f.available_qty=f.reserved_qty))
    or (v_risk='at-risk' and f.available_qty>0 and
      (not f.eligible or f.expiry_date<=v_today+7))
  ), paged as (
   select * from scoped order by expiry_date asc nulls last,received_date,id
   limit v_size offset v_offset
  )
  select (select count(*) from scoped),
   coalesce((select jsonb_agg(jsonb_build_object(
     'id',x.id,'batchNumber',x.batch_number,'productId',x.product_id,
     'productName',x.product_name,'sku',x.sku,'unit',x.unit,'category',x.category,
     'warehouseId',x.warehouse_id,'warehouseName',x.warehouse_name,
     'warehouseCode',x.warehouse_code,'binCode',x.bin_code,
     'physicalQty',x.available_qty,'reservedQty',x.reserved_qty,
     'atpQty',case when x.eligible then x.available_qty-x.reserved_qty else 0 end,
     'unitCostKes',x.unit_cost_kes,'qualityStatus',x.quality_status,
     'receivedDate',x.received_date,'expiryDate',x.expiry_date,
     'eligible',x.eligible,'sourceBatchId',x.source_stock_batch_id,
     'sourceReceiptLineId',x.source_goods_receipt_line_id
   ) order by x.expiry_date asc nulls last,x.received_date,x.id) from paged x),'[]'::jsonb)
  into v_total,v_rows;

 elsif v_tab='products' then
  with filtered as (
   select p.* from public.products p
   where v_search='' or p.name ilike v_pattern or p.sku ilike v_pattern
     or p.category ilike v_pattern
  ),paged as (
   select * from filtered order by (status='Active' and archived_at is null) desc,sku,id
   limit v_size offset v_offset
  ),expanded as (
   select p.*,coalesce(s.physical,0) physical,coalesce(s.reserved,0) reserved,
    coalesce(s.atp,0) atp,coalesce(s.value,0) stock_value,
    coalesce(s.batch_count,0) batch_count
   from paged p
   left join lateral (
    select sum(b.available_qty) physical,sum(b.reserved_qty) reserved,
     sum(case when w.status='Active' and p.status='Active' and p.archived_at is null
      and b.quality_status='Approved'
      and (b.expiry_date is null or b.expiry_date>=v_today)
      and (not p.expiry_tracked or b.expiry_date is not null)
      then greatest(b.available_qty-b.reserved_qty,0) else 0 end) atp,
     sum(b.available_qty*b.unit_cost_kes) value,count(*) batch_count
    from public.stock_batches b join public.warehouses w on w.id=b.warehouse_id
    where b.product_id=p.id and (v_wh is null or b.warehouse_id=v_wh)
   ) s on true
  )
  select (select count(*) from filtered),
   coalesce((select jsonb_agg(jsonb_build_object(
    'id',p.id,'sku',p.sku,'name',p.name,'category',p.category,'unit',p.unit,
    'status',p.status,'archived',p.archived_at is not null,
    'reorderPoint',p.reorder_point,'physicalQty',p.physical,'reservedQty',p.reserved,
    'atpQty',p.atp,'stockValueKes',p.stock_value,'batchCount',p.batch_count,
    'institutionalPriceKes',p.institutional_price_kes,
    'expiryTracked',p.expiry_tracked
   ) order by (p.status='Active' and p.archived_at is null) desc,p.sku,p.id)
    from expanded p),'[]'::jsonb)
  into v_total,v_rows;

 elsif v_tab='movements' then
  with filtered as (
   select m.*,b.batch_number,b.warehouse_id,
    p.name product_name,p.sku,
    fw.name from_name,tw.name to_name
   from public.stock_movements m
   join public.stock_batches b on b.id=m.batch_id
   join public.products p on p.id=m.product_id
   left join public.warehouses fw on fw.id=m.from_warehouse_id
   left join public.warehouses tw on tw.id=m.to_warehouse_id
   where (v_wh is null or b.warehouse_id=v_wh)
    and (v_search='' or p.name ilike v_pattern or p.sku ilike v_pattern
      or b.batch_number ilike v_pattern or m.reason ilike v_pattern
      or m.movement_type ilike v_pattern or m.reference_id ilike v_pattern)
  ),paged as (
   select * from filtered order by created_at desc,id desc
   limit v_size offset v_offset
  )
  select (select count(*) from filtered),
   coalesce((select jsonb_agg(jsonb_build_object(
    'id',m.id,'batchId',m.batch_id,'batchNumber',m.batch_number,
    'productName',m.product_name,'sku',m.sku,'movementType',m.movement_type,
    'quantityDelta',m.quantity_delta,'unit',m.unit,
    'fromWarehouseName',m.from_name,'toWarehouseName',m.to_name,
    'fromBinCode',m.from_bin_code,'toBinCode',m.to_bin_code,
    'referenceType',m.reference_type,'referenceId',m.reference_id,
    'transferGroupId',m.transfer_group_id,'actorName',m.actor_name,
    'reason',m.reason,'createdAt',m.created_at
   ) order by m.created_at desc,m.id desc) from paged m),'[]'::jsonb)
  into v_total,v_rows;

 elsif v_tab='warehouses' then
  with filtered as (
   select w.* from public.warehouses w
    where (v_wh is null or w.id=v_wh)
     and (v_search='' or w.code ilike v_pattern or w.name ilike v_pattern
       or w.zone_type ilike v_pattern)
  ),paged as (
   select * from filtered order by (status='Active') desc,name,id
   limit v_size offset v_offset
  ),expanded as (
   select w.*,coalesce(s.batch_count,0) batch_count,
    coalesce(s.physical_value,0) physical_value,
    coalesce(s.reserved_value,0) reserved_value,
    coalesce(s.bin_count,0) bin_count
   from paged w
   left join lateral (
    select count(*) batch_count,count(distinct b.bin_code) bin_count,
      sum(b.available_qty*b.unit_cost_kes) physical_value,
      sum(b.reserved_qty*b.unit_cost_kes) reserved_value
    from public.stock_batches b where b.warehouse_id=w.id
   ) s on true
  )
  select (select count(*) from filtered),
   coalesce((select jsonb_agg(jsonb_build_object(
    'id',w.id,'code',w.code,'name',w.name,'status',w.status,
    'zoneType',w.zone_type,'temperatureRange',w.temperature_range,
    'batchCount',w.batch_count,'binCount',w.bin_count,
    'stockValueKes',w.physical_value,'reservedValueKes',w.reserved_value
   ) order by (w.status='Active') desc,w.name,w.id) from expanded w),'[]'::jsonb)
  into v_total,v_rows;

 elsif v_tab in ('direct','inbound') and v_can_proc then
  if v_tab='direct' then
   with direct as (
    select 'Purchase Order' source_type,po.id doc_id,po.po_number doc_number,
     po.status,po.customer_order_number order_number,po.customer_order_id order_id,
     po.supplier_name,pol.product_name,pol.sku,pol.unit,
     pol.ordered_quantity requested_qty,
     coalesce((select sum(grl.received_quantity)
      from public.goods_receipt_lines grl where grl.purchase_order_line_id=pol.id),0) received_qty,
     po.expected_date,po.created_at
    from public.purchase_orders po
     join public.purchase_order_lines pol on pol.purchase_order_id=po.id
    where po.purpose='Direct Customer Fulfillment' and po.status<>'Cancelled'
    union all
    select 'Purchase Request',pr.id,pr.pr_number,pr.status,
     pr.customer_order_number,pr.customer_order_id,
     pr.supplier_name,prl.product_name,prl.sku,prl.unit,
     prl.quantity,0,pr.expected_date,pr.created_at
    from public.purchase_requests pr
     join public.purchase_request_lines prl on prl.purchase_request_id=pr.id
    where pr.purpose='Direct Customer Fulfillment'
     and pr.status in ('Pending Approval','Approved')
   ),filtered as (
    select *,greatest(requested_qty-received_qty,0) outstanding_qty
    from direct
    where v_search='' or product_name ilike v_pattern
      or sku ilike v_pattern or doc_number ilike v_pattern
      or coalesce(order_number,'') ilike v_pattern
      or supplier_name ilike v_pattern
   ),paged as (
    select * from filtered order by created_at desc,doc_id,product_name
    limit v_size offset v_offset
   )
   select (select count(*) from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
     'sourceType',d.source_type,'documentId',d.doc_id,'documentNumber',d.doc_number,
     'status',d.status,'orderId',d.order_id,'orderNumber',d.order_number,
     'supplierName',d.supplier_name,'productName',d.product_name,'sku',d.sku,
     'unit',d.unit,'requestedQty',d.requested_qty,'receivedQty',d.received_qty,
     'outstandingQty',d.outstanding_qty,'expectedDate',d.expected_date
    ) order by d.created_at desc,d.doc_id,d.product_name) from paged d),'[]'::jsonb)
   into v_total,v_rows;
  else
   with inbound as (
    select po.id doc_id,po.po_number doc_number,po.status,
     po.warehouse_id,po.warehouse_name,po.supplier_name,
     pol.product_name,pol.sku,pol.unit,pol.ordered_quantity requested_qty,
     coalesce((select sum(grl.received_quantity)
      from public.goods_receipt_lines grl where grl.purchase_order_line_id=pol.id),0) received_qty,
     po.expected_date,po.created_at
    from public.purchase_orders po
     join public.purchase_order_lines pol on pol.purchase_order_id=po.id
    where po.purpose='Bulk Stock Procurement' and po.status<>'Cancelled'
     and (v_wh is null or po.warehouse_id=v_wh)
   ),filtered as (
    select *,greatest(requested_qty-received_qty,0) outstanding_qty
    from inbound
    where v_search='' or product_name ilike v_pattern
      or sku ilike v_pattern or doc_number ilike v_pattern
      or supplier_name ilike v_pattern or warehouse_name ilike v_pattern
   ),paged as (
    select * from filtered order by created_at desc,doc_id,product_name
    limit v_size offset v_offset
   )
   select (select count(*) from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
     'documentId',d.doc_id,'documentNumber',d.doc_number,'status',d.status,
     'warehouseId',d.warehouse_id,'warehouseName',d.warehouse_name,
     'supplierName',d.supplier_name,'productName',d.product_name,'sku',d.sku,
     'unit',d.unit,'requestedQty',d.requested_qty,'receivedQty',d.received_qty,
     'outstandingQty',d.outstanding_qty,'expectedDate',d.expected_date
    ) order by d.created_at desc,d.doc_id,d.product_name) from paged d),'[]'::jsonb)
   into v_total,v_rows;
  end if;
 end if;

 return jsonb_build_object(
  'tab',v_tab,'page',v_page,'pageSize',v_size,'total',v_total,
  'items',v_rows,'warehouses',v_warehouses,'summary',v_summary,
  'capabilities',jsonb_build_object(
   'canSeeProcurement',v_can_proc,
   'canSeeOrders',private.has_permission('orders.view'),
   'canAdjust',private.has_permission('inventory.adjust'),
   'canTransfer',private.has_permission('inventory.transfer'),
   'canReceive',private.has_permission('inventory.receive'),
   'canEditProducts',private.has_permission('products.edit')
  )
 );
end;
$$;

create function public.get_inventory_snapshot(
 p_tab text default 'direct',
 p_warehouse_id text default null,
 p_search text default '',
 p_risk text default 'all',
 p_page integer default 1,
 p_page_size integer default 30
) returns jsonb
language sql stable security invoker set search_path=''
as $$
 select private.get_inventory_snapshot(
  p_tab,p_warehouse_id,p_search,p_risk,p_page,p_page_size
 );
$$;

revoke all on function private.get_inventory_snapshot(text,text,text,text,integer,integer),
 public.get_inventory_snapshot(text,text,text,text,integer,integer)
 from public,anon,authenticated;
grant execute on function private.get_inventory_snapshot(text,text,text,text,integer,integer),
 public.get_inventory_snapshot(text,text,text,text,integer,integer) to authenticated;
comment on function private.get_inventory_snapshot(text,text,text,text,integer,integer) is
 'Read-only, paginated inventory module. All metrics and items derive from persisted tables with live permission checks.';
commit;
