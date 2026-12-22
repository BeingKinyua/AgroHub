-- Phase 3D.2 UI integration: idempotent direct procurement and receipt
-- orchestration. Reuses all existing 3B minimum-order, supplier eligibility,
-- approval, invoice consolidation and receipt-validation rules.
begin;
alter table public.fulfillment_operation_requests
 drop constraint fulfillment_operation_requests_action_check;
alter table public.fulfillment_operation_requests
 add constraint fulfillment_operation_requests_action_check check(action in (
 'register_driver','register_vehicle','create_order','pack','schedule',
 'dispatch','record_pod','verify_pod','create_direct_pr','receive_direct_goods'
 ));
create function private.fulfillment_sourcing(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
 v_actor uuid:=auth.uid();
 v_action text;
 v_key text;
 v_norm jsonb;
 v_previous public.fulfillment_operation_requests%rowtype;
 v_result jsonb;
 v_actor_name text;
 v_actor_role text;
 v_po public.purchase_orders%rowtype;
begin
 if v_actor is null or not private.is_active_user() then
  raise exception using errcode='42501',message='Active authenticated employee required.';
 end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='Source request must be a JSON object.';
 end if;
 v_action:=p_payload->>'action';
 if v_action not in ('create_direct_pr','receive_direct_goods') or v_action is null then
  raise exception using errcode='22023',message='Unsupported source action.';
 end if;
 if not private.has_permission(case when v_action='create_direct_pr'
  then 'procurement.create' else 'inventory.receive' end) then
  raise exception using errcode='42501',message='Direct sourcing permission denied.';
 end if;
 v_key:=nullif(btrim(p_payload->>'idempotencyKey'),'');
 if jsonb_typeof(p_payload->'idempotencyKey') is distinct from 'string'
  or v_key is null or length(v_key)>160 then
  raise exception using errcode='22023',message='A unique idempotencyKey is required.';
 end if;
 v_norm:=p_payload-'idempotencyKey';
 perform pg_advisory_xact_lock(hashtextextended('fulfillment-command:'||
  v_actor::text||':'||v_key,0));
 select * into v_previous from public.fulfillment_operation_requests
 where actor_id=v_actor and idempotency_key=v_key;
 if found then
  if v_previous.request_payload is distinct from v_norm then
   raise exception using errcode='23505',message='Idempotency key belongs to a different request.';
  end if;
  return v_previous.response_payload||jsonb_build_object('replayed',true);
 end if;
 select u.full_name,r.name into v_actor_name,v_actor_role
 from public.users u join public.roles r on r.id=u.role_id where u.id=v_actor;
 if v_actor_name is null then
  raise exception using errcode='42501',message='Employee profile not found.';
 end if;
 if v_action='create_direct_pr' then
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or
    jsonb_array_length(p_payload->'lines') not between 1 and 100 then
   raise exception using errcode='22023',message='1-100 direct supplier lines required.';
  end if;
  v_result:=private.create_purchase_request(jsonb_build_object(
   'purpose','Direct Customer Fulfillment',
   'customer_order_id',p_payload->>'orderId',
   'supplier_id',p_payload->>'supplierId',
   'expected_date',p_payload->>'expectedDate',
   'lines',p_payload->'lines'
  ));
 elsif v_action='receive_direct_goods' then
  select * into v_po from public.purchase_orders
   where id=p_payload->>'purchaseOrderId' for update;
  if not found then
   raise exception using errcode='P0002',message='Purchase order not found.';
  end if;
  if v_po.purpose<>'Direct Customer Fulfillment' then
   raise exception using errcode='23514',message='Only direct customer goods may use this receipt action.';
  end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or
   jsonb_array_length(p_payload->'lines') not between 1 and 100 then
   raise exception using errcode='22023',message='1-100 received supplier lines required.';
  end if;
  v_result:=private.record_goods_receipt(
   v_po.id,
   (p_payload->>'receiptDate')::date,
   p_payload->>'receiptRef',
   p_payload->>'supplierInvoiceRef',
   md5(v_actor::text||':'||v_key),
   p_payload->'lines',
   nullif(p_payload->>'dueDate','')::date
  );
 end if;
 insert into public.fulfillment_operation_requests(
   actor_id,idempotency_key,action,request_payload,response_payload
 ) values(v_actor,v_key,v_action,v_norm,v_result);
 insert into public.audit_logs(
  id,actor_id,actor_name,actor_role,entity_type,entity_id,action,
  before_state,after_state
 ) values(gen_random_uuid()::text,v_actor::text,v_actor_name,v_actor_role,
  'Fulfillment Sourcing',coalesce(v_result->>'purchaseRequestId',
   v_result->>'receiptId',v_key),v_action,
  jsonb_build_object('idempotencyKey',v_key),v_result);
 return v_result||jsonb_build_object('replayed',false);
end;$$;

create function public.fulfillment_sourcing(p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select private.fulfillment_sourcing(p_payload);$$;
revoke all on function private.fulfillment_sourcing(jsonb),
 public.fulfillment_sourcing(jsonb) from public,anon,authenticated;
grant execute on function private.fulfillment_sourcing(jsonb),
 public.fulfillment_sourcing(jsonb) to authenticated;
commit;
