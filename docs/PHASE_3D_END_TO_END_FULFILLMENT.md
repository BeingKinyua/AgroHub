# Phase 3D: Persistent Order, Fulfillment, Delivery and POD

**Repository:** AgroHub, Agro-Deliveries Kenya Business Operating System
**Branch:** `feature/phase-3-fulfillment`, branched from `feature/phase-3-inventory` at `ac5f1d06b7241c8ecdd5037940b220a559d3c346`
**Database scope:** Local Supabase only; no hosted schema/data changes.
**Ownership:** Operators with explicit permissions and current active identity.

## Executive outcome

Phase 3D turns previously separate demonstrations into one transaction-backed workflow:

1. Record a customer order and immutable priced lines.
2. Reserve warehouse inventory and post the physical pick; alternatively or additionally create direct supplier PR/PO and verify goods collection.
3. Attribute **every picked batch or collected supplier receipt to one physical fulfillment source**. Direct supplier receipts never increase warehouse stock.
4. Pack only quantities that are traceably picked/collected and not packed already.
5. Assign active vehicles/drivers to a dated delivery run; the database enforces one active booking per driver and vehicle per service day.
6. Dispatch exactly the persisted pack lines, preserving their source IDs.
7. Record source-specific POD received, accepted, rejected, shortage and excess quantities; a POD submission is not an accepted delivery yet.
8. Verify POD with a discrepancy decision and explanatory notes. Only **verified, accepted** quantities increase `customer_order_lines.fulfilled_quantity`.
9. Settle the corresponding previously committed source quantities on verification so the demand model never double-counts fulfilled warehouse picks or directly collected supplier goods.
10. Create at most one accepted-quantity billing handoff per verified POD, with source-linked line totals. Invoicing/payment remain a separate financial phase.

**Do not use the former `useBos()` order, fulfillment or delivery mutations.** The three corresponding routes now render the persistent `Phase3DWorkbench`; `/fulfillment/stock` and `/inventory/controls` remain the audited transactional stock management paths. The Orders page has direct supplier PR and goods receipt controls.

## Architecture and migration order

| Migration | Responsibility |
| --- | --- |
| `20261218161757_phase3d_fulfillment_source_ledger.sql` | `fulfillment_sources`; atomic warehouse-pick and direct-receipt attribution triggers, RLS and historical backfill |
| `20261218161954_phase3d_fulfillment_lifecycle.sql` | Fleet, packs, runs, stops, dispatch, POD, replacement, billing handoff, idempotency tables; corrected demand and status ownership |
| `20261218162106_phase3d_fulfillment_workflows.sql` | Private definer transactional lifecycle commands and public invoker RPC |
| `20261218162240_phase3d_fulfillment_read_model.sql` | Authenticated permission-checked read snapshot |
| `20261218175153_phase3d_dispatch_guardrails.sql` | Active driver/vehicle daily assignment uniqueness and least-privilege read redaction |
| `20261218180234_phase3d_billing_rounding_integrity.sql` | Billing header equals sum of individually rounded accepted source lines |
| `20261218180450_phase3d_direct_sourcing_integration.sql` | Actor-key idempotent direct supplier PR / actual goods collection RPC |

The **public** RPCs are `fulfillment_action(jsonb)`, `fulfillment_sourcing(jsonb)`, and `get_fulfillment_snapshot(text,uuid)`. Their wrappers are `SECURITY INVOKER`; the **private** implementation performs the transactional work with active identity and live role checks, pinned empty search paths, permission checks, advisory idempotency locks, row locks, immutable provenance and audit logging.

The Next.js API routes `/api/bos/fulfillment` and `/api/bos/fulfillment/sourcing` validate typed payloads, the logged-in user, action permissions and request origin before calling the public RPC. They do not use a privileged service role.

### Source of fulfillment invariants

| Quantity | Persistent source | Business meaning |
| --- | --- | --- |
| Ordered | `customer_order_lines.ordered_quantity` | Customer demand ceiling |
| Warehouse committed | `stock_reservations` minus settled verified dispatches | Reserved or picked warehouse commitment |
| Direct supplier committed | Active direct PR/PO or actual receipt quantity minus settled verified dispatches | Vendor sourcing commitment |
| Picked/collected | `fulfillment_sources.source_qty` | Physically verified goods available for packing |
| Packed | `fulfillment_pack_lines.quantity` | Goods assigned to a pack; cannot exceed source |
| Dispatched | `delivery_dispatch_lines.dispatched_qty` | Source-specific loaded goods |
| Received | `delivery_pod_lines.received_qty` | Customer-reported quantity, possibly short/excess |
| Accepted | `delivery_pod_lines.accepted_qty` after verification | Only quantity allowed into fulfilled totals |
| Billable | `delivery_billing_handoff_lines.billable_qty` | Only verified accepted quantity, using original order-line price |
| Unallocated | `private.get_order_line_demand` | Ordered − verified fulfilled − outstanding warehouse − outstanding direct commitments |

**Physical stock** is deducted only by the existing picking/stock-controls RPCs. `fulfillment_sources`, packs, dispatch and POD do not deduct a warehouse batch again. The verified POD settles the original demand commitment for the **dispatched** quantity, while fulfilling only the **accepted** quantity. Thus a customer rejection or shortage reopens sourcing demand without inventing returned warehouse stock.

### Lifecycle rules

| Transition | Required preconditions | Durable outcome |
| --- | --- | --- |
| Create order → Confirmed | Valid customer, priced lines, `orders.create` | Stored order and lines |
| Confirmed / Picking / Partial → Packed | Quantity backed by unused picked/collected source; `fulfillment.manage` | New pack with source-linked lines |
| Packed → Scheduled run | Active driver/vehicle, one pack per run, unique active service-day assignment, capacity | Run and stop with pack |
| Scheduled → Dispatched | Run/stop eligibility and active fleet; `deliveries.dispatch` | Exact pack-line dispatch records |
| Dispatched → POD Submitted | Every dispatch line accounted exactly once; sensible received/accepted/rejected quantities | POD, no fulfillment/billing changes |
| POD Submitted → Verified | Written discrepancy resolution when needed; `fulfillment.manage` | Accepted fulfilled qty, settled source commitments, replacements if requested, billing handoff if accepted > 0 |
| Partially Fulfilled → replacement sourcing | Customer outstanding > 0, explicit replacement case | New independent pick/collection → pack → run → POD |

Status and fulfillment quantity updates are not general client-side write operations. The private lifecycle owns transitions and the database guards direct status/fulfilled edits.

### Explicit limitations

- **Billing handoff is not an issued invoice.** Actual AR invoice creation, numbering, posting, payment allocation and statements belong to Phase 3E.
- POD evidence is stored as supplied URLs; independently uploading, validating, access-controlling and verifying evidence objects will require an authenticated evidence-storage workflow before hosted rollout.
- Orders and run selectors currently show latest 100. Large organization deployment needs cursor pagination, scoped site filters, report exports and pagination consistency.
- A delivery run UI currently schedules one stop per form submission. The database already accepts up to 30 stops; multi-stop route planning, rescheduling, driver licensing/capacity-class checks beyond kilogram capacity, and dispatch telemetry warrant a follow-up.
- Existing legacy demo code remains in other unconverted modules (finance, invoices, and others). These should not become financial source of truth.
- Do not silently cancel/return dispatched or rejected goods into warehouse inventory; returns need their own verified movement and quality workflow.
- Fully verified but never invoiced billing handoffs should appear in finance work queues, not disappear from reporting.

## Verification

Run the following only against the **local** Supabase stack:

```powershell
npx supabase migration up

# Phase 3D atomic transactional scenarios (each SQL script ROLLBACKS):
Get-Content supabase/tests/manual/phase3d/fulfillment_functional.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content supabase/tests/manual/phase3d/fulfillment_security.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres

# Real simultaneous PostgreSQL sessions; script cleans all local fixtures:
py supabase/tests/manual/phase3d/fulfillment_concurrency.py

npm run lint
npm test
npm run build
npx supabase db advisors --type security --level warn
```

For the full HTTP flow start the local Next.js development server on `http://127.0.0.1:3000` and set **local-only** Supabase keys:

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
  node supabase/tests/manual/phase3d/fulfillment_http_e2e.mjs
} finally {
  Remove-Item Env:\TEST_LOCAL_SERVICE_ROLE_KEY,Env:\TEST_LOCAL_ANON_KEY,Env:\TEST_LOCAL_API_URL -ErrorAction SilentlyContinue
}
```

The HTTP test creates a temporary local account, warehouse batch and customer/supplier order, drives the authenticated API through a real mixed-source order to POD, asserts exactly-once billing and removes the entire fixture afterward.

**Must-run Phase 3C regressions:** all five `phase3c_picking` SQL suites, three `phase3c_controls` SQL suites, `phase3c_inventory/read_security.sql`, and the two-session stock controls suite.

## Verified local regression results (December 18, 2026)

| Suite | Passed | Failed |
| --- | ---: | ---: |
| Phase 3D source-specific lifecycle and zero-acceptance billing SQL | 51 | 0 |
| Phase 3D role/security and sourcing RPC checks | 20 | 0 |
| Phase 3D genuine two-session contention (pack, dispatch, POD, fleet) | 8 | 0 |
| Phase 3D authenticated Next.js API, sourcing and protected route HTTP | 48 | 0 |
| New Phase 3D fulfillment contract and HTTPS evidence validation | 57 | 0 |
| New Phase 3D supplier-sourcing contract | 49 | 0 |
| Prior warehouse picking/receiving SQL | 96 | 0 |
| Prior stock-controls functional/security/rollback SQL | 86 | 0 |
| Prior Inventory read-model security SQL | 12 | 0 |
| Prior warehouse-picking two-session concurrency | 10 | 0 |
| Prior stock-controls two-session concurrency | 10 | 0 |
| Prior stock-allocation, stock-controls, Inventory HTTP regressions | 101 | 0 |
| **Total distinct manual checks and scenarios** | **548** | **0** |

All HTTP test users and scoped local fixtures were removed, including supplier invoices/payables, delivery runs and fleet registrations. The 15 operational/fixture categories checked returned zero records; the original **five local auth users** remained.

The existing Phase 3C concurrency and HTTP fixture cleanup was updated to remove the newly introduced immutable `fulfillment_sources` attribution rows before deleting test orders, and to match normalized uppercase fleet registrations without leaving orphan local records.

The initial development tests exposed supplier minimum-order and fleet-capacity fixture errors, a POD billing rounding hazard, new permission redaction requirements, and a supplier payable foreign-key cleanup order issue. All were corrected and the affected suites rerun. No error was ignored or counted as a pass.

## Sign-off and GitHub

- [x] Feature branch based on `feature/phase-3-inventory`.
- [x] Source attribution and demand correction.
- [x] Lifecycle, fleet, packing, dispatch, POD, replacement and billing handoff schema.
- [x] Serialized/idempotent mutating RPCs with RLS and audit history.
- [x] Guardrails for same-day fleet double assignment and data visibility.
- [x] Full database-backed Orders, Fulfillment and Deliveries workbench.
- [x] Direct procurement and receipt source integration.
- [x] Local transactional, security and concurrent lifecycle tests authored and executed.
- [x] Authenticated HTTP end-to-end sourcing/POD tests executed with cleanup.
- [x] Final source typecheck, application tests and production build after source/evidence UI updates.
- [ ] GitHub CI application and fresh migration replay.
- [ ] Local and remote branch SHA equality / clean working tree.

A phase is **not signed off** until all final items pass. No migrations in this phase may use `--remote`.
