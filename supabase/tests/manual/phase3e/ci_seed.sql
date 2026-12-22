-- Test-only, isolated CI fixture. NEVER run against a hosted Supabase project.
-- All identities, contacts and commercial values are synthetic.
begin;
insert into auth.users (
 id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,
 raw_app_meta_data,raw_user_meta_data,created_at,updated_at
) values (
 '8160267c-40eb-472b-93d4-dee5c738cac3',
 '00000000-0000-0000-0000-000000000000',
 'authenticated','authenticated','finance-phase3e-ci@example.invalid',
 '',now(),'{"provider":"email","providers":["email"]}'::jsonb,
 '{}'::jsonb,now(),now()
) on conflict(id) do nothing;

insert into public.users (
 id,email,full_name,role_id,status,department,branch
) values(
 '8160267c-40eb-472b-93d4-dee5c738cac3',
 'finance-phase3e-ci@example.invalid','Finance Test Administrator',
 'administrator','Active','Finance','CI Test Branch'
) on conflict(id) do nothing;

-- Legacy Phase 3C authorization checks also require a real Viewer identity.
-- Missing users must not be interpreted as permission-denial evidence.
insert into auth.users (
 id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,
 raw_app_meta_data,raw_user_meta_data,created_at,updated_at
) values (
 '60cce829-ef74-44be-8ae0-4df9b8bd1188',
 '00000000-0000-0000-0000-000000000000',
 'authenticated','authenticated','viewer-phase3f-ci@example.invalid',
 '',now(),'{"provider":"email","providers":["email"]}'::jsonb,
 '{}'::jsonb,now(),now()
) on conflict(id) do nothing;
insert into public.users (
 id,email,full_name,role_id,status,department,branch
) values (
 '60cce829-ef74-44be-8ae0-4df9b8bd1188',
 'viewer-phase3f-ci@example.invalid','CI Read-only Viewer',
 'viewer','Active','Operations','CI Test Branch'
) on conflict(id) do nothing;

insert into public.customers (
 id,name,segment,is_institutional,contact_person,email,phone,
 county,delivery_zone,payment_terms,credit_limit_kes,contract_status,status
) values(
 'CUS-201','CI Nairobi Hospital','Hospital',true,'CI Facility Representative',
 'finance-test-customer@example.invalid','+254700000111','Nairobi','CI Test Zone',
 'Net 60',1500000,'Active','Active'
) on conflict(id) do nothing;

insert into public.products (
 id,sku,name,category,unit,retail_price_kes,online_price_kes,
 wholesale_price_kes,institutional_price_kes,last_supplier_cost_kes,
 batch_tracked,expiry_tracked,status
) values(
 'PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3',
 'AD-CER-001','Rice (Pishori)','Dry Grains & Cereals','kilograms',
 175,180,170,150,120,true,true,'Active'
) on conflict(id) do nothing;

insert into public.suppliers (
 id,name,supplier_code,category,region,contact_person,phone,email,
 lead_time_days,payment_terms,status
) values(
 'SUP-0001','CI Rice Supplier','VND-NIC-001','Dry Grains & Cereals',
 'Kirinyaga','CI Supplier Contact','+254700000222',
 'supplier-finance-ci@example.invalid',1,'COD / M-Pesa','Active'
) on conflict(id) do nothing;

insert into public.supplier_offerings (
 supplier_id,product_id,product_name,unit,current_cost_kes,
 lead_time_days,min_order_qty,availability
) values(
 'SUP-0001','PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3',
 'Rice (Pishori)','kilograms',120,3,300,'Available'
) on conflict do nothing;
commit;
select 'CI finance fixture installed' as result;
