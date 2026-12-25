-- Approved quote prices require an explicit customer link and are valid only over the quote date range.
-- Previous accepted/declined award states are migrated without losing historical records.
update public.customer_quotes set status='Approved' where status='Accepted';
update public.customer_quotes set status='Expired' where status='Declined';
alter table public.customer_quotes drop constraint if exists customer_quotes_status_check;
alter table public.customer_quotes add constraint customer_quotes_status_check
 check(status in ('Draft','Pending Approval','Approved','Sent','Expired'));

-- Existing legacy tender references remain unchanged until explicitly replaced.
create or replace function private.check_customer_quote_reference()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.tender_reference is not null and length(trim(new.tender_reference))>0
   and (tg_op='INSERT' or new.tender_reference is distinct from old.tender_reference)
   and not exists (
     select 1 from public.customer_quotes q where q.customer_id=new.id
       and q.quote_number=new.tender_reference and q.status in ('Approved','Sent')
   ) then
   raise exception using errcode='23514',message='Only an approved quote belonging to this customer can be linked.';
 end if;
 return new;
end;
$$;
drop trigger if exists customer_quote_reference_guard on public.customers;
create trigger customer_quote_reference_guard before insert or update of tender_reference on public.customers
for each row execute function private.check_customer_quote_reference();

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
 from public.customer_agreements a join public.customer_agreement_lines l on l.agreement_id=a.id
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
 select l.unit_price_kes,q.quote_number into v_price,v_reference
 from public.customers c join public.customer_quotes q
 on q.customer_id=c.id and q.quote_number=c.tender_reference
 join public.customer_quote_lines l on l.quote_id=q.id
 where c.id=p_customer_id and q.status in ('Approved','Sent') and l.product_id=p_product_id
 and p_delivery_date between q.start_date and q.valid_until
 limit 1;
 if found then price:=v_price;price_source:='Approved quote';price_reference:=v_reference;return next;return;end if;
 select p.institutional_price_kes into v_price from public.products p where p.id=p_product_id;
 if found then price:=v_price;price_source:='Institutional catalog';price_reference:=null;return next;end if;
end;
$$;

-- Update the existing order-line trigger to require the resolved price, including catalog fallback.
create or replace function private.enforce_customer_agreement_price()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_customer_id text;v_delivery_date date;v_expected_price numeric;v_source text;
begin
 select o.customer_id,o.requested_delivery_date into v_customer_id,v_delivery_date
 from public.orders o where o.id=new.order_id;
 select p.price,p.price_source into v_expected_price,v_source
 from private.effective_institutional_price(v_customer_id,new.product_id,v_delivery_date) p;
 if v_source is not null and new.unit_price_kes is distinct from v_expected_price then
  raise exception using errcode='23514',message='Order price differs from the authoritative institutional price.';
 end if;
 return new;
end;
$$;

-- Retire only award-specific quote transition behavior, keep document delivery.
create or replace function public.transition_customer_quote(p_quote_id uuid,p_status text)
returns void language plpgsql security definer set search_path='' as $$
declare v_quote public.customer_quotes%rowtype;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
  raise exception using errcode='42501',message='Quotation transition denied.';
 end if;
 select * into v_quote from public.customer_quotes where id=p_quote_id for update;
 if not found then raise exception using errcode='23514',message='Quote not found.';end if;
 if not ((v_quote.status='Draft' and p_status=case when v_quote.requires_approval then 'Pending Approval' else 'Approved' end)
   or (v_quote.status='Pending Approval' and p_status='Approved')) then
  raise exception using errcode='23514',message='Invalid quotation status transition.';
 end if;
 if p_status='Approved' and v_quote.requires_approval and v_quote.created_by=auth.uid() then
  raise exception using errcode='42501',message='Quote author cannot approve risky pricing.';
 end if;
 if p_status='Approved' and v_quote.valid_until<(now() at time zone 'Africa/Nairobi')::date then
  raise exception using errcode='23514',message='Expired quotation cannot become a price reference.';
 end if;
 update public.customer_quotes set status=p_status,updated_at=now(),
 approved_by=case when p_status='Approved' then auth.uid() else approved_by end,
 approved_at=case when p_status='Approved' then now() else approved_at end
 where id=p_quote_id;
 if p_status='Approved' then
  update public.customers set tender_reference=v_quote.quote_number where id=v_quote.customer_id;
 end if;
 insert into public.customer_quote_events(quote_id,event_type,detail)
 values(p_quote_id,p_status,'Status moved from '||v_quote.status||' to '||p_status);
end;
$$;
revoke all on function public.transition_customer_quote(uuid,text) from public,anon;
grant execute on function public.transition_customer_quote(uuid,text) to authenticated;

-- The source quote is never editable after approval; orders always persist their resolved unit price.

-- Expose approver names, never internal UUIDs, to authorized customer viewers.
create or replace function public.get_customer_quote_approvers()
returns table(quote_id uuid,approver_name text)
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not private.has_permission('customers.view') then
  raise exception using errcode='42501',message='Quotation reviewer lookup denied.';
 end if;
 return query select q.id,u.full_name from public.customer_quotes q
 join public.users u on u.id=q.approved_by
 where q.approved_by is not null;
end;
$$;
revoke all on function public.get_customer_quote_approvers() from public,anon;
grant execute on function public.get_customer_quote_approvers() to authenticated;
