-- Customer quotations are offers, not approved customer_agreements or orders.
create sequence if not exists public.customer_quote_number_seq;
create table public.customer_quotes (
 id uuid primary key default gen_random_uuid(),
 quote_number text not null unique,
 customer_id text not null references public.customers(id) on delete restrict,
 version integer not null default 1 check(version>0),
 description text not null default '',
 start_date date not null default (now() at time zone 'Africa/Nairobi')::date,
 valid_until date not null,
 delivery_terms text not null default '',
 payment_terms text not null default '',
 sender_name text not null default 'Agro-Deliveries Kenya',
 sender_contact text not null default '',
 recipient_name text not null,
 recipient_contact text not null default '',
 status text not null default 'Draft' check(status in ('Draft','Pending Approval','Approved','Sent','Accepted','Declined','Expired')),
 currency text not null default 'KES' check(currency='KES'),
 subtotal_kes numeric(16,2) not null check(subtotal_kes>=0),
 estimated_cost_kes numeric(16,2) not null check(estimated_cost_kes>=0),
 margin_pct numeric(9,3),
 requires_approval boolean not null default false,
 created_by uuid not null default auth.uid(),
 approved_by uuid,
 approved_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 constraint quote_valid_dates check(valid_until>=start_date)
);
create table public.customer_quote_lines (
 id uuid primary key default gen_random_uuid(),
 quote_id uuid not null references public.customer_quotes(id) on delete restrict,
 position integer not null check(position>0),
 product_id text not null references public.products(id) on delete restrict,
 product_name text not null,
 sku text not null,
 unit text not null,
 quantity numeric(14,3) not null check(quantity>0),
 unit_price_kes numeric(14,2) not null check(unit_price_kes>0),
 cost_basis_kes numeric(14,2) not null check(cost_basis_kes>=0),
 line_total_kes numeric(16,2) generated always as (round(quantity*unit_price_kes,2)) stored,
 unique(quote_id,position),
 unique(quote_id,product_id)
);
create table public.customer_quote_events (
 id bigint generated always as identity primary key,
 quote_id uuid not null references public.customer_quotes(id) on delete restrict,
 event_type text not null,
 actor_id uuid not null default auth.uid(),
 occurred_at timestamptz not null default now(),
 detail text not null default ''
);
create index customer_quote_events_quote on public.customer_quote_events(quote_id,occurred_at desc);
create index customer_quotes_customer_date_idx on public.customer_quotes(customer_id,updated_at desc);
create index customer_quote_lines_quote_idx on public.customer_quote_lines(quote_id,position);
alter table public.customer_quotes enable row level security;
alter table public.customer_quote_lines enable row level security;
alter table public.customer_quote_events enable row level security;
revoke all on public.customer_quotes,public.customer_quote_lines,public.customer_quote_events from public,anon,authenticated;
grant select on public.customer_quotes,public.customer_quote_lines,public.customer_quote_events to authenticated;
create policy customer_quotes_read on public.customer_quotes for select to authenticated
 using ((select private.has_permission('customers.view')));
create policy customer_quote_lines_read on public.customer_quote_lines for select to authenticated
 using ((select private.has_permission('customers.view')));
create policy customer_quote_events_read on public.customer_quote_events for select to authenticated
 using ((select private.has_permission('customers.view')));
-- Writes occur exclusively in guarded, atomic RPCs, never direct client updates.
create function public.create_customer_quote(p_payload jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
 v_customer public.customers%rowtype;
 v_product public.products%rowtype;
 v_line jsonb;
 v_quote uuid;
 v_number text;
 v_start date;
 v_until date;
 v_quantity numeric;
 v_price numeric;
 v_cost numeric;
 v_total numeric:=0;
 v_cost_total numeric:=0;
 v_margin numeric;
 v_count integer:=0;
 v_seen text[]:=array[]::text[];
 v_requires boolean;
 v_missing_cost boolean:=false;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
  raise exception using errcode='42501',message='Not authorized to create quotations.';
 end if;
 select * into v_customer from public.customers where id=p_payload->>'customer_id' and status='Active';
 if not found then raise exception using errcode='23514',message='Select an active customer.'; end if;
 v_start:=coalesce(nullif(p_payload->>'start_date','')::date,(now() at time zone 'Africa/Nairobi')::date);
 v_until:=nullif(p_payload->>'valid_until','')::date;
 if v_until is null or v_until<v_start then raise exception using errcode='23514',message='Valid until must be on or after the start date.'; end if;
 if jsonb_typeof(p_payload->'lines')<>'array' or jsonb_array_length(p_payload->'lines') not between 1 and 100 then
  raise exception using errcode='23514',message='Add between 1 and 100 catalog products.';
 end if;
 if length(coalesce(p_payload->>'delivery_terms',''))>1500 or length(coalesce(p_payload->>'payment_terms',''))>1500 or length(coalesce(p_payload->>'description',''))>500 then
  raise exception using errcode='23514',message='Quote text exceeds allowed length.';
 end if;
 for v_line in select value from jsonb_array_elements(p_payload->'lines') loop
  select * into v_product from public.products where id=v_line->>'product_id' and status='Active';
  if not found then raise exception using errcode='23514',message='Each item must be an active catalog product.'; end if;
  if v_product.id=any(v_seen) then raise exception using errcode='23514',message='Duplicate catalog product in quotation.'; end if;
  v_seen:=array_append(v_seen,v_product.id);
  v_quantity:=round((v_line->>'quantity')::numeric,3);
  v_price:=round((v_line->>'price')::numeric,2);
  v_cost:=coalesce(v_product.last_supplier_cost_kes,0);
  if v_cost<=0 then v_missing_cost:=true; end if;
  if v_quantity is null or v_quantity<=0 or v_quantity>1000000 or v_price is null or v_price<=0 or v_price>100000000 then
   raise exception using errcode='23514',message='Quantity and price must be positive and within limits.';
  end if;
  v_total:=v_total+round(v_quantity*v_price,2);
  v_cost_total:=v_cost_total+round(v_quantity*v_cost,2);
  v_count:=v_count+1;
 end loop;
 v_margin:=round(100*(v_total-v_cost_total)/nullif(v_total,0),3);
 v_requires:=v_margin<15 or v_missing_cost;
 v_number:='QUO-'||to_char((now() at time zone 'Africa/Nairobi'),'YYYY')||'-'||lpad(nextval('public.customer_quote_number_seq')::text,6,'0');
 insert into public.customer_quotes(quote_number,customer_id,description,start_date,valid_until,delivery_terms,payment_terms,
  sender_name,sender_contact,recipient_name,recipient_contact,subtotal_kes,estimated_cost_kes,margin_pct,requires_approval)
 values(v_number,v_customer.id,coalesce(p_payload->>'description',''),v_start,v_until,coalesce(p_payload->>'delivery_terms',''),
  coalesce(nullif(p_payload->>'payment_terms',''),v_customer.payment_terms,''),
  coalesce(nullif(p_payload->>'sender_name',''),'Agro-Deliveries Kenya'),
  coalesce(p_payload->>'sender_contact',''),v_customer.name,coalesce(p_payload->>'recipient_contact',v_customer.email,''),
  v_total,v_cost_total,v_margin,v_requires)
 returning id into v_quote;
 v_count:=0;
 for v_line in select value from jsonb_array_elements(p_payload->'lines') loop
  v_count:=v_count+1;
  select * into v_product from public.products where id=v_line->>'product_id';
  insert into public.customer_quote_lines(quote_id,position,product_id,product_name,sku,unit,quantity,unit_price_kes,cost_basis_kes)
  values(v_quote,v_count,v_product.id,v_product.name,v_product.sku,v_product.unit,round((v_line->>'quantity')::numeric,3),
   round((v_line->>'price')::numeric,2),coalesce(v_product.last_supplier_cost_kes,0));
 end loop;
 insert into public.customer_quote_events(quote_id,event_type,detail) values(v_quote,'Created','Quotation saved as draft');
 return v_quote;
end;
$$;
revoke all on function public.create_customer_quote(jsonb) from public,anon;
grant execute on function public.create_customer_quote(jsonb) to authenticated;

create function public.transition_customer_quote(p_quote_id uuid,p_status text)
returns void language plpgsql security definer set search_path='' as $$
declare v_quote public.customer_quotes%rowtype;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
  raise exception using errcode='42501',message='Quotation transition denied.';
 end if;
 select * into v_quote from public.customer_quotes where id=p_quote_id for update;
 if not found then raise exception using errcode='23514',message='Quote not found.'; end if;
 if (v_quote.status='Draft' and p_status=case when v_quote.requires_approval then 'Pending Approval' else 'Approved' end)
  or (v_quote.status='Pending Approval' and p_status='Approved')
  or (v_quote.status='Approved' and p_status='Sent')
  or (v_quote.status='Sent' and p_status in ('Accepted','Declined','Expired'))
 then
  if p_status='Approved' and v_quote.requires_approval and v_quote.created_by=auth.uid() then
   raise exception using errcode='42501',message='Quote author cannot approve risky pricing.';
  end if;
  if p_status='Sent' and v_quote.valid_until<(now() at time zone 'Africa/Nairobi')::date then
   raise exception using errcode='23514',message='Expired quotation cannot be sent.';
  end if;
  update public.customer_quotes set status=p_status,updated_at=now(),
    approved_by=case when p_status='Approved' then auth.uid() else approved_by end,
    approved_at=case when p_status='Approved' then now() else approved_at end
   where id=p_quote_id;
  insert into public.customer_quote_events(quote_id,event_type,detail)
  values(p_quote_id,p_status,'Status moved from '||v_quote.status||' to '||p_status);
 else
  raise exception using errcode='23514',message='Invalid quotation status transition.';
 end if;
end;
$$;
revoke all on function public.transition_customer_quote(uuid,text) from public,anon;
grant execute on function public.transition_customer_quote(uuid,text) to authenticated;
