-- Immutable provenance of each new institutional order line's authoritative price.
alter table public.customer_order_lines
 add column if not exists price_source text not null default 'Legacy',
 add column if not exists price_reference text,
 add column if not exists priced_at timestamptz not null default now(),
 add column if not exists source_quote_id uuid references public.customer_quotes(id) on delete restrict,
 add column if not exists source_quote_line_id uuid references public.customer_quote_lines(id) on delete restrict,
 add column if not exists source_agreement_id uuid references public.customer_agreements(id) on delete restrict;

create or replace function private.enforce_customer_agreement_price()
returns trigger language plpgsql security definer set search_path=''
as $$
declare
 v_customer_id text;v_delivery_date date;v_expected_price numeric;v_source text;v_ref text;
begin
 select o.customer_id,o.requested_delivery_date into v_customer_id,v_delivery_date
 from public.orders o where o.id=new.order_id;
 select p.price,p.price_source,p.price_reference into v_expected_price,v_source,v_ref
 from private.effective_institutional_price(v_customer_id,new.product_id,v_delivery_date) p;
 if v_source is not null then
  if new.unit_price_kes is distinct from v_expected_price then
   raise exception using errcode='23514',message='Order price differs from the authoritative institutional price.';
  end if;
  new.price_source:=v_source;
  new.price_reference:=v_ref;
  new.priced_at:=now();
  if v_source='Approved quote' then
   select q.id,l.id into new.source_quote_id,new.source_quote_line_id
   from public.customer_quotes q join public.customer_quote_lines l on l.quote_id=q.id
   where q.customer_id=v_customer_id and q.quote_number=v_ref and l.product_id=new.product_id
   limit 1;
  elsif v_source='Approved agreement' then
   select a.id into new.source_agreement_id
   from public.customer_agreements a join public.customer_agreement_lines l on l.agreement_id=a.id
   where a.customer_id=v_customer_id and a.tender_reference=v_ref and l.product_id=new.product_id
    and v_delivery_date between a.effective_from and a.effective_to
   order by a.version desc limit 1;
  end if;
 end if;
 return new;
end;
$$;

create or replace function private.reject_order_line_price_rewrite()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 if new.unit_price_kes is distinct from old.unit_price_kes
   or new.price_source is distinct from old.price_source
   or new.price_reference is distinct from old.price_reference
   or new.source_quote_id is distinct from old.source_quote_id
   or new.source_quote_line_id is distinct from old.source_quote_line_id
   or new.source_agreement_id is distinct from old.source_agreement_id
   or new.priced_at is distinct from old.priced_at then
  raise exception using errcode='23514',message='Recorded order-line price and provenance are immutable.';
 end if;
 return new;
end;
$$;
drop trigger if exists reject_order_line_price_rewrite on public.customer_order_lines;
create trigger reject_order_line_price_rewrite
 before update on public.customer_order_lines
 for each row execute function private.reject_order_line_price_rewrite();
