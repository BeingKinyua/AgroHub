-- Phase 3A: persistent supplier master data, normalized product offerings,
-- append-only quote history, status transitions, and supplier audit records.
begin;

create sequence if not exists public.supplier_master_id_seq;

do $$
declare
  current_max bigint;
begin
  select coalesce(max(substring(id from '^SUP-([0-9]+)$')::bigint), 0)
    into current_max
  from public.suppliers
  where id ~ '^SUP-[0-9]+$';
  perform setval('public.supplier_master_id_seq', greatest(current_max, 1), current_max > 0);
end
$$;

alter table public.suppliers
  add column if not exists supplier_code text,
  add column if not exists payment_details text,
  add column if not exists suspended_reason text,
  add column if not exists archived_at timestamptz,
  add column if not exists quality_score_pct numeric(5,2) not null default 95.00,
  add column if not exists recent_price_trend text not null default 'Stable',
  add column if not exists updated_at timestamptz not null default now();

update public.suppliers
set supplier_code = 'VND-' || upper(left(regexp_replace(name, '[^A-Za-z]', '', 'g'), 3))
  || '-' || lpad(nextval('public.supplier_master_id_seq')::text, 3, '0')
where supplier_code is null;

alter table public.suppliers
  alter column supplier_code set not null;

create unique index if not exists suppliers_supplier_code_uidx
  on public.suppliers (supplier_code);

create index if not exists suppliers_status_archived_idx
  on public.suppliers (status, archived_at);

create table if not exists public.supplier_offerings (
  id uuid primary key default gen_random_uuid(),
  supplier_id text not null references public.suppliers(id) on delete restrict,
  product_id text not null references public.products(id) on delete restrict,
  product_name text not null,
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  current_cost_kes numeric(14,2) not null check (current_cost_kes > 0),
  lead_time_days integer not null check (lead_time_days >= 0),
  min_order_qty numeric(14,3) not null default 1 check (min_order_qty > 0),
  availability text not null default 'Available' check (availability in ('Available', 'Seasonal', 'Unavailable')),
  preferred_supplier boolean not null default false,
  notes text,
  is_retired boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  constraint supplier_offerings_supplier_product_uidx unique (supplier_id, product_id)
);

create index if not exists supplier_offerings_product_active_idx
  on public.supplier_offerings (product_id, is_retired);

create index if not exists supplier_offerings_supplier_active_idx
  on public.supplier_offerings (supplier_id, is_retired);

create table if not exists public.supplier_quote_history (
  id uuid primary key default gen_random_uuid(),
  supplier_offering_id uuid not null references public.supplier_offerings(id) on delete restrict,
  price_kes numeric(14,2) not null check (price_kes > 0),
  unit text not null check (unit in ('kilograms', 'pieces', 'bunches', 'dozens', 'packs', 'bags')),
  reason text,
  recorded_by uuid references auth.users(id),
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);

create index if not exists supplier_quote_history_offering_date_idx
  on public.supplier_quote_history (supplier_offering_id, recorded_at desc);

create or replace function public.set_supplier_master_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists suppliers_set_updated_at on public.suppliers;
create trigger suppliers_set_updated_at
before update on public.suppliers
for each row execute function public.set_supplier_master_updated_at();

drop trigger if exists supplier_offerings_set_updated_at on public.supplier_offerings;
create trigger supplier_offerings_set_updated_at
before update on public.supplier_offerings
for each row execute function public.set_supplier_master_updated_at();

alter table public.supplier_offerings enable row level security;
alter table public.supplier_quote_history enable row level security;

revoke all on table public.supplier_offerings, public.supplier_quote_history from anon, authenticated;
grant select on table public.supplier_offerings, public.supplier_quote_history to authenticated;
grant insert, update on table public.supplier_offerings to authenticated;

create policy supplier_offerings_select
on public.supplier_offerings for select to authenticated
using ((select private.has_permission('suppliers.view')));

create policy supplier_offerings_insert
on public.supplier_offerings for insert to authenticated
with check (
  (select private.has_permission('suppliers.create'))
  or (select private.has_permission('suppliers.edit'))
);

create policy supplier_offerings_update
on public.supplier_offerings for update to authenticated
using ((select private.has_permission('suppliers.edit')))
with check ((select private.has_permission('suppliers.edit')));

create policy supplier_quote_history_select
on public.supplier_quote_history for select to authenticated
using ((select private.has_permission('suppliers.view')));

-- History is intentionally append-only: no authenticated update/delete grants
-- or policies are created for supplier_quote_history.

create or replace function public.save_supplier_master_data(
  p_supplier_id text,
  p_supplier jsonb,
  p_offerings jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  actor_name text;
  actor_role text;
  actor_permissions boolean;
  supplier_row public.suppliers%rowtype;
  offering jsonb;
  offering_row public.supplier_offerings%rowtype;
  previous_cost numeric(14,2);
  previous_unit text;
  generated_number bigint;
  generated_id text;
  generated_code text;
  is_create boolean := coalesce(p_supplier_id, '') = '';
begin
  if actor_id is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;

  if jsonb_typeof(p_supplier) <> 'object' or jsonb_typeof(coalesce(p_offerings, '[]'::jsonb)) <> 'array' then
    raise exception using errcode = '22023', message = 'Invalid supplier payload.';
  end if;

  if is_create then
    if not private.has_permission('suppliers.create') then
      raise exception using errcode = '42501', message = 'Missing suppliers.create permission.';
    end if;
  elsif not private.has_permission('suppliers.edit') then
    raise exception using errcode = '42501', message = 'Missing suppliers.edit permission.';
  end if;

  select u.full_name, r.name
    into actor_name, actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = actor_id;

  if is_create then
    generated_number := nextval('public.supplier_master_id_seq');
    generated_id := 'SUP-' || lpad(generated_number::text, 4, '0');
    generated_code := 'VND-' || upper(left(regexp_replace(coalesce(p_supplier->>'name', ''), '[^A-Za-z]', '', 'g'), 3))
      || '-' || lpad(generated_number::text, 3, '0');

    insert into public.suppliers (
      id, supplier_code, name, category, region, contact_person, phone, email,
      lead_time_days, payment_terms, payment_details, payable_balance_kes,
      reliability_score, quality_score_pct, recent_price_trend, status
    ) values (
      generated_id, generated_code, trim(p_supplier->>'name'),
      trim(p_supplier->>'category'), trim(p_supplier->>'region'),
      trim(p_supplier->>'contactPerson'), trim(p_supplier->>'phone'),
      coalesce(p_supplier->>'email', ''), (p_supplier->>'leadTimeDays')::integer,
      trim(p_supplier->>'paymentTerms'), nullif(trim(coalesce(p_supplier->>'paymentDetails', '')), ''),
      0, 95, 95, 'Stable', 'Under Review'
    )
    returning * into supplier_row;
  else
    select * into supplier_row
    from public.suppliers
    where id = p_supplier_id
    for update;

    if not found then
      raise exception using errcode = 'P0002', message = 'Supplier not found.';
    end if;
    if supplier_row.archived_at is not null then
      raise exception using errcode = '55000', message = 'Archived suppliers cannot be edited.';
    end if;

    update public.suppliers set
      name = coalesce(nullif(trim(p_supplier->>'name'), ''), name),
      category = coalesce(nullif(trim(p_supplier->>'category'), ''), category),
      region = coalesce(nullif(trim(p_supplier->>'region'), ''), region),
      contact_person = coalesce(nullif(trim(p_supplier->>'contactPerson'), ''), contact_person),
      phone = coalesce(nullif(trim(p_supplier->>'phone'), ''), phone),
      email = coalesce(p_supplier->>'email', email),
      lead_time_days = coalesce((p_supplier->>'leadTimeDays')::integer, lead_time_days),
      payment_terms = coalesce(nullif(trim(p_supplier->>'paymentTerms'), ''), payment_terms),
      payment_details = case when p_supplier ? 'paymentDetails' then nullif(trim(coalesce(p_supplier->>'paymentDetails', '')), '') else payment_details end
    where id = p_supplier_id
    returning * into supplier_row;
  end if;

  if p_offerings is not null then
    for offering in select value from jsonb_array_elements(p_offerings)
    loop
      if nullif(offering->>'productId', '') is null
        or nullif(offering->>'unit', '') is null
        or coalesce((offering->>'currentCostKes')::numeric, 0) <= 0
        or coalesce((offering->>'minOrderQty')::numeric, 1) <= 0
        or coalesce((offering->>'leadTimeDays')::integer, supplier_row.lead_time_days) < 0 then
        raise exception using errcode = '22023', message = 'Invalid supplier product offering.';
      end if;

      if not exists (
        select 1 from public.products p
        where p.id = offering->>'productId'
          and p.unit = offering->>'unit'
          and p.status not in ('Archived', 'Discontinued')
      ) then
        raise exception using errcode = '22023', message = 'The selected product or unit is not available for sourcing.';
      end if;

      select * into offering_row
      from public.supplier_offerings
      where supplier_id = supplier_row.id and product_id = offering->>'productId'
      for update;

      previous_cost := offering_row.current_cost_kes;
      previous_unit := offering_row.unit;

      insert into public.supplier_offerings (
        supplier_id, product_id, product_name, unit, current_cost_kes,
        lead_time_days, min_order_qty, availability, preferred_supplier,
        notes, is_retired, updated_by
      ) values (
        supplier_row.id, offering->>'productId', offering->>'productName',
        offering->>'unit', (offering->>'currentCostKes')::numeric,
        coalesce((offering->>'leadTimeDays')::integer, supplier_row.lead_time_days),
        coalesce((offering->>'minOrderQty')::numeric, (offering->>'moq')::numeric, 1),
        coalesce(offering->>'availability', 'Available'),
        coalesce((offering->>'preferredSupplier')::boolean, false),
        nullif(trim(coalesce(offering->>'notes', '')), ''), false, actor_id
      )
      on conflict (supplier_id, product_id) do update set
        product_name = excluded.product_name,
        unit = excluded.unit,
        current_cost_kes = excluded.current_cost_kes,
        lead_time_days = excluded.lead_time_days,
        min_order_qty = excluded.min_order_qty,
        availability = excluded.availability,
        preferred_supplier = excluded.preferred_supplier,
        notes = excluded.notes,
        is_retired = false,
        updated_by = actor_id
      returning * into offering_row;

      if previous_cost is null or previous_cost <> offering_row.current_cost_kes or previous_unit is distinct from offering_row.unit then
        insert into public.supplier_quote_history (
          supplier_offering_id, price_kes, unit, reason, recorded_by, recorded_by_name
        ) values (
          offering_row.id, offering_row.current_cost_kes, offering_row.unit,
          nullif(trim(coalesce(offering->>'quoteReason', offering->>'priceChangeReason', '')), ''),
          actor_id, actor_name
        );
      end if;
    end loop;

    update public.supplier_offerings
    set is_retired = true, preferred_supplier = false, updated_by = actor_id
    where supplier_id = supplier_row.id
      and is_retired = false
      and not exists (
        select 1 from jsonb_array_elements(p_offerings) as submitted
        where submitted->>'productId' = supplier_offerings.product_id
      );
  end if;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, actor_id::text, coalesce(actor_name, 'Operator'),
    coalesce(actor_role, 'Unknown'), 'Supplier', supplier_row.id,
    case when is_create then 'Supplier registered' else 'Supplier master data updated' end,
    null, to_jsonb(supplier_row)
  );

  return jsonb_build_object('supplierId', supplier_row.id, 'supplierCode', supplier_row.supplier_code);
end;
$$;

create or replace function public.transition_supplier_master_data(
  p_supplier_id text,
  p_status text default null,
  p_reason text default null,
  p_archived boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  actor_name text;
  actor_role text;
  supplier_row public.suppliers%rowtype;
  before_value jsonb;
  action_value text;
begin
  if actor_id is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;

  select * into supplier_row from public.suppliers where id = p_supplier_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'Supplier not found.'; end if;
  before_value := to_jsonb(supplier_row);

  if p_archived is not null then
    if not private.has_permission('suppliers.edit') then
      raise exception using errcode = '42501', message = 'Missing suppliers.edit permission.';
    end if;
    update public.suppliers set archived_at = case when p_archived then now() else null end
    where id = p_supplier_id returning * into supplier_row;
    action_value := case when p_archived then 'Supplier archived' else 'Supplier restored' end;
  else
    if p_status not in ('Active', 'Suspended') then
      raise exception using errcode = '22023', message = 'Invalid supplier status transition.';
    end if;
    if p_status = 'Active' and not (
      private.has_permission('suppliers.approve') or private.has_permission('suppliers.suspend')
      or private.has_permission('suppliers.edit') or private.has_permission('procurement.approve')
      or private.has_permission('approvals.approve')
    ) then
      raise exception using errcode = '42501', message = 'Missing supplier approval or reactivation permission.';
    end if;
    if p_status = 'Suspended' and not (
      private.has_permission('suppliers.suspend') or private.has_permission('suppliers.edit')
      or private.has_permission('procurement.approve') or private.has_permission('approvals.approve')
    ) then
      raise exception using errcode = '42501', message = 'Missing supplier suspension permission.';
    end if;
    update public.suppliers set
      status = p_status,
      suspended_reason = case when p_status = 'Suspended' then nullif(trim(coalesce(p_reason, '')), '') else null end
    where id = p_supplier_id returning * into supplier_row;
    action_value := case when p_status = 'Active' then 'Supplier activated or reinstated' else 'Supplier suspended' end;
  end if;

  select u.full_name, r.name into actor_name, actor_role
  from public.users u join public.roles r on r.id = u.role_id
  where u.id = actor_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, actor_id::text, coalesce(actor_name, 'Operator'),
    coalesce(actor_role, 'Unknown'), 'Supplier', supplier_row.id, action_value,
    before_value, to_jsonb(supplier_row)
  );

  return jsonb_build_object('supplierId', supplier_row.id, 'supplierCode', supplier_row.supplier_code);
end;
$$;

revoke all on function public.save_supplier_master_data(text, jsonb, jsonb) from public, anon;
revoke all on function public.transition_supplier_master_data(text, text, text, boolean) from public, anon;
grant execute on function public.save_supplier_master_data(text, jsonb, jsonb) to authenticated;
grant execute on function public.transition_supplier_master_data(text, text, text, boolean) to authenticated;

commit;
