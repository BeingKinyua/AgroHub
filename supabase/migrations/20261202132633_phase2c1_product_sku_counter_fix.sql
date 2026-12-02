-- Avoid PL/pgSQL name resolution ambiguity between the local category code
-- and the counter table's category_code column.
create or replace function private.assign_product_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_category_code text := private.product_category_code(new.category);
  sequence_value bigint;
  sequence_text text;
begin
  insert into private.product_sku_counters as counters (category_code, last_value)
  values (v_category_code, 1)
  on conflict (category_code) do update
    set last_value = counters.last_value + 1
  returning last_value into sequence_value;

  sequence_text := sequence_value::text;
  new.sku := 'AD-' || v_category_code || '-' || lpad(
    sequence_text,
    greatest(3, length(sequence_text)),
    '0'
  );
  return new;
end;
$$;
