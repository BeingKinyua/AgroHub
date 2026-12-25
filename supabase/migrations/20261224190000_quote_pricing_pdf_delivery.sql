-- Quote price resolution and immutable, private PDF/email lifecycle.
-- Contractual agreement > accepted customer quote > institutional catalogue.
-- Quotation validity is the current pricing end-date for this initial release.
alter table public.customer_quotes
 add column pdf_storage_path text,
 add column pdf_sha256 text,
 add column pdf_generated_at timestamptz,
 add column email_to text,
 add column email_provider_id text,
 add column email_sent_at timestamptz,
 add column delivery_state text not null default 'Ready'
   check (delivery_state in ('Ready','Sending','Failed','Sent')),
 add column delivery_claimed_at timestamptz,
 add column email_attempts integer not null default 0 check(email_attempts>=0),
 add column email_error text,
 add constraint quote_document_ownership check
  (pdf_storage_path is null or pdf_storage_path like id::text||'/v'||version::text||'/%'),
 add constraint quote_document_hash check (pdf_sha256 is null or pdf_sha256 ~ '^[0-9a-f]{64}$'),
 add constraint quote_document_complete check
  ((pdf_storage_path is null and pdf_sha256 is null and pdf_generated_at is null)
   or (pdf_storage_path is not null and pdf_sha256 is not null and pdf_generated_at is not null));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('customer-quote-pdfs','customer-quote-pdfs',false,5242880,array['application/pdf'])
on conflict (id) do update set public=false,file_size_limit=5242880,allowed_mime_types=array['application/pdf'];

-- Only authorized staff may download. Writes are performed by an explicitly authorized server
-- operation with the service client; no client-side upload/update grants exist.
create policy customer_quote_pdf_read on storage.objects for select to authenticated
using (bucket_id='customer-quote-pdfs' and (select private.has_permission('customers.view')));

create or replace function private.effective_institutional_price(
 p_customer_id text,p_product_id text,p_delivery_date date
)
returns table(price numeric,price_source text,price_reference text)
language plpgsql stable security definer set search_path=''
as $$
declare v_price numeric;v_reference text;v_conflicts integer;
begin
 if p_delivery_date is null or not exists(
  select 1 from public.customers c where c.id=p_customer_id and c.is_institutional
 ) then return;end if;
 select count(distinct a.tender_reference) into v_conflicts
 from public.customer_agreements a
 join public.customer_agreement_lines l on l.agreement_id=a.id
 where a.customer_id=p_customer_id and l.product_id=p_product_id
  and a.status in ('Active','Superseded')
  and p_delivery_date between a.effective_from and a.effective_to;
 if v_conflicts>1 then
  raise exception using errcode='23514',message='Conflicting approved customer agreements cover this product and date.';
 end if;
 select l.agreed_price_kes,a.tender_reference into v_price,v_reference
 from public.customer_agreements a join public.customer_agreement_lines l on l.agreement_id=a.id
 where a.customer_id=p_customer_id and l.product_id=p_product_id
 and a.status in ('Active','Superseded')
 and p_delivery_date between a.effective_from and a.effective_to
 order by a.version desc,a.approved_at desc,a.id desc limit 1;
 if found then price:=v_price;price_source:='Approved agreement';price_reference:=v_reference;return next;return;end if;
 -- A quotation is only a price authority after it was sent and the customer accepted.
 select l.unit_price_kes,q.quote_number into v_price,v_reference
 from public.customer_quotes q join public.customer_quote_lines l on l.quote_id=q.id
 where q.customer_id=p_customer_id and q.status='Accepted'
 and l.product_id=p_product_id and p_delivery_date between q.start_date and q.valid_until
 order by q.updated_at desc,q.id desc limit 1;
 if found then price:=v_price;price_source:='Accepted quote';price_reference:=v_reference;return next;return;end if;
 select p.institutional_price_kes into v_price from public.products p where p.id=p_product_id;
 if found then price:=v_price;price_source:='Institutional catalog';price_reference:=null;return next;end if;
end;
$$;
revoke all on function private.effective_institutional_price(text,text,date) from public,anon,authenticated;

create or replace function public.get_customer_order_prices(p_customer_id text,p_delivery_date date)
returns table(product_id text,unit_price_kes numeric,price_source text,price_reference text)
language plpgsql stable security definer set search_path=''
as $$
declare v_product record;v_result record;
begin
 if auth.uid() is null or not private.is_active_user() or
  not (private.has_permission('orders.view') and private.has_permission('customers.view')) then
  raise exception using errcode='42501',message='Customer order pricing access denied.';
 end if;
 if not exists(select 1 from public.customers where id=p_customer_id and status='Active' and is_institutional) then
  raise exception using errcode='23514',message='Select an active institutional customer.';
 end if;
 if p_delivery_date is null then raise exception using errcode='23514',message='Delivery date is required.';end if;
 for v_product in select id from public.products where status='Active' order by id loop
  select * into v_result from private.effective_institutional_price(p_customer_id,v_product.id,p_delivery_date);
  product_id:=v_product.id;
  unit_price_kes:=v_result.price;
  price_source:=v_result.price_source;
  price_reference:=v_result.price_reference;
  return next;
 end loop;
end;
$$;
revoke all on function public.get_customer_order_prices(text,date) from public,anon;
grant execute on function public.get_customer_order_prices(text,date) to authenticated;

-- One controlled, immutable PDF per quote version.
create function public.record_customer_quote_pdf(p_quote_id uuid,p_path text,p_sha256 text)
returns void language plpgsql security definer set search_path=''
as $$
declare v_q public.customer_quotes%rowtype;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
  raise exception using errcode='42501',message='Quote PDF persistence denied.';
 end if;
 select * into v_q from public.customer_quotes where id=p_quote_id for update;
 if not found or v_q.status not in ('Approved','Sent','Accepted') then
  raise exception using errcode='23514',message='Quote must be approved before generating a PDF.';
 end if;
 if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
  or p_path not like p_quote_id::text||'/v'||v_q.version::text||'/%'
  or p_path not like '%.pdf'
  or not exists(select 1 from storage.objects where bucket_id='customer-quote-pdfs' and name=p_path) then
  raise exception using errcode='23514',message='Invalid or missing private quote PDF.';
 end if;
 if v_q.pdf_storage_path is not null then
  if v_q.pdf_storage_path=p_path and v_q.pdf_sha256=p_sha256 then return;end if;
  raise exception using errcode='23514',message='Existing quotation PDF is immutable.';
 end if;
 update public.customer_quotes set pdf_storage_path=p_path,pdf_sha256=p_sha256,
 pdf_generated_at=now(),updated_at=now() where id=p_quote_id;
 insert into public.customer_quote_events(quote_id,event_type,detail)
 values(p_quote_id,'PDF Generated','Private immutable customer quotation saved.');
end;
$$;
revoke all on function public.record_customer_quote_pdf(uuid,text,text) from public,anon;
grant execute on function public.record_customer_quote_pdf(uuid,text,text) to authenticated;

-- Claim an outbound delivery atomically before making an external Resend API call.
create function public.claim_customer_quote_delivery(p_quote_id uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare v_q public.customer_quotes%rowtype;v_email text;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
  raise exception using errcode='42501',message='Quotation delivery permission denied.';
 end if;
 select * into v_q from public.customer_quotes where id=p_quote_id for update;
 if not found or v_q.status<>'Approved' or v_q.pdf_storage_path is null then
  raise exception using errcode='23514',message='Approve and generate the quote PDF before sending.';
 end if;
 if v_q.valid_until<(now() at time zone 'Africa/Nairobi')::date then
  raise exception using errcode='23514',message='Cannot send an expired quotation.';
 end if;
 select lower(btrim(email)) into v_email from public.customers where id=v_q.customer_id and status='Active';
 if v_email is null or v_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
  raise exception using errcode='23514',message='Customer needs a valid email address.';
 end if;
 if v_q.email_to is not null and v_q.email_to<>v_email then
  raise exception using errcode='23514',message='Customer email changed since the first delivery attempt. Contact an administrator.';
 end if;
 if v_q.delivery_state='Sending' and v_q.delivery_claimed_at>now()-interval '10 minutes' then
  raise exception using errcode='23514',message='Quote is already being sent.';
 end if;
 if v_q.delivery_state='Sent' or v_q.email_sent_at is not null then
  raise exception using errcode='23514',message='Quotation was already sent.';
 end if;
 update public.customer_quotes set delivery_state='Sending',delivery_claimed_at=now(),
 email_to=v_email,email_attempts=email_attempts+1,email_error=null,updated_at=now()
 where id=p_quote_id;
 insert into public.customer_quote_events(quote_id,event_type,detail)
 values(p_quote_id,'Send Attempt','Outbound email requested by an authorized operator.');
 return v_email;
end;
$$;
revoke all on function public.claim_customer_quote_delivery(uuid) from public,anon;
grant execute on function public.claim_customer_quote_delivery(uuid) to authenticated;

-- Service-role-only completion prevents the browser from pretending Resend delivered mail.
create function public.finish_customer_quote_delivery(p_quote_id uuid,p_provider_id text)
returns void language plpgsql security definer set search_path=''
as $$
declare v_q public.customer_quotes%rowtype;
begin
 select * into v_q from public.customer_quotes where id=p_quote_id for update;
 if not found or v_q.status<>'Approved' or v_q.delivery_state<>'Sending'
  or nullif(btrim(p_provider_id),'') is null then
  raise exception using errcode='23514',message='Invalid delivery completion.';
 end if;
 update public.customer_quotes set status='Sent',delivery_state='Sent',
 email_provider_id=p_provider_id,email_sent_at=now(),updated_at=now()
 where id=p_quote_id;
 insert into public.customer_quote_events(quote_id,event_type,detail)
 values(p_quote_id,'Sent','Resend accepted quotation email for delivery.');
end;
$$;
revoke all on function public.finish_customer_quote_delivery(uuid,text) from public,anon,authenticated;
grant execute on function public.finish_customer_quote_delivery(uuid,text) to service_role;

create function public.fail_customer_quote_delivery(p_quote_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=''
as $$
begin
 update public.customer_quotes set delivery_state='Failed',delivery_claimed_at=null,
 email_error=left(coalesce(p_reason,'Provider error'),200),updated_at=now()
 where id=p_quote_id and status='Approved' and delivery_state='Sending';
 if found then
  insert into public.customer_quote_events(quote_id,event_type,detail)
  values(p_quote_id,'Send Failed','Email provider did not confirm delivery acceptance.');
 end if;
end;
$$;
revoke all on function public.fail_customer_quote_delivery(uuid,text) from public,anon,authenticated;
grant execute on function public.fail_customer_quote_delivery(uuid,text) to service_role;

-- Functions inherited from canonical migrations; regenerated by scripts/generate-quote-migration.cjs

create or replace function public.create_customer_quote(p_payload jsonb)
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
 select * into v_customer from public.customers where id=p_payload->>'customer_id' and status='Active' and is_institutional;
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

create or replace function public.transition_customer_quote(p_quote_id uuid,p_status text)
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
  or (v_quote.status='Sent' and p_status in ('Accepted','Declined','Expired'))
 then
  if p_status='Approved' and v_quote.requires_approval and v_quote.created_by=auth.uid() then
   raise exception using errcode='42501',message='Quote author cannot approve risky pricing.';
  end if;
  if p_status='Accepted' and v_quote.valid_until<(now() at time zone 'Africa/Nairobi')::date then
   raise exception using errcode='23514',message='Expired quotation cannot be accepted.';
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

create or replace function private.create_customer_order(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_customer public.customers%rowtype;
  v_product public.products%rowtype;
  v_line jsonb;
  v_line_id text;
  v_order_id text;
  v_order_number text;
  v_order_status text;
  v_channel text;
  v_delivery_date date;
  v_warehouse_id text;
  v_delivery_address text;
  v_notes text;
  v_quantity numeric;
  v_unit_price numeric;
  v_scheduled_price numeric(14,2);
  v_requires_approval boolean := false;
  v_line_total numeric(14,2);
  v_total numeric(14,2) := 0;
  v_line_count integer := 0;
  v_actor_name text;
  v_actor_role text;
  v_order public.orders%rowtype;
begin
  if v_actor is null or not private.is_active_user() then
    raise exception using errcode = '42501', message = 'Active authentication is required.';
  end if;
  if not private.has_permission('orders.create') then
    raise exception using errcode = '42501', message = 'Missing orders.create permission.';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Provide a valid customer order object.';
  end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Customer order lines must be an array.';
  end if;
  if jsonb_array_length(p_payload->'lines') = 0 then
    raise exception using errcode = '22023', message = 'A customer order must contain at least one line.';
  end if;

  select * into v_customer
  from public.customers
  where id = nullif(trim(p_payload->>'customer_id'), '')
  for share;
  if not found or v_customer.status <> 'Active' then
    raise exception using errcode = '22023', message = 'Select an active customer.';
  end if;

  v_channel := nullif(trim(p_payload->>'channel'), '');
  if v_channel is null or v_channel not in (
    'Institutional Contract', 'Recurring Schedule', 'Walk-In Retail',
    'Manual Desk', 'Recurring Weekly', 'Tender Supply', 'Walk-In / Manual'
  ) then
    raise exception using errcode = '22023', message = 'Select a valid order channel.';
  end if;

  v_order_status := coalesce(nullif(trim(p_payload->>'status'), ''), 'Confirmed');
  if v_order_status not in ('Draft', 'Pending Payment', 'Confirmed', 'On Hold') then
    raise exception using errcode = '22023', message = 'New orders may only start as Draft, Pending Payment, Confirmed or On Hold.';
  end if;

  begin
    v_delivery_date := (p_payload->>'requested_delivery_date')::date;
  exception when others then
    raise exception using errcode = '22023', message = 'Enter a valid requested delivery date.';
  end;
  if v_delivery_date is null then
    raise exception using errcode = '22023', message = 'Enter a requested delivery date.';
  end if;

  v_warehouse_id := nullif(trim(p_payload->>'warehouse_id'), '');
  if v_warehouse_id is not null and not exists (
    select 1 from public.warehouses where id = v_warehouse_id
  ) then
    raise exception using errcode = '22023', message = 'The selected warehouse does not exist.';
  end if;
  v_delivery_address := nullif(trim(p_payload->>'delivery_address'), '');
  v_notes := nullif(trim(p_payload->>'notes'), '');

  -- Validate and price every line from the canonical product catalogue.
  for v_line in select value from jsonb_array_elements(p_payload->'lines')
  loop
    if jsonb_typeof(v_line) is distinct from 'object' then
      raise exception using errcode = '22023', message = 'Each customer order line must be an object.';
    end if;
    begin
      v_quantity := (v_line->>'quantity')::numeric;
      v_unit_price := (v_line->>'unit_price_kes')::numeric;
    exception when others then
      raise exception using errcode = '22023', message = 'Enter valid line quantities and selling prices.';
    end;
    if v_quantity is null or v_unit_price is null
       or v_quantity <= 0 or v_quantity <> round(v_quantity, 3)
       or v_unit_price <= 0 or v_unit_price <> round(v_unit_price, 2) then
      raise exception using errcode = '22023', message = 'Quantities must be positive (up to 3 decimals) and prices positive (up to 2 decimals).';
    end if;

    select * into v_product
    from public.products
    where id = nullif(trim(v_line->>'product_id'), '')
    for share;
    if not found or v_product.status <> 'Active' then
      raise exception using errcode = '22023', message = 'Select an active catalogue product for every order line.';
    end if;

    v_scheduled_price := case
      when v_customer.is_institutional then (select price from private.effective_institutional_price(v_customer.id,v_product.id,v_delivery_date))
      when v_channel in ('Recurring Weekly', 'Tender Supply', 'Recurring Schedule') then v_product.wholesale_price_kes
      else v_product.retail_price_kes
    end;
    if v_unit_price < v_scheduled_price then
      v_requires_approval := true;
    end if;

    v_line_total := round(v_quantity * v_unit_price, 2);
    if v_line_total <= 0 then
      raise exception using errcode = '22023', message = 'Each order line total must be positive.';
    end if;
    v_total := v_total + v_line_total;
    v_line_count := v_line_count + 1;
  end loop;

  if v_line_count = 0 or v_total <= 0 then
    raise exception using errcode = '22023', message = 'The customer order must have a positive total.';
  end if;
  if v_requires_approval then
    v_order_status := 'On Hold';
  end if;

  v_order_id := gen_random_uuid()::text;
  v_order_number := 'ORD-' || to_char(timezone('Africa/Nairobi', now()), 'YYYY') ||
    '-' || lpad(nextval('public.customer_order_number_seq')::text, 6, '0');

  select u.full_name, r.name into v_actor_name, v_actor_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = v_actor;

  insert into public.orders (
    id, order_number, customer_id, channel, status, total_kes,
    payment_status, requested_delivery_date, warehouse_id,
    requires_approval, created_by, order_date, delivery_address, notes
  ) values (
    v_order_id, v_order_number, v_customer.id, v_channel, v_order_status,
    round(v_total, 2),
    case
      when v_customer.payment_terms = 'Prepaid / M-Pesa' then 'Pending Payment'
      else 'Invoiced (Net 30)'
    end,
    v_delivery_date, v_warehouse_id,
    v_requires_approval,
    v_actor, coalesce((p_payload->>'order_date')::date, (timezone('Africa/Nairobi', now()))::date),
    v_delivery_address, v_notes
  );

  v_line_count := 0;
  for v_line in select value from jsonb_array_elements(p_payload->'lines')
  loop
    v_line_count := v_line_count + 1;
    select * into v_product
    from public.products
    where id = nullif(trim(v_line->>'product_id'), '');

    v_quantity := (v_line->>'quantity')::numeric;
    v_unit_price := (v_line->>'unit_price_kes')::numeric;
    v_line_total := round(v_quantity * v_unit_price, 2);
    v_line_id := gen_random_uuid()::text;

    insert into public.customer_order_lines (
      id, order_id, line_number, product_id, product_name, sku, unit,
      ordered_quantity, unit_price_kes, line_total_kes
    ) values (
      v_line_id, v_order_id, v_line_count, v_product.id, v_product.name,
      v_product.sku, v_product.unit, v_quantity, v_unit_price, v_line_total
    );
  end loop;

  select * into v_order from public.orders where id = v_order_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, entity_type, entity_id, action,
    before_state, after_state
  ) values (
    gen_random_uuid()::text, v_actor::text, coalesce(v_actor_name, 'Operator'),
    coalesce(v_actor_role, 'Unknown'), 'Customer Order', v_order_id,
    'Customer order created', null,
    jsonb_build_object(
      'order', to_jsonb(v_order),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(col) order by col.line_number)
        from public.customer_order_lines col where col.order_id = v_order_id
      ), '[]'::jsonb)
    )
  );

  return jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_order_number,
    'status', v_order.status,
    'totalKes', round(v_total, 2),
    'lineCount', v_line_count,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', col.id,
        'productId', col.product_id,
        'productName', col.product_name,
        'sku', col.sku,
        'unit', col.unit,
        'quantity', col.ordered_quantity,
        'fulfilledQuantity', col.fulfilled_quantity,
        'unitPriceKes', col.unit_price_kes,
        'lineTotalKes', col.line_total_kes
      ) order by col.line_number)
      from public.customer_order_lines col
      where col.order_id = v_order_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function private.enforce_customer_agreement_price()
returns trigger language plpgsql security definer set search_path=''
as $$
declare
 v_customer_id text;v_delivery_date date;v_expected_price numeric;v_source text;v_reference text;
begin
 select o.customer_id,o.requested_delivery_date into v_customer_id,v_delivery_date
 from public.orders o where o.id=new.order_id;
 select p.price,p.price_source,p.price_reference
 into v_expected_price,v_source,v_reference
 from private.effective_institutional_price(v_customer_id,new.product_id,v_delivery_date) p;
 if v_source in ('Approved agreement','Accepted quote')
   and new.unit_price_kes is distinct from v_expected_price then
  raise exception using errcode='23514',
   message='Order price differs from the accepted customer quotation or approved agreement.';
 end if;
 return new;
end;
$$;
