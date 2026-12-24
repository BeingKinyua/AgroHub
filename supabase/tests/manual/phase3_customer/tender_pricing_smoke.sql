-- Run only against an expendable local Supabase with fixture users.
begin;
create temp table tender_test as
 select gen_random_uuid() as agreement_id,o.id as order_id,o.customer_id,
        l.product_id,o.requested_delivery_date as requested_date
 from public.orders o join public.customer_order_lines l on l.order_id=o.id
 join public.customers c on c.id=o.customer_id
 where c.is_institutional
 limit 1;
grant select on tender_test to authenticated;
-- Temporary second-reviewer permission in the rolled-back local test only.
insert into public.role_permissions(role_id,permission_key)
select id,'customers.edit' from public.roles where name='Manager'
on conflict do nothing;
do $$
begin
 if not exists(select 1 from tender_test) then raise exception 'Missing institutional order test fixture';end if;
end $$;

insert into public.customer_agreements
(id,customer_id,tender_reference,version,effective_from,effective_to,status,document_path,document_name,created_by)
select agreement_id,customer_id,'SMOKE-TND',1,requested_date-10,requested_date+10,'Draft',
customer_id||'/'||agreement_id::text||'/smoke.pdf','smoke.pdf',
'8160267c-40eb-472b-93d4-dee5c738cac3'::uuid
from tender_test;

insert into storage.objects(bucket_id,name)
select 'customer-tenders',customer_id||'/'||agreement_id::text||'/smoke.pdf' from tender_test;

insert into public.customer_agreement_lines(agreement_id,product_id,agreed_price_kes)
select agreement_id,product_id,123.45 from tender_test;

set local role authenticated;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
do $$
begin
 perform public.approve_customer_agreement((select agreement_id from tender_test));
 raise exception 'UNAUTHORIZED: author approved own tender';
exception when insufficient_privilege then
 raise notice 'Tender self-approval denied';
end $$;

select set_config('request.jwt.claim.sub','2641856c-e01c-4107-baa2-cfb8478870f5',true);
select public.approve_customer_agreement(agreement_id) from tender_test;
do $$
begin
 if not exists(select 1 from public.customer_agreements where id=(select agreement_id from tender_test) and status='Active')
 then raise exception 'Tender was not approved';end if;
 raise notice 'Second authorized approver activated tender';
end $$;

set local role postgres;
do $$
begin
 insert into public.customer_order_lines(id,order_id,line_number,product_id,product_name,sku,unit,ordered_quantity,unit_price_kes,line_total_kes)
 select gen_random_uuid()::text,t.order_id,9999,p.id,p.name,p.sku,p.unit,1,9999,9999
 from tender_test t join public.products p on p.id=t.product_id;
 raise exception 'UNAUTHORIZED: incorrect tender unit price was accepted';
exception when check_violation then
 raise notice 'Incorrect tender price rejected by order-line trigger';
end $$;
insert into public.customer_order_lines(id,order_id,line_number,product_id,product_name,sku,unit,ordered_quantity,unit_price_kes,line_total_kes)
select gen_random_uuid()::text,t.order_id,9998,p.id,p.name,p.sku,p.unit,1,123.45,123.45
from tender_test t join public.products p on p.id=t.product_id;
rollback;
