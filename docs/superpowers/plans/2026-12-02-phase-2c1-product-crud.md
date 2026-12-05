# Phase 2C.1 — Product CRUD and Supabase integration

## Current status (5 December 2026)

- The original CRUD work is implemented across GET, POST, PATCH and DELETE; this plan's earlier POST-only notes below describe the initial implementation stage.
- Product creation now loads price history and inventory independently. Query failures are logged on the server and returned as explicit supplementary-data status instead of turning a committed insert into a failed create.
- The original post-insert hydration error did not retain server logs. Reproducing the current authenticated flow against local Supabase identified the same failure path: the history SELECT included `product_id`, while the strict history-row schema rejected it during mapping. The schema now accepts the database field; current API diagnostics also record operation, stage, product ID, write-commit status, database code and a bounded server-side message.
- Local authenticated RLS checks are covered by `npm run test:products:rls`; the standard `npm test` command includes the product CRUD unit suite.
- Products with price history are archived to preserve their audit trail; permanent deletion is limited to unreferenced products with no price history.
- The `products.delete` permission description is updated by migration to describe this removal/archive behavior accurately.
- Product and stock KPIs use DB-loaded product records. Order-derived KPIs still consume the current workspace order state until order-item persistence is implemented.

## Historical initial diagnosis (superseded)

- `NEXT_PUBLIC_SUPABASE_URL` points to the local API at `127.0.0.1:54321`; the Studio is configured at `127.0.0.1:54323` in `supabase/config.jsonc`.
- `supabase status --workdir .` reports no running services. Current runtime product requests cannot reach Auth, PostgREST, or PostgreSQL. There are no local service logs while the stack is stopped.
- The create form's `ImageUploadZone` converts accepted files to base64 `data:` URLs. `createProductInputSchema` limits the value to 2,000 characters, so uploaded-image creates fail server validation. The route returns a generic invalid-payload response.
- The current API is POST-only, accepts a caller-selected SKU, inserts a randomly generated ID, returns only that ID, and has no read or delete endpoint.
- `getNextSku` scans browser state and deleted fixture SKUs, so SKU generation is neither database-backed nor safe under concurrency.
- BOS initializes products from `INITIAL_PRODUCTS`; the product screen therefore presents fixtures as live records and edits can target IDs absent from PostgreSQL.
- The product table requires all price columns, enforces SKU uniqueness, and has RLS for select/create/edit. Phase 1 grants no product deletes. `stock_batches.product_id` is the current declared foreign-key dependency. There is no product price history table.
- The Phase 2C migration's administrator grant was made at permission-seed time. Adding a permission later does not automatically grant it to Administrator.

## Implementation sequence

1. Make product payload schemas reflect persisted, supported fields; reject unsafe image references and immutable or unknown fields.
2. Add database-side category SKU counters and a trigger, a product delete permission/RLS policy, `archived_at`, and trigger-written price history.
3. Implement authenticated GET collection/detail, POST create, PATCH update, and dependency-aware DELETE handlers using the caller session and RLS.
4. Hydrate products from the database for authenticated users; keep fixtures only behind explicit `NEXT_PUBLIC_BOS_DEMO_MODE=true`. Add loading/error/empty states.
5. Connect create/update/archive/restore/delete UI mutations to API results. Generate SKU in PostgreSQL and preserve the existing preview convention without treating it as authoritative.
6. Add tests for payloads, row mapping, SKU category codes, action/RBAC matrix, lifecycle outcomes, and denied/invalid cases. Run unit tests, typecheck, and production build. Use local authenticated RLS tests if local Supabase and test identities are available.

## Constraints and known test boundary

- Do not use service-role credentials or bypass RLS.
- Do not persist base64 or `blob:` image previews in `products.image_url`. Persistent Storage upload is not currently implemented; communicate this clearly and permit safe HTTP(S) or local asset references only.
- Physical deletion is allowed only for products with no current database foreign-key dependencies or price history. Products with a stock batch or price history are archived. PostgreSQL foreign keys remain the final guard against concurrent references.
- Do not apply migrations to a hosted project.
