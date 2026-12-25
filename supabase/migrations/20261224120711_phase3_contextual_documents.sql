-- Phase 3 Contextual Document Integration.
-- Operational attachments are owned by their business module. No finance/POD side effects.
-- Existing tender versions, storage, and legacy document metadata remain untouched.

create table public.workflow_documents (
 id uuid primary key default gen_random_uuid(),
 module text not null check(module in ('customers','suppliers','procurement','inventory','fulfillment','deliveries','finance','orders')),
 entity_type text not null,
 entity_id text not null,
 title text not null check(length(btrim(title)) between 3 and 180),
 category text not null check(length(btrim(category)) between 2 and 100),
 notes text not null default '' check(length(notes)<=2000),
 file_path text not null unique,
 file_name text not null check(length(btrim(file_name)) between 1 and 255),
 mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
 file_size_bytes bigint not null check(file_size_bytes between 1 and 10485760),
 status text not null default 'Draft' check(status in ('Draft','Reviewed')),
 supersedes_id uuid references public.workflow_documents(id) on delete restrict,
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 reviewed_by uuid,
 reviewed_at timestamptz,
 constraint workflow_document_review_fields check (
  (status='Draft' and reviewed_by is null and reviewed_at is null)
  or (status='Reviewed' and reviewed_by is not null and reviewed_at is not null)
 ),
 constraint workflow_document_path check(file_path like module || '/' || id::text || '/%')
);
create index workflow_documents_owner on public.workflow_documents(module,entity_type,entity_id,created_at desc);
create index workflow_documents_category on public.workflow_documents(module,category,status);
alter table public.workflow_documents enable row level security;
revoke all on public.workflow_documents from public,anon,authenticated;
grant select,insert,update on public.workflow_documents to authenticated;

create function private.workflow_document_permission(p_module text,p_manage boolean default false)
returns boolean language sql stable security definer set search_path=''
as $$
 select (select auth.uid()) is not null and
 case p_module
  when 'customers' then private.has_permission(case when p_manage then 'customers.edit' else 'customers.view' end)
  when 'suppliers' then private.has_permission(case when p_manage then 'suppliers.edit' else 'suppliers.view' end)
  when 'procurement' then private.has_permission(case when p_manage then 'procurement.create' else 'procurement.view' end)
  when 'inventory' then private.has_permission(case when p_manage then 'inventory.receive' else 'inventory.view' end)
  when 'fulfillment' then private.has_permission(case when p_manage then 'fulfillment.manage' else 'fulfillment.view' end)
  when 'deliveries' then private.has_permission(case when p_manage then 'deliveries.dispatch' else 'deliveries.view' end)
  when 'finance' then
    case when p_manage then
      (private.has_permission('finance.reconcile') or private.has_permission('finance.issue_invoice'))
    else private.has_permission('finance.view') end
  when 'orders' then private.has_permission(case when p_manage then 'orders.edit' else 'orders.view' end)
  else false
 end;
$$;
revoke all on function private.workflow_document_permission(text,boolean) from public,anon;
grant execute on function private.workflow_document_permission(text,boolean) to authenticated;

create function private.workflow_document_valid_entity(p_module text,p_kind text,p_id text)
returns boolean language plpgsql stable security definer set search_path=''
as $$
begin
 return case
  when p_module='customers' and p_kind='customer' then exists(select 1 from public.customers where id=p_id)
  when p_module='suppliers' and p_kind='supplier' then exists(select 1 from public.suppliers where id=p_id)
  when p_module='procurement' and p_kind='purchase_order' then exists(select 1 from public.purchase_orders where id=p_id)
  when p_module='inventory' and p_kind='goods_receipt' then exists(select 1 from public.goods_receipts where id=p_id)
  when p_module='inventory' and p_kind='stock_batch' then exists(select 1 from public.stock_batches where id=p_id)
  when p_module='fulfillment' and p_kind='order' then exists(select 1 from public.orders where id=p_id)
  when p_module='deliveries' and p_kind='delivery_run' then exists(select 1 from public.delivery_runs where id::text=p_id)
  when p_module='orders' and p_kind='order' then exists(select 1 from public.orders where id=p_id)
  when p_module='finance' and p_kind='customer_invoice' then exists(select 1 from public.finance_customer_invoices where id::text=p_id)
  when p_module='finance' and p_kind='supplier_invoice' then exists(select 1 from public.supplier_invoices where id=p_id)
  else false end;
end;
$$;
revoke all on function private.workflow_document_valid_entity(text,text,text) from public,anon;
grant execute on function private.workflow_document_valid_entity(text,text,text) to authenticated;

create policy workflow_document_read on public.workflow_documents for select to authenticated
using ((select private.workflow_document_permission(module,false)));
create policy workflow_document_insert on public.workflow_documents for insert to authenticated
with check (
 (select private.workflow_document_permission(module,true))
 and (select private.workflow_document_valid_entity(module,entity_type,entity_id))
 and created_by=(select auth.uid()) and status='Draft' and reviewed_by is null
 and reviewed_at is null
 and (supersedes_id is null or supersedes_id <> id)
);
create policy workflow_document_draft_edit on public.workflow_documents for update to authenticated
using(status='Draft' and (select private.workflow_document_permission(module,true)))
with check(status='Draft' and (select private.workflow_document_permission(module,true)));

create function private.guard_workflow_document_insert()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 if new.supersedes_id is not null and not exists(
  select 1 from public.workflow_documents parent where parent.id=new.supersedes_id
    and parent.module=new.module and parent.entity_type=new.entity_type
    and parent.entity_id=new.entity_id and parent.status='Reviewed'
 ) then
  raise exception using errcode='23514',message='New evidence versions must supersede a reviewed document belonging to the same business record.';
 end if;
 return new;
end;
$$;
revoke all on function private.guard_workflow_document_insert() from public,anon,authenticated;
create trigger workflow_document_insert_guard before insert on public.workflow_documents
for each row execute function private.guard_workflow_document_insert();

create function private.guard_workflow_document_update()
returns trigger language plpgsql set search_path=''
as $$
begin
 if new.id<>old.id or new.module<>old.module or new.entity_id<>old.entity_id
  or new.entity_type<>old.entity_type or new.file_path<>old.file_path
  or new.file_name<>old.file_name or new.mime_type<>old.mime_type
  or new.file_size_bytes<>old.file_size_bytes or new.created_by<>old.created_by
  or new.created_at<>old.created_at or new.supersedes_id is distinct from old.supersedes_id then
   raise exception using errcode='23514',message='Document identity and uploaded evidence are immutable.';
 end if;
 if old.status='Reviewed' then
   raise exception using errcode='23514',message='Reviewed documents cannot be modified.';
 end if;
 if (new.status<>old.status or new.reviewed_by is distinct from old.reviewed_by or
     new.reviewed_at is distinct from old.reviewed_at)
    and coalesce(current_setting('app.document_review',true),'')<>'enabled' then
   raise exception using errcode='42501',message='Use the document review operation.';
 end if;
 new.updated_at=now();
 return new;
end;
$$;
revoke all on function private.guard_workflow_document_update() from public,anon,authenticated;
create trigger workflow_document_guard before update on public.workflow_documents
for each row execute function private.guard_workflow_document_update();

create table public.workflow_document_events (
 id bigint generated always as identity primary key,
 document_id uuid not null references public.workflow_documents(id) on delete restrict,
 action text not null,
 actor_id uuid,
 occurred_at timestamptz not null default now(),
 before_data jsonb,
 after_data jsonb
);
create index workflow_document_events_ref on public.workflow_document_events(document_id,occurred_at);
alter table public.workflow_document_events enable row level security;
revoke all on public.workflow_document_events from public,anon,authenticated;
grant select on public.workflow_document_events to authenticated;
create policy workflow_document_event_read on public.workflow_document_events for select to authenticated
using(exists(select 1 from public.workflow_documents d where d.id=document_id));

create function private.record_workflow_document_event()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 insert into public.workflow_document_events(document_id,action,actor_id,before_data,after_data)
 values(new.id,case when tg_op='INSERT' then 'Document indexed'
   when new.status='Reviewed' then 'Evidence reviewed' else 'Draft metadata revised' end,
   auth.uid(),case when tg_op='INSERT' then null else to_jsonb(old) end,to_jsonb(new));
 return new;
end;
$$;
revoke all on function private.record_workflow_document_event() from public,anon,authenticated;
create trigger workflow_document_audit after insert or update on public.workflow_documents
for each row execute function private.record_workflow_document_event();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('workflow-evidence','workflow-evidence',false,10485760,
array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict(id) do nothing;
create policy workflow_evidence_read on storage.objects for select to authenticated
using(bucket_id='workflow-evidence' and exists(
 select 1 from public.workflow_documents d
 where d.file_path=name and private.workflow_document_permission(d.module,false)
));
create policy workflow_evidence_upload on storage.objects for insert to authenticated
with check(bucket_id='workflow-evidence' and exists(
 select 1 from public.workflow_documents d where d.file_path=name
   and d.status='Draft' and d.created_by=auth.uid()
   and private.workflow_document_permission(d.module,true)
));

create function public.review_workflow_document(p_document_id uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare v_doc public.workflow_documents%rowtype;
begin
 if auth.uid() is null then raise exception using errcode='42501',message='Authentication required.';end if;
 select * into v_doc from public.workflow_documents where id=p_document_id for update;
 if not found or v_doc.status<>'Draft' then raise exception using errcode='23514',message='Only draft documents may be reviewed.';end if;
 if not private.workflow_document_permission(v_doc.module,true) then
  raise exception using errcode='42501',message='Insufficient workflow permission.';
 end if;
 if v_doc.created_by=auth.uid() then
  raise exception using errcode='42501',message='An independent reviewer is required.';
 end if;
 if not exists(select 1 from storage.objects where bucket_id='workflow-evidence' and name=v_doc.file_path) then
  raise exception using errcode='23514',message='The document file has not been uploaded.';
 end if;
 perform set_config('app.document_review','enabled',true);
 update public.workflow_documents set status='Reviewed',reviewed_by=auth.uid(),reviewed_at=now()
 where id=v_doc.id;
end;
$$;
revoke all on function public.review_workflow_document(uuid) from public,anon;
grant execute on function public.review_workflow_document(uuid) to authenticated;
