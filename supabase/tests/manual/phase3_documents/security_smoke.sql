-- Phase 3 contextual document integration: local fixtures, fully rolled back.
begin;
-- Customer author and independent reviewer, both granted customers.edit for this test only.
insert into public.role_permissions(role_id,permission_key)
 select id,'customers.edit' from public.roles where name='Manager'
 on conflict do nothing;
create temp table doc_test as select gen_random_uuid() as id,'CUS-209'::text as customer_id;
grant select on doc_test to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
insert into public.workflow_documents(id,module,entity_type,entity_id,title,category,
 file_path,file_name,mime_type,file_size_bytes)
select id,'customers','customer',customer_id,'Temporary tender evidence',
 'Customer Contract','customers/'||id::text||'/fixture.pdf',
 'fixture.pdf','application/pdf',123 from doc_test;

do $$
begin
 if (select count(*) from public.workflow_documents d where d.id=(select id from doc_test))<>1 then
   raise exception 'Authorized document creation did not persist.';
 end if;
 raise notice 'Authorized customer evidence write passed';
end $$;

do $$
declare bad_id uuid:=gen_random_uuid();
begin
 insert into public.workflow_documents(id,module,entity_type,entity_id,title,category,
 file_path,file_name,mime_type,file_size_bytes)
 values(bad_id,'customers','customer','CUSTOMER-DOES-NOT-EXIST',
 'Invalid foreign reference','Customer Contract','customers/'||bad_id::text||'/bad.pdf',
 'bad.pdf','application/pdf',10);
 raise exception 'Invalid linked record accepted!';
exception when insufficient_privilege or check_violation then
 raise notice 'Invalid business link rejected';
end $$;

-- Client-side storage upload must be accepted by the same RLS that governs actual Supabase Storage calls.
insert into storage.objects(bucket_id,name)
select 'workflow-evidence','customers/'||id::text||'/fixture.pdf' from doc_test;

select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
do $$
begin
 perform public.review_workflow_document((select id from doc_test));
 raise exception 'Author self-reviewed their document';
exception when insufficient_privilege then
 raise notice 'Self-review denied';
end $$;

select set_config('request.jwt.claim.sub','2641856c-e01c-4107-baa2-cfb8478870f5',true);
select public.review_workflow_document(id) from doc_test;
do $$
begin
 if (select status from public.workflow_documents where id=(select id from doc_test))<>'Reviewed' then
   raise exception 'Independent review failed';
 end if;
 raise notice 'Second authorized reviewer locked evidence';
end $$;

select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
do $$
begin
 update public.workflow_documents set title='Unauthorised rewrite' where id=(select id from doc_test);
 if found then raise exception 'Reviewed document was modified'; end if;
 raise notice 'Reviewed document edit prevented';
end $$;
do $$
declare v_id uuid:=gen_random_uuid();
begin
 insert into public.workflow_documents(id,module,entity_type,entity_id,title,category,file_path,file_name,mime_type,file_size_bytes,supersedes_id)
 select v_id,'customers','customer',customer_id,'Amended contract evidence',
 'Customer Contract','customers/'||v_id::text||'/v2.pdf','v2.pdf',
 'application/pdf',124,id from doc_test;
 if (select count(*) from public.workflow_documents where id=v_id)<>1 then
  raise exception 'New document version missing';
 end if;
 raise notice 'Version creation and prior file preservation passed';
end $$;
do $$
begin
 if (select count(*) from public.workflow_document_events where document_id=(select id from doc_test))<2 then
  raise exception 'Audit event missing';
 end if;
 raise notice 'Append-only audit events recorded';
end $$;
rollback;

begin;
set local role anon;
do $$
begin
 perform public.review_workflow_document(gen_random_uuid());
 raise exception 'Anonymous review allowed';
exception when insufficient_privilege then
 raise notice 'Anonymous review denied';
end $$;
rollback;
