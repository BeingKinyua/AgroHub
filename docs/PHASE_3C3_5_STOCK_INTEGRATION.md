# Phase 3C.3.5: Inventory allocation integration

## What is delivered

- Authenticated API at `GET/POST /api/bos/stock-allocation`.
- Database-backed workbench at `/fulfillment/stock`, linked from both the Fulfilment and Inventory pages.
- A single strict request contract for the three database transactional RPCs:
  - `reserve_order_stock`: warehouse reservation (FEFO/FIFO; optional partial allocation).
  - `release_order_stock`: partial or full reservation release (without physical movement).
  - `pick_order_stock`: physical pick, batch movements and audit history.
- Read-only snapshots of persisted customer orders, order lines, warehouses, batches, reservations, release history and picking history.
- Server authorization and Supabase RLS enforcement. The browser never receives a privileged key.
- UI mutation buttons with disabling while saving, success/error feedback, automatic database refresh, and safe same-payload retries.
- No changes to the hosted database or existing schema migrations.

## Access and boundaries

Reading the workbench requires `fulfillment.view` **and** `inventory.view`. Mutation requests require `fulfillment.manage`; PostgreSQL enforces this again in every private transactional RPC. Anonymous users cannot execute the public RPCs. The API does **not** use a service-role client.

The workbench intentionally shows **persisted** orders only. The existing `bos-context.tsx` based order lifecycle and replacement-run features are still in-memory demonstrations; they must not be used to manipulate the persistent warehouse balance. Customer order fulfilment quantities are intentionally unchanged by picking. Direct supplier procurement remains outside warehouse stock picking.

Eligible orders are `Confirmed`, `Picking` or `Partially Fulfilled`. The current list is limited to 80 recent orders, 100 lines for the selected order, 100 active warehouses, 300 reservation requests and 500 batches/reservation rows per selected order. A larger dataset will require pagination before this becomes an enterprise-wide multi-site workbench.

## HTTP mutation contract

`POST /api/bos/stock-allocation`, with JSON:

```json
{ "action": "reserve", "orderLineId": "LINE-ID", "warehouseId": "WAREHOUSE-ID", "quantity": 250, "allowPartial": false, "idempotencyKey": "UNIQUE-KEY" }
```

```json
{ "action": "release", "reservationRequestId": "REQUEST-UUID", "quantity": 25, "idempotencyKey": "UNIQUE-KEY" }
```

Omit `quantity` from release to release the entire outstanding reservation. Picking always requires a positive quantity:

```json
{ "action": "pick", "reservationRequestId": "REQUEST-UUID", "quantity": 25, "idempotencyKey": "UNIQUE-KEY" }
```

Responses have `{ "ok": true, "committed": true, "result": {...} }` on success. Database failures map to appropriate HTTP status codes. Retries after ambiguous network failures **must reuse the same idempotency key and payload**.

The UI generates a key for each operation and retains it for retryable/ambiguous failures. Once the operation is confirmed, it clears the key and reloads the database snapshot.

`GET /api/bos/stock-allocation?orderId=...` returns the open-order list and (for one selected persisted order) its order lines, batches, reservation requests, per-batch reservation balances, releases and picks. Every response sets `Cache-Control: private, no-store`.

## Verification

Run the contract tests:

```powershell
npx jiti src/lib/features/stock-allocation/__tests__/contract.test.ts
npm run lint
npm test
npm run build
```

Re-run the existing local database integration/regression suites, which exercise all three RPCs together:

```powershell
$dir = ".\\supabase\\tests\\manual\\phase3c_picking"
Get-Content "$dir\\pick_functional_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\\pick_edge_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\\pick_safety_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\\pick_receiving_regression.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\\pick_security_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
```

Those scripts use transaction rollback; no seeded warehouse inventory or customer orders are retained.

## Authenticated HTTP end-to-end verification (local only)

The `supabase/tests/manual/phase3c_integration/http-e2e.mjs` script creates a **temporary local** administrator, issues session cookies, creates a persisted order and inventory fixture, exercises the actual Next.js GET and POST routes for reservation, pick, release, idempotency, CSRF guard and movement reconciliation, then deletes all fixtures in a `finally` block.

From the repo root, start a local Next.js development server on port 3000 (or set `TEST_LOCAL_API_URL` to an authorized **127.0.0.1** port). Start local Supabase first. Never pass hosted keys or run this against a hosted database. This PowerShell command loads the credentials **only into the child process environment** and removes them immediately afterward:

```powershell
$status = npx supabase status -o env 2>$null
$keys = @{}
foreach ($line in $status) {
  if ($line -match '^([A-Z_]+)=(.*)$') { $keys[$matches[1]] = $matches[2].Trim('"') }
}
$env:TEST_LOCAL_SERVICE_ROLE_KEY = $keys['SERVICE_ROLE_KEY']
$env:TEST_LOCAL_ANON_KEY = $keys['ANON_KEY']
$env:TEST_LOCAL_API_URL = 'http://127.0.0.1:3000'
try {
  node supabase/tests/manual/phase3c_integration/http-e2e.mjs
} finally {
  Remove-Item Env:\TEST_LOCAL_SERVICE_ROLE_KEY,Env:\TEST_LOCAL_ANON_KEY,Env:\TEST_LOCAL_API_URL -ErrorAction SilentlyContinue
}
```

Successful verification on December 18, 2026: **24/24 authenticated HTTP assertions passed**, no remaining temporary inventory or test user. The script prints operation outcomes, never secrets. If interrupted before `finally`, inspect test warehouse identifiers beginning `TEST-I35-` before rerunning.

## Next phases

Phase 3C.4 covers stock controls (adjustments, transfers, wastage). Phase 3C.5 covers the broader Inventory UI migration and replacement of legacy in-memory business records. Delivery, POD and fulfilment-source reconciliation remain later order fulfilment work.
