-- Phase 3 customer master, commercial agreements and activity.
-- Private records: customers.view / customers.edit and existing RBAC only.
-- Approved prices remain immutable; confirmed order prices are never rewritten.

alter table public.customers
  add column if not exists updated_at timestamptz not null default now();

create table public.customer_agreements (
  id uuid primary key default gen_random_uuid(),
  customer_id text not null references public.customers(id) on delete restrict,
  tender_reference text not null,
  version integer not null check (version > 0),
  effective_from date not null,
  effective_to date not null,
  status text not null default 'Draft' check (status in ('Draft','Active','Superseded','Rejected')),
  document_path text,
  document_name text,
  notes text not null default '',
  created_by uuid not null default auth.uid(),
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  constraint agreement_dates check (effective_to >= effective_from),
  constraint agreement_document_ownership check (document_path is null or document_path like customer_id||'/'||id::text||'/%'),
  unique (customer_id,tender_reference,version),
  constraint approved_artifact check (status not in ('Active','Superseded') or (approved_by is not null and approved_at is not null and document_path is not null))
);
create index customer_agreements_customer on public.customer_agreements(customer_id, created_at desc);
create unique index customer_agreements_one_active on public.customer_agreements(customer_id,tender_reference) where status='Active';

create table public.customer_agreement_lines (
  id uuid primary key default gen_random_uuid(),
  agreement_id uuid not null references public.customer_agreements(id) on delete cascade,
  product_id text not null references public.products(id) on delete restrict,
  agreed_price_kes numeric(14,2) not null check (agreed_price_kes > 0),
  unique (agreement_id,product_id)
);
create index customer_agreement_lines_agreement on public.customer_agreement_lines(agreement_id);

create table public.customer_touchpoints (
  id uuid primary key default gen_random_uuid(),
  customer_id text not null references public.customers(id) on delete restrict,
  channel text not null check (channel in ('Call','Email','Visit','Meeting','Other')),
  note text not null check (length(btrim(note)) between 3 and 2000),
  follow_up_at timestamptz,
  recorded_by uuid not null default auth.uid(),
  recorded_at timestamptz not null default now()
);
create index customer_touchpoints_customer on public.customer_touchpoints(customer_id,recorded_at desc);

alter table public.customer_agreements enable row level security;
alter table public.customer_agreement_lines enable row level security;
alter table public.customer_touchpoints enable row level security;
revoke all on public.customer_agreements,public.customer_agreement_lines,public.customer_touchpoints from public,anon,authenticated;
grant select,insert,update on public.customer_agreements to authenticated;
grant select,insert,update,delete on public.customer_agreement_lines to authenticated;
grant select,insert on public.customer_touchpoints to authenticated;

create policy customer_agreements_read on public.customer_agreements for select to authenticated
using ((select private.has_permission('customers.view')));
create policy customer_agreements_create on public.customer_agreements for insert to authenticated
with check (
 (select private.has_permission('customers.edit'))
 and status='Draft' and approved_at is null and approved_by is null
 and created_by=(select auth.uid())
 and exists (select 1 from public.customers c where c.id=customer_id and c.is_institutional)
);
create policy customer_agreements_draft_update on public.customer_agreements for update to authenticated
using (status='Draft' and (select private.has_permission('customers.edit')))
with check (status='Draft' and approved_by is null and approved_at is null and (select private.has_permission('customers.edit')));
create policy customer_lines_read on public.customer_agreement_lines for select to authenticated
using ((select private.has_permission('customers.view')));
create policy customer_lines_insert on public.customer_agreement_lines for insert to authenticated
with check ((select private.has_permission('customers.edit')) and exists (
 select 1 from public.customer_agreements a where a.id=agreement_id and a.status='Draft'
));
create policy customer_lines_update on public.customer_agreement_lines for update to authenticated
using ((select private.has_permission('customers.edit')) and exists (
 select 1 from public.customer_agreements a where a.id=agreement_id and a.status='Draft'
))
with check ((select private.has_permission('customers.edit')) and exists (
 select 1 from public.customer_agreements a where a.id=agreement_id and a.status='Draft'
));
create policy customer_lines_delete on public.customer_agreement_lines for delete to authenticated
using ((select private.has_permission('customers.edit')) and exists (
 select 1 from public.customer_agreements a where a.id=agreement_id and a.status='Draft'
));
create policy customer_touchpoints_read on public.customer_touchpoints for select to authenticated
using ((select private.has_permission('customers.view')));
create policy customer_touchpoints_insert on public.customer_touchpoints for insert to authenticated
with check ((select private.has_permission('customers.edit')) and recorded_by = (select auth.uid()));

-- Private object namespace for tender PDF evidence, not the legacy metadata-only docs.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('customer-tenders','customer-tenders',false,10485760,array['application/pdf'])
on conflict (id) do nothing;
create policy customer_tender_storage_read on storage.objects for select to authenticated
using (bucket_id='customer-tenders' and (select private.has_permission('customers.view')));
create policy customer_tender_storage_insert on storage.objects for insert to authenticated
with check (bucket_id='customer-tenders' and (select private.has_permission('customers.edit'))
  and exists (select 1 from public.customer_agreements a where a.status='Draft'
   and a.customer_id=split_part(name,'/',1) and a.id::text=split_part(name,'/',2)));

-- Approval must be a single guarded operation. The approved agreement/document
-- is immutable via RLS; older version is superseded, never deleted.
create or replace function public.approve_customer_agreement(p_agreement_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_a public.customer_agreements%rowtype;
begin
 if auth.uid() is null or not private.has_permission('customers.edit') then
   raise exception using errcode='42501',message='Customer agreement approval denied.';
 end if;
 select * into v_a from public.customer_agreements where id=p_agreement_id for update;
 if not found or v_a.status <> 'Draft' then
   raise exception using errcode='23514',message='Only draft agreements may be approved.';
 end if;
 if v_a.created_by=auth.uid() then
   raise exception using errcode='42501',message='Agreement author cannot approve their own tender.';
 end if;
 if v_a.document_path is null or not exists
    (select 1 from storage.objects where bucket_id='customer-tenders' and name=v_a.document_path) or not exists
    (select 1 from public.customer_agreement_lines where agreement_id=p_agreement_id) then
   raise exception using errcode='23514',message='A tender document and at least one product price are required.';
 end if;
 perform 1 from public.customers where id=v_a.customer_id and is_institutional and status<>'Archived' for update;
 if not found then raise exception using errcode='23514',message='Tender customer must be an institution.';end if;
 if exists (select 1 from public.customer_agreements
   where customer_id=v_a.customer_id and tender_reference=v_a.tender_reference
   and status='Active' and version >= v_a.version) then
   raise exception using errcode='23514',message='Agreement version must supersede a lower version.';
 end if;
 update public.customer_agreements set status='Superseded'
 where customer_id=v_a.customer_id and tender_reference=v_a.tender_reference and status='Active';
 update public.customer_agreements
 set status='Active',approved_by=auth.uid(),approved_at=now()
 where id=v_a.id;
end;
$$;
revoke all on function public.approve_customer_agreement(uuid) from public,anon;
grant execute on function public.approve_customer_agreement(uuid) to authenticated;

-- Enforce the agreed price at order creation for products covered by an
-- active customer agreement. Existing orders and products without an approved
-- price retain their previous pricing behavior.
create function private.enforce_customer_agreement_price()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_customer_id text; v_delivery_date date; v_agreed_price numeric(14,2); v_count int;
begin
 select o.customer_id,o.requested_delivery_date
 into v_customer_id,v_delivery_date
 from public.orders o where o.id=new.order_id;
 select count(distinct a.tender_reference) into v_count
 from public.customer_agreement_lines l
 join public.customer_agreements a on a.id=l.agreement_id
 where a.customer_id=v_customer_id and a.status in ('Active','Superseded')
   and v_delivery_date between a.effective_from and a.effective_to
   and l.product_id=new.product_id;
 if v_count>1 then
   raise exception using errcode='23514',message='Conflicting tender references cover this product and date.';
 end if;
 select l.agreed_price_kes into v_agreed_price
 from public.customer_agreement_lines l
 join public.customer_agreements a on a.id=l.agreement_id
 where a.customer_id=v_customer_id and a.status in ('Active','Superseded')
   and v_delivery_date between a.effective_from and a.effective_to
   and l.product_id=new.product_id
 order by a.version desc,a.approved_at desc
 limit 1;
 if v_agreed_price is not null and new.unit_price_kes<>v_agreed_price then
   raise exception using errcode='23514',message='Order unit price differs from the approved customer agreement.';
 end if;
 return new;
end;
$$;
revoke all on function private.enforce_customer_agreement_price() from public,anon,authenticated;
create trigger enforce_customer_agreement_price_before_order_line
before insert on public.customer_order_lines
for each row execute function private.enforce_customer_agreement_price();

-- Immutable agreement identity/version/author, even while the draft is editable.
create function private.guard_customer_agreement_identity()
returns trigger language plpgsql set search_path=''
as $$
begin
 if new.id<>old.id or new.customer_id<>old.customer_id
    or new.tender_reference<>old.tender_reference or new.version<>old.version
    or new.created_by<>old.created_by or new.created_at<>old.created_at then
   raise exception using errcode='23514',message='Agreement identity, author and version are immutable.';
 end if;
 return new;
end;
$$;
revoke all on function private.guard_customer_agreement_identity() from public,anon,authenticated;
create trigger guard_customer_agreement_identity_before_update
before update on public.customer_agreements
for each row execute function private.guard_customer_agreement_identity();

-- Full-history, read-only customer operational aggregates. Prevent the
-- latest-100 order feed from distorting customer KPIs.
create function public.get_customer_operational_snapshot(p_days integer default 30)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_start date;v_today date;v_rows jsonb;
begin
 if auth.uid() is null or not private.has_permission('customers.view')
    or not private.has_permission('orders.view') then
   raise exception using errcode='42501',message='Customer analytics access denied.';
 end if;
 if p_days not in (30,90) then
   raise exception using errcode='22023',message='Customer reporting period must be 30 or 90 days.';
 end if;
 v_today:=(now() at time zone 'Africa/Nairobi')::date;
 v_start:=v_today-(p_days-1);
 with order_summary as (
   select o.customer_id,
     max(o.order_date)::text last_order_date,
     min(o.order_date)::text first_order_date,
     count(*) filter(where o.order_date between v_start and v_today)::int period_orders,
     coalesce(sum(o.total_kes) filter(where o.order_date between v_start and v_today),0)::numeric(14,2) period_value
   from public.orders o
   where o.status not in ('Draft','Cancelled')
   group by o.customer_id
 ), fill_summary as (
   select o.customer_id,
     round(100*avg(least(1,coalesce(l.fulfilled_quantity,0)/nullif(l.ordered_quantity,0)))
       filter(where o.order_date between v_start and v_today),1)::numeric fill_rate
   from public.orders o
   join public.customer_order_lines l on l.order_id=o.id
   where o.status not in ('Draft','Cancelled')
   group by o.customer_id
 ),delivery_summary as (
   select o.customer_id,max(p.verified_at::date)::text last_delivery_date
   from public.delivery_pods p
   join public.orders o on o.id=p.order_id
   where p.status='Verified'
   group by o.customer_id
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'customerId',c.id,'periodOrders',coalesce(os.period_orders,0),
   'periodValueKes',coalesce(os.period_value,0),
   'firstOrderDate',os.first_order_date,
   'lastOrderDate',os.last_order_date,
   'lastVerifiedDeliveryDate',ds.last_delivery_date,
   'fillRate',fs.fill_rate
 ) order by c.name),'[]'::jsonb) into v_rows
 from public.customers c
 left join order_summary os on os.customer_id=c.id
 left join fill_summary fs on fs.customer_id=c.id
 left join delivery_summary ds on ds.customer_id=c.id;
 return jsonb_build_object('periodDays',p_days,'asOf',v_today,'customers',v_rows);
end;
$$;
revoke all on function public.get_customer_operational_snapshot(integer) from public,anon;
grant execute on function public.get_customer_operational_snapshot(integer) to authenticated;
