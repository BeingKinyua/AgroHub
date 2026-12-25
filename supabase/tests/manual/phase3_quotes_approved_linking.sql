\set ON_ERROR_STOP on
\echo 'AgroHub approved quote pricing integration (transactional local smoke).'
begin;
-- Local fixture grants and policy only; all rolled back at end.
grant update on public.customer_order_lines to authenticated;
create policy quote_smoke_price_update on public.customer_order_lines for update to authenticated using (true) with check (true);
insert into public.role_permissions(role_id,permission_key)
select role_id,'customers.edit' from public.users where id='2641856c-e01c-4107-baa2-cfb8478870f5'
on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claim.sub','2641856c-e01c-4107-baa2-cfb8478870f5',true);
create temp table quote_fixture(id uuid) on commit drop;
insert into quote_fixture(id)
select public.create_customer_quote(
 jsonb_build_object('customer_id','CUS-201','start_date','2026-12-25','valid_until','2027-01-15',
 'description','ROLLBACK ONLY - approved quote price reference',
 'lines',jsonb_build_array(jsonb_build_object(
 'product_id','PRD-1e865fb1-da02-4c1a-ad6f-3b27c5f93836','quantity',10,'price',3.10)))
);
do $$
declare q uuid;status text;ref text;source text;price numeric;
begin
 select id into q from quote_fixture;
 select quotes.status into status from public.customer_quotes quotes where quotes.id=q;
 if status<>'Draft' then raise exception 'FAIL quote creation did not start Draft';end if;
 select price_source,unit_price_kes into source,price
 from public.get_customer_order_prices('CUS-201','2026-12-29')
 where product_id='PRD-1e865fb1-da02-4c1a-ad6f-3b27c5f93836';
 if source<>'Institutional catalog' or price<>5 then
 raise exception 'FAIL draft quote should not apply (% %)',source,price;end if;
 raise notice 'PASS Draft not used for institutional pricing';
 perform public.transition_customer_quote(q,'Pending Approval');
 begin
  perform public.transition_customer_quote(q,'Approved');
  raise exception 'FAIL creator self approved risky quote';
 exception when insufficient_privilege then
  raise notice 'PASS independent approval required for risky margins';
 end;
end;
$$;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
select public.transition_customer_quote(id,'Approved') from quote_fixture;
do $$
declare q uuid;ref text;source text;price numeric;result jsonb;line record;
begin
 select id into q from quote_fixture;
 select tender_reference into ref from public.customers where id='CUS-201';
 if ref is distinct from (select quote_number from public.customer_quotes where id=q) then
  raise exception 'FAIL approved quote not linked to institutional customer';end if;
 select price_source,unit_price_kes into source,price
 from public.get_customer_order_prices('CUS-201','2026-12-29')
 where product_id='PRD-1e865fb1-da02-4c1a-ad6f-3b27c5f93836';
 if source<>'Approved quote' or price<>3.10 then
  raise exception 'FAIL price resolver source % price %',source,price;end if;
 raise notice 'PASS approved quote linked and price resolved';
 result:=public.create_customer_order(jsonb_build_object(
  'customer_id','CUS-201','channel','Institutional Contract','status','Confirmed',
  'requested_delivery_date','2026-12-29','delivery_address','QA local test',
  'lines',jsonb_build_array(jsonb_build_object(
   'product_id','PRD-1e865fb1-da02-4c1a-ad6f-3b27c5f93836','quantity',10,'unit_price_kes',3.10))
 ));
 select * into line from public.customer_order_lines
 where order_id=result->>'orderId' limit 1;
 if line.price_source<>'Approved quote' or line.source_quote_id<>q or line.price_reference<>ref then
  raise exception 'FAIL order price provenance not persisted';end if;
 raise notice 'PASS immutable order-line price source and quote reference snapshots';
 begin
  update public.customer_order_lines set unit_price_kes=99 where id=line.id;
  raise exception 'FAIL historical order line price mutated';
 exception when check_violation then
  raise notice 'PASS historical price cannot be overwritten';
 end;
 begin
  update public.customers set tender_reference='QUO-INVALID' where id='CUS-201';
  raise exception 'FAIL invalid quote reference linked';
 exception when check_violation then
  raise notice 'PASS only approved same-customer quote can be linked';
 end;
 update public.customers set tender_reference=null where id='CUS-201';
 select price_source,unit_price_kes into source,price from public.get_customer_order_prices('CUS-201','2026-12-29')
 where product_id='PRD-1e865fb1-da02-4c1a-ad6f-3b27c5f93836';
 if source<>'Institutional catalog' or price<>5 then
 raise exception 'FAIL unlinked quote did not revert to institutional fallback';end if;
 raise notice 'PASS institutional fallback when quote unlinked';
end;
$$;
rollback;
\echo 'PASS: quote-to-order approval integration rolled back all fixtures.'
