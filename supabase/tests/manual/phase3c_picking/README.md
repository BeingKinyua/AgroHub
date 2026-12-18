# Phase 3C.3.4: Local picking verification

These are **manual local-development tests**, not hosted database migrations. They are intentionally separate from GitHub Actions' fresh migration replay because they depend on the local seeded users, supplier offering, customer and product.

## Prerequisites

- Run only against the **local** Supabase stack. Do not target a linked/hosted project.
- Start the local stack and verify the database container is named `supabase_db_AgroHub`.
- Seeded local operator: `8160267c-40eb-472b-93d4-dee5c738cac3` (Administrator).
- Seeded local Viewer: `60cce829-ef74-44be-8ae0-4df9b8bd1188`.
- Seeded customer `CUS-201`, product `PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3`, supplier `SUP-0001`, active supplier offering.
- Local database must have Phase 3C.3.4 migration applied. No live business records or production secrets are needed.

## Run on Windows PowerShell, from the repository root

```powershell
$dir = ".\supabase\tests\manual\phase3c_picking"
Get-Content "$dir\pick_functional_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\pick_edge_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\pick_safety_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\pick_receiving_regression.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content "$dir\pick_security_test.sql" -Raw | docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
py "$dir\pick_concurrency_test.py"
```

All SQL suites use `BEGIN` / `ROLLBACK`, and all SQL result suites now raise an exception if any assertion fails. The concurrency script creates and commits **isolated test fixtures**, exercises independent database sessions, and deletes its own records per scenario; if interrupted, search for warehouse IDs starting with `TEST-PKC-` and reconcile before re-running.

## Baseline verified December 18, 2026

| Suite | Checks | Result |
| --- | ---: | --- |
| Picking, FEFO, release, ledger | 40 | Pass |
| FIFO, input validation, status | 22 | Pass |
| Forced late failures, unsafe stock | 16 | Pass |
| Receiving and payable regression | 8 | Pass |
| Actual database-role security | 10 | Pass |
| Two-session concurrency | 10 | Pass |
| **Total** | **106** | **All pass** |

The test harness uses an ephemeral JWT claim to exercise application RBAC in SQL and separately uses actual PostgreSQL `authenticated` and `anon` roles. It does not substitute for API-level end-to-end testing with a real Supabase session.

The main database invariants are:
- Physical on-hand decreases by the picked quantity, as does outstanding reserved quantity.
- Picking does not free demand and does not subtract ATP twice.
- A negative `Pick` movement is created once per picking line, linked to the reserved batch.
- The original reservation quantity is immutable. A mixed picked-and-released terminal reservation is labeled `Picked and Released`.
- Picking does not update customer order fulfilment/delivery quantities, create payables, or change order status.
- Expired, quarantined, inactive or archived stock cannot be picked; releasing outstanding reservations remains possible.
- The private picking function authorizes every caller; direct writes remain denied.

## Scope boundaries

Phase 3C.3.4 implements the database picking engine only. Application UI wiring, packing/dispatched lifecycle, post-pick return-to-stock, and source-specific `fulfilled_quantity` reconciliation are not included. These belong to later integration and operational control phases.
