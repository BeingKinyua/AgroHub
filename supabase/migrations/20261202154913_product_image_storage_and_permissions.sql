insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Product managers upload their own product images" on storage.objects;
create policy "Product managers upload their own product images"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and (
    (select private.has_permission('products.create'))
    or (select private.has_permission('products.edit'))
  )
);

drop policy if exists "Product managers remove their own product images" on storage.objects;
create policy "Product managers remove their own product images"
on storage.objects for delete to authenticated
using (
  bucket_id = 'product-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and (
    (select private.has_permission('products.create'))
    or (select private.has_permission('products.edit'))
  )
);
