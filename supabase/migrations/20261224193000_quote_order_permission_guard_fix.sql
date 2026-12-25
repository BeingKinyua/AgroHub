-- Corrective migration: preserve Phase 3B canonical orders.create check after quote resolver update.
do $migration$
declare v_definition text;
begin
 v_definition:=pg_get_functiondef('private.create_customer_order(jsonb)'::regprocedure);
 if position('private.has_permission(''order.create'')' in v_definition)>0 then
  v_definition:=replace(v_definition,
   'private.has_permission(''order.create'')','private.has_permission(''orders.create'')');
  v_definition:=replace(v_definition,
   'Missing order.create permission.','Missing orders.create permission.');
  execute v_definition;
 end if;
 v_definition:=pg_get_functiondef('private.create_customer_order(jsonb)'::regprocedure);
 if position('private.has_permission(''orders.create'')' in v_definition)=0
  or position('private.has_permission(''order.create'')' in v_definition)>0 then
  raise exception 'Canonical order creation permission was not restored.';
 end if;
end;
$migration$;
