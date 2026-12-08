-- Phase 3B.2.1: procurement workflow hardening.
-- This migration patches the existing private implementations in-place while
-- preserving their transactional logic, audit snapshots, grants and wrappers.
-- It deliberately does not attempt customer-order-line validation: normalized
-- customer order lines are introduced in the subsequent order-persistence phase.
begin;

do $migration$
declare
  v_definition text;
  v_original text;
begin
  -- Purchase-order issuance must support both the procurement creator (for
  -- auto-approved requests) and an authorized approver (for manually approved
  -- requests). The function still validates active employment and request state.
  v_definition := pg_get_functiondef('private.issue_purchase_order(text)'::regprocedure);
  v_original := v_definition;

  if position('if not private.has_permission(''procurement.create'') then' in v_definition) = 0 then
    raise exception 'Could not locate the expected issue_purchase_order permission guard.';
  end if;

  v_definition := replace(
    v_definition,
    'if not private.has_permission(''procurement.create'') then',
    'if not (private.has_permission(''procurement.create'') or private.has_permission(''procurement.approve'') or private.has_permission(''approvals.approve'')) then'
  );
  v_definition := replace(
    v_definition,
    'Missing procurement.create permission.',
    'Missing permission to issue this purchase order.'
  );

  if v_definition = v_original then
    raise exception 'issue_purchase_order hardening did not modify the function definition.';
  end if;
  execute v_definition;

  -- Null-safe request payload, purpose and numeric validation. PostgreSQL
  -- three-valued logic must not allow JSON nulls to slip past IF conditions.
  v_definition := pg_get_functiondef('private.create_purchase_request(jsonb)'::regprocedure);
  v_original := v_definition;

  if position('if jsonb_typeof(p_payload->''lines'') <> ''array'' then' in v_definition) = 0
     or position('if v_purpose not in (''Direct Customer Fulfillment'', ''Bulk Stock Procurement'') then' in v_definition) = 0
     or position('if v_quantity <= 0 or v_quantity <> round(v_quantity, 3)' in v_definition) = 0 then
    raise exception 'Could not locate the expected create_purchase_request validation guards.';
  end if;

  v_definition := replace(
    v_definition,
    'if jsonb_typeof(p_payload->''lines'') <> ''array'' then',
    'if jsonb_typeof(p_payload->''lines'') is distinct from ''array'' then'
  );
  v_definition := replace(
    v_definition,
    'if v_purpose not in (''Direct Customer Fulfillment'', ''Bulk Stock Procurement'') then',
    'if v_purpose is null or v_purpose not in (''Direct Customer Fulfillment'', ''Bulk Stock Procurement'') then'
  );
  v_definition := replace(
    v_definition,
    'if jsonb_typeof(v_line) <> ''object'' then',
    'if jsonb_typeof(v_line) is distinct from ''object'' then'
  );
  v_definition := replace(
    v_definition,
    'if v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
       or v_unit_cost <= 0 or v_unit_cost <> round(v_unit_cost, 2) then',
    'if v_quantity is null or v_unit_cost is null
       or v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
       or v_unit_cost <= 0 or v_unit_cost <> round(v_unit_cost, 2) then'
  );

  if v_definition = v_original then
    raise exception 'create_purchase_request hardening did not modify the function definition.';
  end if;
  execute v_definition;

  -- A NULL decision must never fall through and be interpreted as a rejection.
  v_definition := pg_get_functiondef('private.decide_purchase_request(text,text,text)'::regprocedure);
  v_original := v_definition;

  if position('if p_decision not in (''Approved'', ''Rejected'') then' in v_definition) = 0 then
    raise exception 'Could not locate the expected decide_purchase_request decision guard.';
  end if;

  v_definition := replace(
    v_definition,
    'if p_decision not in (''Approved'', ''Rejected'') then',
    'if p_decision is null or p_decision not in (''Approved'', ''Rejected'') then'
  );

  if v_definition = v_original then
    raise exception 'decide_purchase_request hardening did not modify the function definition.';
  end if;
  execute v_definition;

  -- Receiving permissions are aligned across direct fulfilment and bulk-stock
  -- procurement. Central approvers may receive bulk goods when authorized to
  -- approve procurement; inventory.receive remains the dedicated permission.
  -- Also reject null/non-object JSON receipt lines and null quantities/prices.
  v_definition := pg_get_functiondef(
    'private.record_goods_receipt(text,date,text,text,text,jsonb,date)'::regprocedure
  );
  v_original := v_definition;

  if position(
    'if not (private.has_permission(''inventory.receive'') or private.has_permission(''procurement.create'') or private.has_permission(''procurement.approve'')) then',
    v_definition
  ) = 0
     or position('if jsonb_typeof(p_lines) <> ''array'' then' in v_definition) = 0
     or position('for v_line in select value from jsonb_array_elements(p_lines)
  loop
    begin
      v_qty := (v_line->>''quantity'')::numeric;',
      v_definition
     ) = 0
     or position('if v_qty <= 0 or v_qty <> round(v_qty, 3)' in v_definition) = 0 then
    raise exception 'Could not locate the expected record_goods_receipt validation guards.';
  end if;

  v_definition := replace(
    v_definition,
    'if not (private.has_permission(''inventory.receive'') or private.has_permission(''procurement.create'') or private.has_permission(''procurement.approve'')) then',
    'if not (private.has_permission(''inventory.receive'') or private.has_permission(''procurement.create'') or private.has_permission(''procurement.approve'') or private.has_permission(''approvals.approve'')) then'
  );
  v_definition := replace(
    v_definition,
    'if jsonb_typeof(p_lines) <> ''array'' then',
    'if jsonb_typeof(p_lines) is distinct from ''array'' then'
  );
  v_definition := replace(
    v_definition,
    'for v_line in select value from jsonb_array_elements(p_lines)
  loop
    begin
      v_qty := (v_line->>''quantity'')::numeric;',
    'for v_line in select value from jsonb_array_elements(p_lines)
  loop
    if jsonb_typeof(v_line) is distinct from ''object'' then
      raise exception using errcode = ''22023'', message = ''Each receipt line must be an object.'';
    end if;

    begin
      v_qty := (v_line->>''quantity'')::numeric;'
  );
  v_definition := replace(
    v_definition,
    'if v_qty <= 0 or v_qty <> round(v_qty, 3)
       or v_cost <= 0 or v_cost <> round(v_cost, 2) then',
    'if v_qty is null or v_cost is null
       or v_qty <= 0 or v_qty <> round(v_qty, 3)
       or v_cost <= 0 or v_cost <> round(v_cost, 2) then'
  );

  if v_definition = v_original then
    raise exception 'record_goods_receipt hardening did not modify the function definition.';
  end if;
  execute v_definition;
end;
$migration$;

comment on function private.issue_purchase_order(text) is
  'Issues an approved purchase order for procurement creators or authorized approvers; validates active user and request state.';
comment on function private.create_purchase_request(jsonb) is
  'Creates a validated purchase request with null-safe payload and line validation.';
comment on function private.decide_purchase_request(text,text,text) is
  'Records an explicit Approved or Rejected decision; null decisions are rejected.';
comment on function private.record_goods_receipt(text,date,text,text,text,jsonb,date) is
  'Records an idempotent receipt with aligned procurement approval permissions and strict JSON line validation.';

commit;
