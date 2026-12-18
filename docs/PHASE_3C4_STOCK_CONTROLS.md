# Phase 3C.4: Transactional Stock Controls

## Purpose

Inventory adjustments, inter-warehouse transfers, wastage and cycle-count reconciliation are now **persisted** in local Supabase through a single audit-protected transactional engine. They operate on physical `stock_batches.available_qty`, never directly on customer reservations.

**Branch:** `feature/phase-3-inventory`, branched from the verified `feature/phase-3-suppliers`.

## Database implementation

Migration: `supabase/migrations/20261218144706_phase3c_stock_controls.sql`.

- `public.stock_control_operations`: append-only operational history, actor, reason, normalized request, returned response, idempotency key and affected batch(s). Authenticated employees have `SELECT` only with `inventory.view` RLS.
- `public.apply_stock_control(jsonb)`: security-invoker public RPC, calling `private.apply_stock_control(jsonb)` (restricted transaction owner). The private function checks `auth.uid()`, active employee status and the live permission matrix before locking records.
- `stock_batches.source_stock_batch_id`: nullable source-lot provenance for transferred stock. Destination transfer stock inherits the originating lot's product, supplier, expiry, cost and bin information.
- `stock_movements` transfer direction check permits signed transfers and preserves the earlier positive same-warehouse bin-to-bin transfer constraint. Every physical warehouse transfer posts **one negative source movement and one positive destination movement** linked by the same `transfer_group_id`. Source and destination physical balances update within the same transaction. The transfer ledger net is always zero.
- `public.get_inventory_reconciliation(p_warehouse_id,p_product_id)`: authorized read-only report of physical balances, outstanding reserved quantities, ATP and any batch reservation mismatch. Maximum 1,000 batches per invocation.

**PostgreSQL locking order:** product lock → active warehouse locks in ID order → source batch `FOR UPDATE`. Requests with the same actor/idempotency key are serialized via a transaction-scoped advisory lock. The reservation, release and picking engines remain compatible with those row locks.

### Business rules

| Action | Permission | Physical accounting |
| --- | --- | --- |
| `adjust` | `inventory.adjust` | Signed quantity added to / removed from source batch |
| `transfer` | `inventory.transfer` | Negative source + positive new destination batch; no net change |
| `wastage` | `inventory.adjust` | Negative physical movement; cannot consume reserved stock |
| `reconcile` | `inventory.adjust` | Set physical on-hand to counted quantity, difference logged as Adjustment. Zero-difference counts are retained with no zero-quantity movement. |
| Read reconciliation report | `inventory.view` | No mutation |

All physical deductions must preserve `available_qty >= reserved_qty >= 0`. Transfer requires two distinct active warehouses and an eligible approved, non-expired product/batch. Wastage may be posted against expired or quarantined goods as long as that physical stock is not reserved. Counted quantities must be nonnegative and may not undercut reserved customer commitments.

Operations are limited to one source batch per transaction; batch records and stock movements remain independently traceable. **Direct procurement** that never enters stock storage is excluded.

## Application interface

- API: `GET/POST /api/bos/inventory-controls`.
- Workbench: `/inventory/controls`, linked from the Inventory page.
- UI shows physical, reserved and ATP amounts, batch quality, expiry and provenance, recent stock control records and reservation reconciliation differences. Server-derived capabilities determine which mutation actions are shown.
- The API uses the authenticated user's Supabase SSR session. It does **not** use a service-role key. Permissions are checked in both the API layer and PostgreSQL.
- No optimistic balance updates. UI refreshes persisted data after an operation, and preserves idempotency keys for ambiguous retries.

### JSON contracts

```json
{ "action": "adjust", "batchId": "SB-001", "quantity": -10, "reason": "Verified stock shrinkage", "idempotencyKey": "unique-key-001" }
```

```json
{ "action": "transfer", "batchId": "SB-001", "destinationWarehouseId": "WH-02", "quantity": 10, "reason": "Inter-hub replenishment", "idempotencyKey": "unique-key-002" }
```

```json
{ "action": "wastage", "batchId": "SB-001", "quantity": 5, "reason": "Damaged packaging written off", "idempotencyKey": "unique-key-003" }
```

```json
{ "action": "reconcile", "batchId": "SB-001", "countedQty": 135, "reason": "Supervisor verified full cycle count", "idempotencyKey": "unique-key-004" }
```

The HTTP `GET` endpoint accepts optional `warehouseId`; it lists at most 100 warehouses, 300 batches and 200 recent controls. Pagination, complete historical ledger reconstruction from opening balances, and multi-batch count sessions are future operational enhancements.

## Local verification

**Never run against hosted Supabase.** This phase uses only the local Docker stack and the local auth/provisioned fixtures.

```powershell
# Local migration only
npx supabase migration up

# Functional SQL tests, all inside BEGIN / ROLLBACK
Get-Content supabase/tests/manual/phase3c_controls/controls_functional.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres

# Actual PostgreSQL two-session concurrency
py supabase/tests/manual/phase3c_controls/controls_concurrency.py

# Application validation
npm run lint
npm test
npm run build

# Security advisor
npx supabase db advisors --type security --level warn
```

For authenticated local HTTP E2E, start the existing Next.js development server on `http://127.0.0.1:3000` and run the test below, loading only **local** keys into temporary shell environment variables:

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
  node supabase/tests/manual/phase3c_controls/controls_http_e2e.mjs
} finally {
  Remove-Item Env:\TEST_LOCAL_SERVICE_ROLE_KEY,Env:\TEST_LOCAL_ANON_KEY,Env:\TEST_LOCAL_API_URL -ErrorAction SilentlyContinue
}
```

The HTTP and concurrency scripts create isolated local fixtures and clean up afterward; interrupted runs should be inspected for `TEST-CTL-HTTP-`, `TEST-PKC-` and `TEST-CC-D-` warehouses before rerunning.

## Verified local results (December 18, 2026)

| Suite | Passed | Failed |
| --- | ---: | ---: |
| Stock-controls API contract and quantity validation | 58 | 0 |
| Adjustments, transfer lineage, wastage and cycle counts | 54 | 0 |
| Actual PostgreSQL role / RLS security | 16 | 0 |
| Forced late SQL failures, rollback and unsafe batch handling | 16 | 0 |
| Two-session concurrency with explicit lock-held barrier | 10 | 0 |
| Authenticated Next.js HTTP integration / RBAC | 24 | 0 |
| Prior reservation, picking and receiving SQL regression | 96 | 0 |
| **Total manual checks and scenarios** | **274** | **0** |

`npm run lint`, `npm test` (including both new and existing contract tests), and the Next.js production build passed. Local Supabase security advisor returned **No issues found**. All temporary operational fixtures and temporary test users were deleted; the local operational tables are empty as expected.

The test harness was corrected during implementation: SQL numeric result assertions compare numeric values, and the concurrency runner waits for an explicit lock-held barrier rather than assuming process startup order. A later source-level hardening pass additionally blocks any physical mutation when a batch's reserved quantity disagrees with outstanding reservation commitments.

## Explicitly out of scope

- Direct supplier procurement is not warehouse inventory.
- A stock adjustment or wastage does not affect customer `fulfilled_quantity` or create a supplier payable.
- A warehouse transfer does not allocate stock to customer orders.
- The read-only reconciliation report detects **outstanding-reservation discrepancies**; it is not a full historical movement audit for legacy batches without opening-balance movements.
- Legacy in-memory Inventory tabs and fulfilment/POD flows are not silently migrated. Their broader persistence integration remains a later application phase.
