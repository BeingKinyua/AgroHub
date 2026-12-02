begin;

-- Repair the Phase 2C permission seed for environments where the earlier
-- finance.issue_invoice migration was already applied, then add safe deletion.
insert into public.permissions (key, module, action, description)
values
  ('finance.issue_invoice', 'Finance', 'Create', 'Issue invoices for verified deliveries'),
  ('products.delete', 'Products', 'Delete', 'Permanently remove unreferenced products')
on conflict (key) do update set
  module = excluded.module,
  action = excluded.action,
  description = excluded.description;

insert into public.role_permissions (role_id, permission_key)
values
  ('administrator', 'finance.issue_invoice'),
  ('finance_officer', 'finance.issue_invoice'),
  ('administrator', 'products.delete')
on conflict do nothing;

alter table public.products
  add column if not exists archived_at timestamptz;

-- SKU allocation uses a serialized per-category counter, not a read-max/write
-- sequence in the browser or API. Existing AD SKUs seed the counters.
create table if not exists private.product_sku_counters (
  category_code text primary key check (category_code ~ '^[A-Z0-9]{3}$'),
  last_value bigint not null check (last_value > 0)
);
alter table private.product_sku_counters enable row level security;
revoke all on table private.product_sku_counters from public, anon, authenticated;

insert into private.product_sku_counters (category_code, last_value)
select
  substring(sku from '^AD-([A-Z0-9]{3})-[0-9]+$'),
  max(substring(sku from '^AD-[A-Z0-9]{3}-([0-9]+)$')::bigint)
from public.products
where sku ~ '^AD-[A-Z0-9]{3}-[0-9]+$'
group by substring(sku from '^AD-([A-Z0-9]{3})-[0-9]+$')
on conflict (category_code) do update
set last_value = greatest(
  private.product_sku_counters.last_value,
  excluded.last_value
);

create or replace function private.product_category_code(category text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    case lower(trim(category))
      when 'fresh vegetables' then 'VEG'
      when 'vegetables' then 'VEG'
      when 'fruits & orchard' then 'FRU'
      when 'fruits' then 'FRU'
      when 'dry grains & cereals' then 'CER'
      when 'cereals & grains' then 'CER'
      when 'legumes & pulses' then 'CER'
      when 'cereals & pulses' then 'CER'
      when 'root & tubers' then 'TUB'
      when 'tubers & roots' then 'TUB'
      when 'dairy & cold chain' then 'DAI'
      when 'dairy & eggs' then 'DAI'
      when 'herbs & greens' then 'HRB'
      when 'herbs & spices' then 'HRB'
      else null
    end,
    rpad(left(regexp_replace(upper(trim(category)), '[^A-Z0-9]', '', 'g'), 3), 3, 'X')
  );
$$;

create or replace function private.assign_product_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  category_code text := private.product_category_code(new.category);
  sequence_value bigint;
  sequence_text text;
begin
  insert into private.product_sku_counters as counters (category_code, last_value)
  values (category_code, 1)
  on conflict (category_code) do update
    set last_value = counters.last_value + 1
  returning last_value into sequence_value;

  sequence_text := sequence_value::text;
  new.sku := 'AD-' || category_code || '-' || lpad(
    sequence_text,
    greatest(3, length(sequence_text)),
    '0'
  );
  return new;
end;
$$;

revoke all on function private.product_category_code(text) from public, anon, authenticated;
revoke all on function private.assign_product_sku() from public, anon, authenticated;
drop trigger if exists products_assign_sku on public.products;
create trigger products_assign_sku
before insert on public.products
for each row execute function private.assign_product_sku();

-- Immutable history is written by a narrow trigger and read only by operators
-- who can view products. Product deletion is restricted while history exists.
create table if not exists public.product_price_history (
  id bigint generated always as identity primary key,
  product_id text not null references public.products(id) on delete restrict,
  price_type text not null check (price_type in ('retail', 'online', 'wholesale', 'institutional', 'supplier_cost')),
  previous_price_kes numeric(12,2) check (previous_price_kes is null or previous_price_kes > 0),
  new_price_kes numeric(12,2) not null check (new_price_kes > 0),
  changed_by uuid references public.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  reason text
);
create index if not exists product_price_history_product_changed_at_idx
  on public.product_price_history (product_id, changed_at desc);
alter table public.product_price_history enable row level security;
revoke all on table public.product_price_history from public, anon, authenticated;
grant select on table public.product_price_history to authenticated;
drop policy if exists rbac_product_price_history_select on public.product_price_history;
create policy rbac_product_price_history_select
on public.product_price_history for select to authenticated
using ((select private.has_permission('products.view')));

create or replace function private.record_product_price_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values
      (new.id, 'retail', null, new.retail_price_kes, (select auth.uid())),
      (new.id, 'online', null, new.online_price_kes, (select auth.uid())),
      (new.id, 'wholesale', null, new.wholesale_price_kes, (select auth.uid())),
      (new.id, 'institutional', null, new.institutional_price_kes, (select auth.uid())),
      (new.id, 'supplier_cost', null, new.last_supplier_cost_kes, (select auth.uid()));
    return new;
  end if;

  if old.retail_price_kes is distinct from new.retail_price_kes then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values (new.id, 'retail', old.retail_price_kes, new.retail_price_kes, (select auth.uid()));
  end if;
  if old.online_price_kes is distinct from new.online_price_kes then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values (new.id, 'online', old.online_price_kes, new.online_price_kes, (select auth.uid()));
  end if;
  if old.wholesale_price_kes is distinct from new.wholesale_price_kes then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values (new.id, 'wholesale', old.wholesale_price_kes, new.wholesale_price_kes, (select auth.uid()));
  end if;
  if old.institutional_price_kes is distinct from new.institutional_price_kes then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values (new.id, 'institutional', old.institutional_price_kes, new.institutional_price_kes, (select auth.uid()));
  end if;
  if old.last_supplier_cost_kes is distinct from new.last_supplier_cost_kes then
    insert into public.product_price_history
      (product_id, price_type, previous_price_kes, new_price_kes, changed_by)
    values (new.id, 'supplier_cost', old.last_supplier_cost_kes, new.last_supplier_cost_kes, (select auth.uid()));
  end if;
  return new;
end;
$$;
revoke all on function private.record_product_price_history() from public, anon, authenticated;
drop trigger if exists products_record_price_history on public.products;
create trigger products_record_price_history
after insert or update of retail_price_kes, online_price_kes, wholesale_price_kes,
  institutional_price_kes, last_supplier_cost_kes
on public.products
for each row execute function private.record_product_price_history();

-- Only Administrator receives physical-delete authority. The API archives
-- products with dependents; this policy/grant is a second independent gate.
grant delete on table public.products to authenticated;
drop policy if exists rbac_products_delete on public.products;
create policy rbac_products_delete
on public.products for delete to authenticated
using ((select private.has_permission('products.delete')));

commit;
