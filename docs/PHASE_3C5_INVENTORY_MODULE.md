# Phase 3C.5: Inventory Module Integration

## Objective

Retire the remaining in-memory stock displays and movement form from `/inventory` while keeping the existing, transactional Supabase engines as the **only** physical-inventory mutation path. This phase consolidates live product inventory, FEFO batches, warehouse balances, direct supplier sourcing, bulk procurement, and the stock ledger in one authenticated Inventory module.

**Branch:** `feature/phase-3-inventory`
**Origin:** previously validated Phase 3C.4 on `feature/phase-3-inventory`
**Migration:** `20261218153023_phase3c_inventory_read_model.sql`
**Safety boundary:** local Supabase migrations and tests only; no hosted database schema or data changes.

## Source audit: previous Inventory page

The old `src/app/(protected)/inventory/page.tsx` consumed `useBos()` for all business state, including `products`, `warehouses`, `stockBatches`, `stockMovements`, `orders` and `procurementOrders`. Its action modal called `recordStockMovement`, which modified the in-memory BOS store rather than the persisted inventory ledger.

Specific risks removed:

- Mock warehouse locations, managers and utilization percentages could appear real, despite no physical warehouse record.
- Product availability, stock valuation, movement reports and expiry alerts could disagree with the database-reservation engine.
- Direct supplier procurement lines were calculated from demonstration procurement orders, while actual PR/PO/receipt records lived in Supabase.
- The legacy Wastage / Stock Movement form did not create transactional `stock_movements` and `stock_control_operations` records in PostgreSQL.
- Demo records remained visible even when the real inventory tables were empty.

The main Inventory page **no longer imports `useBos`, `initial-data` or `recordStockMovement`**. The wider application still has other modules backed by legacy state; this phase does not silently migrate those modules.

## Persistence architecture

```mermaid
flowchart TD
  A[Inventory page /inventory] --> B[Authenticated GET /api/bos/inventory]
  B --> C[private.get_inventory_snapshot]
  C --> D[(Products, batches, warehouses)]
  C --> E[(Stock movements)]
  C --> F[(Direct PRs/POs and bulk receiving)]
  C --> G[Real-time RBAC permission checks]
  A --> H[Stock controls /inventory/controls]
  A --> I[Reserve, release, pick /fulfillment/stock]
  H --> J[Atomic apply_stock_control RPC]
  I --> K[Reservation, release and picking RPCs]
  J --> E
  K --> E
```

The `public.get_inventory_snapshot(...)` wrapper is **SECURITY INVOKER**. Its private implementation is **SECURITY DEFINER** only to assemble authorized cross-table inventory summaries. It explicitly requires an active authenticated user with `inventory.view`, and checks `procurement.view` before including PR/PO details or inbound counts. There are no `INSERT`/`UPDATE` privileges or service-role credentials exposed by this read model.

The RPC returns `{ tab, page, pageSize, total, items, warehouses, summary, capabilities }`. One PostgreSQL function invocation assembles a coherent read-only snapshot. Results are limited to **50 rows per page** (UI defaults to 30) and 100 warehouse filter options. `GET` responses set `Cache-Control: private, no-store, max-age=0`.

### Inventory page tabs

| Tab | Persistent source | Key behavior |
| --- | --- | --- |
| Direct goods flow | `purchase_requests/lines`, `purchase_orders/lines`, `goods_receipt_lines` | Shows real direct-sourcing PRs and POs, ordered / received / unreceived by product; never posts warehouse stock. Protected by `procurement.view`. |
| Stored batches | `stock_batches` + `products` + `warehouses` | FEFO expiry sorting, warehouse search, available-to-promise per approved, active, nonexpired batch. Batch provenance and receipt line IDs are visible. |
| Product stock matrix | `products` aggregated with eligible `stock_batches` | Physical, reserved and eligible ATP by SKU; stock value and reorder threshold; includes catalog products with zero warehouse stock. |
| Movement ledger | Immutable `stock_movements` | Signed quantity, source and destination, operator, reason and source references. Transfers display both signed movements. |
| Facilities | `warehouses` + batch aggregation | Verified facility state, zone, tracked bin count, physical and reserved value. No fabricated capacity / manager values. |
| Inbound bulk orders | `purchase_orders/lines`, `goods_receipt_lines` | Real bulk-stock POs per warehouse and remaining receipt quantities. Protected by `procurement.view`. |

### Calculations

- **Physical on-hand:** sum of `stock_batches.available_qty`. It includes physically present quarantined or expired stock.
- **Outstanding reserved:** sum of `stock_batches.reserved_qty`.
- **Eligible ATP:** sum of `GREATEST(available_qty - reserved_qty, 0)` **only** for active warehouses, active non-archived products and approved batches that satisfy expiry tracking and are not expired.
- **Physical inventory value:** sum of batch on-hand quantity × recorded batch unit cost.
- **Allocatable inventory value:** only eligible ATP × recorded batch unit cost.
- **At-risk:** positive-quantity batches that are ineligible or expire within seven calendar days of the Nairobi business date.
- **Low stock:** active catalog SKUs whose eligible ATP falls below their configured reorder point. This includes SKUs that have no physical batch yet.
- **Direct procurement:** supplier-to-customer workflow. It is not included in physical warehouse batches or stock value.
- **Inbound orders:** open `Bulk Stock Procurement` POs. Counting does not include unrelated direct orders.
- **Search and paging:** filters execute on the server before pagination; total count includes all matching rows rather than just the first page.

## User interactions

`/inventory` is read-only for physical balances. Mutating stock requires the already-verified database-backed workbenches:

- `/inventory/controls`: adjustments, wastage, physical counts and transfers, through `apply_stock_control`.
- `/fulfillment/stock`: reserve, release and pick orders through the corresponding RPCs.
- `/procurement`: supplier PRs, purchase orders and receipt workflows. This phase does **not** create new receiving APIs.
- `/products`: existing catalog management for users with product-editing permission.

Inventory list filters and status badges do not modify any stock table. Search is debounced, pagination is bounded, loading and network errors are explicit, and no demo fallback appears during outages. Previous drill-down URLs including `?filter=expiring` and `?tab=movements` remain supported.

## Local verification checklist

- [x] Branch checked against remote HEAD before implementation.
- [x] Inventory source audit and removal of simulated Inventory data paths.
- [x] Versioned local read-model migration applied.
- [x] Main Inventory module and authenticated Next.js API integrated.
- [x] Stock-controls batch and warehouse deep links supported.
- [x] Contract tests covering tab, pagination, risk and search normalization.
- [x] Authenticated API integration covering real physical stock, expiry, warehouse paging and metrics.
- [x] Integration with the existing reservation, picking, transfer and wastage engines.
- [x] Integration with real direct and bulk purchase orders.
- [x] RBAC checks for Administrator, Sales Representative and Logistics Officer.
- [x] Anonymous access denied, invalid parameters denied, no-store responses enforced.
- [x] Test fixture cleanup.

### Commands

```powershell
# Local Supabase only; never use --remote in this phase.
npx supabase migration up

npx jiti src/lib/features/inventory-module/__tests__/contract.test.ts
npm run lint
npm test
npm run build
npx supabase db advisors --type security --level warn

# New read-model privilege and security validation
Get-Content supabase/tests/manual/phase3c_inventory/read_security.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres

# Prior SQL suites are isolated transactions which ROLLBACK.
$dir = "supabase/tests/manual/phase3c_picking"
foreach ($test in @("pick_functional_test.sql","pick_edge_test.sql","pick_safety_test.sql","pick_receiving_regression.sql","pick_security_test.sql")) {
  Get-Content "$dir/$test" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
}
$dir = "supabase/tests/manual/phase3c_controls"
foreach ($test in @("controls_functional.sql","controls_security.sql","controls_rollback.sql")) {
  Get-Content "$dir/$test" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
}
py supabase/tests/manual/phase3c_controls/controls_concurrency.py
```

### Authenticated HTTP E2E

Start a local Next.js server at `http://127.0.0.1:3000` and local Supabase. Run the E2E test using **only local Supabase keys**:

```powershell
$local = npx supabase status -o env 2>$null
$keys = @{}
foreach ($entry in $local) {
  if ($entry -match '^([A-Z_]+)=(.*)$') { $keys[$matches[1]] = $matches[2].Trim('"') }
}
$env:TEST_LOCAL_SERVICE_ROLE_KEY = $keys['SERVICE_ROLE_KEY']
$env:TEST_LOCAL_ANON_KEY = $keys['ANON_KEY']
$env:TEST_LOCAL_API_URL = 'http://127.0.0.1:3000'
try {
  node supabase/tests/manual/phase3c_inventory/http_e2e.mjs
} finally {
  Remove-Item Env:\TEST_LOCAL_SERVICE_ROLE_KEY,Env:\TEST_LOCAL_ANON_KEY,Env:\TEST_LOCAL_API_URL -ErrorAction SilentlyContinue
}
```

The HTTP test creates an isolated local administrator and transactions, validates role changes, and removes all its orders, purchase requests, purchase orders, stock, warehouses, movements, audit entries and temporary user. If interrupted, inspect `TEST-I35-IA-` and `TEST-I35-IB-` fixtures before rerunning.

## Explicit non-goals and remaining work

1. **No hosted migration**: production and staging remain unchanged until a separately approved rollout.
2. **No automatic reconciliation between delivered order quantities and picked warehouse quantities**: delivery/POD fulfillment-source reconciliation requires its own lifecycle implementation.
3. **No catalog CRUD rewrite**: the separate Products module retains its existing administration workflow.
4. **No supplier- or customer-facing warehouse reservation shortcuts**: only the authorized RPCs can adjust physical or committed stock.
5. **No fabricated storage capacity, temperature sensor readings, facility managers or historical opening balances**.
6. **No warehouse creation UI**: the read model lists actual configured warehouses.
7. **Operational scale**: a larger deployment will need indexed, multi-page export and cursor pagination beyond the current per-page limits.

## Verified results (December 18, 2026)

| Test suite | Passed | Failed |
| --- | ---: | ---: |
| Phase 3C.5 input and query-contract tests | 59 | 0 |
| Phase 3C.5 authenticated Next.js API and UI route E2E | 53 | 0 |
| Phase 3C.5 PostgreSQL function security | 12 | 0 |
| Prior reservation, picking and receiving SQL regression | 96 | 0 |
| Prior stock-controls functional regression | 54 | 0 |
| Prior stock-controls role/RLS security | 16 | 0 |
| Prior stock-controls forced rollback | 16 | 0 |
| Two-session stock-concurrency scenarios | 10 | 0 |
| **Total manual checks and scenarios** | **316** | **0** |

`npm run lint`, `npm test` (which includes the new contract suite) and `npm run build` completed successfully against the final source. `npx supabase db advisors --type security --level warn` returned **No issues found**.

The HTTP E2E test was corrected to assert the **HTTP response header**, not a JSON body field. Authenticated UI route checks assert successful protected navigation, not client-rendered text from a Next.js streamed Suspense boundary. Both fixes were rerun successfully. The security test was updated to check PostgreSQL's actual stored empty `search_path=""` representation rather than assuming an unquoted configuration value.

At the end of local testing, all temporary warehouses, batches, movements, reservations, orders, stock controls, PRs and POs were removed. The original five local auth users remain.

## Versioning and CI

Changes must be committed to `feature/phase-3-inventory`. GitHub Actions `.github/workflows/verify.yml` already includes this branch and replays local migrations on a clean Supabase database. Require both the app and fresh-migration jobs to pass, then verify exact SHA equality with `git rev-parse HEAD` and `git ls-remote origin refs/heads/feature/phase-3-inventory`.
