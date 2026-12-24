-- Phase 3 Customer security smoke (local fixtures only).
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','8160267c-40eb-472b-93d4-dee5c738cac3',true);
do $$
declare v_count integer;
begin
 select jsonb_array_length(public.get_customer_operational_snapshot(30)->'customers') into v_count;
 if v_count < 1 then raise exception 'Administrator customer read returned no records';end if;
 raise notice 'Admin customer reporting: % accounts',v_count;
end $$;
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','477e2392-ce39-4db4-8b83-ac4ce6572965',true);
do $$
begin
 perform public.get_customer_operational_snapshot(30);
 raise exception 'UNAUTHORIZED: Storekeeper was allowed customer analytics';
exception when insufficient_privilege then
 raise notice 'Storekeeper denied customer reporting as expected';
end $$;
rollback;

begin;
set local role anon;
do $$
begin
 perform public.approve_customer_agreement(gen_random_uuid());
 raise exception 'UNAUTHORIZED: Anonymous approval succeeded';
exception when insufficient_privilege then
 raise notice 'Anonymous approval denied';
end $$;
rollback;
