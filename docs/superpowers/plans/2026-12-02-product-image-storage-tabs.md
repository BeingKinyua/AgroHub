# Product feedback, image storage, and tabs

## Goal

Keep the existing product statistics and catalogue interfaces, show them in separate accessible tabs, persist uploaded product images in Supabase Storage, and prevent post-insert enrichment failures from presenting a saved product as an unsuccessful creation.

## Implementation steps

1. Make price-history and inventory enrichment independent, return explicit availability metadata, and add operation-specific server diagnostics without exposing database errors to clients.
2. Add a public `product-images` bucket with upload limits and authenticated Storage policies requiring the existing product create/edit permissions and a user-owned object path.
3. Upload selected files through the authenticated browser client and persist the returned Storage URL. Retain uploads when a database request has an ambiguous outcome so a successful but unacknowledged mutation cannot leave a broken image URL.
4. Add inline create feedback and accessible Stats/Products tabs while preserving the existing KPI, chart, filters, and table/grid controls.
5. Apply the migration to local Supabase only when a local CLI connection is available; run type checking/build and review the diff.

## Constraints

- Do not use a service-role key in the browser or bypass RLS.
- Keep product files public for image rendering, but restrict upload and delete to authorized users.
- Do not remove prior product images automatically; another record may still reference them.
- Preserve existing statistics. Product and stock figures use DB-loaded products; order-derived figures continue to use the current orders source until order-line persistence exists.
- Do not modify Supabase JSONC configuration or historical migrations.
