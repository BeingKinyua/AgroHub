# Phase 3E: Persistent Financial Operations Integration

**Branch:** `feature/phase-3-finances`
**Parent:** `feature/phase-3-fulfillment` at commit `8eb4b1a755d09ab9bda4ff4c1581ba3950a95eb8`
**Scope:** Accounts receivable, customer invoices, cash applications, supplier accounts payable, manual reconciliation, financial reporting and customer statements.
**Hosted database:** Unchanged. Phase migrations are applied to an isolated local or GitHub CI database only.

## Outcome

This phase replaces the in-memory Finance, Invoices and Payments pages with one persistent, authenticated financial operating system, starting from the **verified accepted-quantity billing handoff** produced by Phase 3D.

```text
Verified POD + accepted quantities
     ↓  (one ready handoff per verified POD)
Finance issue_invoice   [finance.issue_invoice]
     ↓
Issued customer invoice + immutable source-linked invoice lines
     ↓
Recorded customer cash (may be partially/unapplied)
     ↓
Invoice cash allocation + fully/partially paid status
     ↓
Manual external-statement reconciliation [finance.reconcile]
     ↓
AR aging, cash activity and customer statement

Verified supplier goods receipt → supplier_payables (Phase 3B)
     ↓
Recorded supplier cash payout
     ↓
Apply cash to one or more supplier payables, preserving prepayments
     ↓
Manual external-statement reconciliation + supplier aging
```

All data persists in PostgreSQL across reloads. No financial mutation in these three modules relies on `useBos()`.

## Schema and transactional architecture

| Migration | Responsibility |
|---|---|
| `20261218190318_phase3e_financial_subledgers.sql` | `finance_customer_invoices`, `finance_customer_invoice_lines`, `finance_payments`, `finance_payment_allocations`, `finance_operation_requests`, unique references, atomic KES constraints, RLS |
| `20261218190447_phase3e_financial_workflows.sql` | Private definer payment application and action executor; public invoker `finance_action(jsonb)`; live RBAC, serialized locks, idempotency, audit |
| `20261218190622_phase3e_financial_reporting.sql` | `get_finance_snapshot()` and `get_finance_customer_statement(customer_id,from,to)`; current AR/AP, cash, unapplied amounts and chronological statements |
| `20261218192311_phase3e_allocation_topup_corrective.sql` | Allow later partial allocations of a single receipt to the same invoice/payable; preserve unique action idempotency and balance checks |

The public `finance_action(jsonb)` wrapper is **SECURITY INVOKER**. The private implementation pins `search_path=''`, checks the current active `auth.uid()`, checks the database role-permission matrix on every call and locks the relevant financial document. The `public` finance tables have RLS enabled, no direct INSERT/UPDATE/DELETE grants to `anon` or `authenticated`, and read access only for `finance.view`.

All financial events carry the application actor, an idempotency key and an audit log record. The same key and payload return the original result. Reusing the key with a different payload fails.

### Core accounting invariants

1. **Only verified accepted quantities can be invoiced:** invoice line provenance is the exact `delivery_billing_handoff_lines` source record, never ordered/picked/dispatched quantities. The invoice is unique by handoff and by POD. Verify its line totals sum exactly to the handoff header before issuing.
2. **No duplicate invoice:** lock the billing handoff; reject an already-invoiced handoff even if a different user or key retries. The database, not the browser, assigns the invoice number.
3. **No negative or overpaid invoice:** `0 <= paid_amount <= subtotal`, and `balance=subtotal-paid` is a generated PostgreSQL column. Status agrees exactly with the balance.
4. **No duplicated cash:** external transaction references are unique within each direction, normalized case-insensitively. Cash amount must be positive to precisely **two KES decimal places**.
5. **No double allocation:** an application is a distinct durable record. A payment cannot allocate more than its cash amount, and an invoice or supplier payable cannot receive more than its balance. Documents must belong to the same customer or supplier as the payment.
6. **Preserve unapplied cash:** a recorded customer advance or supplier prepayment stays unapplied until a later explicit allocation. Recording a payment is separate from applying it to invoices.
7. **Supplier obligations remain sourced from verified goods receipts:** Phase 3E applies payouts to existing `supplier_payables`. It does not create another procurement payable, resell stock or mutate supplier invoice totals. Multiple partial applications from one payment to the same document are supported, but every idempotent application posts only once.
8. **Reconciliation is a distinct state:** `Posted` means operator-recorded only. `Reconciled` requires a statement reference, actor and timestamp; it does not manufacture another cash movement.
9. **Financial statements show actual invoice charges and cash events:** cash credits are included once, whether allocated or not, so advance receipts appear as a negative customer account balance rather than disappearing.
10. **Posting dates use the Nairobi business calendar** for customer invoices. Payments must not be future-dated; customer invoice due dates follow customer terms (Due on Receipt, Net 15/30/45/60).

## API and screens

- `GET /api/bos/finance`: authorized snapshot of handoffs, invoices, invoice lines, supplier payables, cash payments, allocations, counterparties and all-row financial summary.
- `POST /api/bos/finance`: one of `issue_invoice`, `record_customer_receipt`, `record_supplier_disbursement`, `allocate_payment`, `reconcile_payment`. All are strict, validated and idempotent.
- `GET /api/bos/finance/statement?customerId=...&from=...&to=...`: authorized customer statement, up to 366 days and not future-dated.
- `/finance`: real AR/AP command center, overdue balances, supplier dues and customer-statement CSV export.
- `/invoices`: verified handoffs awaiting issuance, sourced invoice lines, due dates, immutable billed totals, paid and balance.
- `/payments`: customer receipts, supplier payouts, unapplied balances, separate allocation and manual reconciliation.

Role permissions are unchanged: Finance Officer/Administrator may issue, record, allocate and reconcile; Business Owner/Executive may view and reconcile; Viewer may view but not post. The database remains authoritative if UI/HTTP permissions change or a user loses a role.

## Verification process

Always run against **local development** or **isolated GitHub CI**. Never pass `--remote`.

```powershell
# Apply Phase 3E migrations to local Supabase:
npx supabase migration up

# Every functional suite runs inside a transaction, asserts all checks and rolls back:
Get-Content supabase/tests/manual/phase3e/finance_functional.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres
Get-Content supabase/tests/manual/phase3e/finance_security.sql -Raw |
  docker exec -i supabase_db_AgroHub psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres

npm run lint
npm test
npm run build
npx supabase db advisors --type security --level warn
```

For authenticated HTTP regression, start the local Next.js server on port 3000 with local Supabase configured. Set `TEST_LOCAL_ANON_KEY`, `TEST_LOCAL_SERVICE_ROLE_KEY` and `TEST_LOCAL_API_URL` from your **local** Supabase status, then:

```powershell
node supabase/tests/manual/phase3e/finance_http_e2e.mjs
```

The HTTP runner creates a temporary local authenticated operator, exercises the full mixed-source fulfillment path from warehouse picks and supplier goods through POD, issues the accepted-quantity invoice, records AR/AP payments and reconciliation, checks statement balances, verifies Viewer RBAC and deletes its local fixtures.

GitHub Actions `.github/workflows/phase3e-finance.yml` starts an **isolated local Supabase**, replays the migration chain, checks financial RLS/invoker constraints, seeds exclusively synthetic CI customer/supplier/role fixtures, executes the rollback functional suite and the RBAC security suite, then destroys the isolated stack.

## Operational limitations, to address before production billing

- **These are internal commercial invoice records, not automatically compliant tax invoices.** No VAT computation, KRA eTIMS submission, legal-numbering certification or fiscal acknowledgment is implemented; determine compliance and integrate this before use as official Kenyan tax invoices.
- **No automated payment receipt verification or payout execution.** M-Pesa/bank methods are recorded manually. Reconciliation is a human judgment, not a verified bank-feed match.
- **No formal double-entry general ledger, tax ledger, credit notes, bad-debt write-offs, refunds or returns flow.** AR/AP subledgers are transactionally sound but must not be represented as a complete external accounting system.
- **No dual-control maker-checker for supplier payouts yet.** The operational manual recording permission can also reconcile. Establish separate approval roles/independent statement evidence before handling material disbursements.
- **Legacy order/customer cached payment balances may be stale.** The source of truth is `finance_customer_invoices`, `finance_payments` and `supplier_payables`; the new Finance module derives its totals from these records.
- UI shows latest 100 invoices/handoffs, latest 150 payments/payables and latest 400 allocations. All-row summary totals remain complete; cursor pagination and multi-office filters are a scaling follow-up.
- Some other pre-3D dashboards/modules retain historical demo state. Do not mix those in-memory metrics with persistent Finance balances.

## Verified release results (December 18, 2026)

Both GitHub Actions workflows succeeded on commit `41774f3af0064777856241244dbbb5641ad8f395`:

- [Finance database regression: run #50371727290](https://github.com/BeingKinyua/AgroHub/actions/runs/50371727290)
- [TypeScript, application tests, build and fresh migration replay: run #50371727330](https://github.com/BeingKinyua/AgroHub/actions/runs/50371727330)

| Gate | Actual result |
|---|---|
| Fresh isolated Supabase database reset and four Phase 3E migrations | **Passed** |
| Financial RLS, unique invoice provenance, RPC identity/grants smoke | **Passed** |
| Complete warehouse/direct supplier → POD → AR/AP finance SQL | **92/92 passed; ROLLBACK** |
| Finance role authorization and direct-write denial | **21/21 passed; ROLLBACK** |
| Authenticated customer/supplier finance HTTP from verified fulfillment | **80/80 passed; fixtures cleaned** |
| Finance Zod contract and negative input tests | **80/80 passed** |
| Existing application unit/regression test suite | **Passed** |
| Next.js 16 production build and TypeScript | **Passed** |
| Local finance schema application beyond the first two migrations | **Blocked by Desktop Commander device-side command check** |
| Hosted Supabase database | **Untouched** |

Initial CI revealed tool-output wrapper text accidentally copied into two test fixtures. It was removed, the HTTP file passed `node --check`, and the complete isolated CI rerun passed. The cash-allocation model was also corrected to allow multiple legitimate partial allocations from one receipt to the same payable/invoice, while retaining ledger and cash balance constraints.

**Important distinction:** Local development schema migrations `20261218190318` and `20261218190447` were applied successfully. The Desktop Commander device-side command checker blocked the command for later migrations before execution. GitHub CI independently replayed and tested the **entire** chain on a fresh isolated database. Do not mark the local development database as updated until its pending migrations have been applied through an authorized local operation. The Git repository may be synchronized even while the local database lags.

## Implementation and test checklist

- [x] New branch created from the Phase 3D head.
- [x] Existing finance and payable schemas / role permissions inspected.
- [x] Persistent invoice provenance and AR/AP cash application authored and replayed on clean GitHub CI.
- [x] Action-specific database RBAC, idempotency and audit implemented.
- [x] Financial read model and customer account statements implemented.
- [x] Finance, Invoices and Payments persistent UI implemented.
- [x] Finance SQL functional, security and CI smoke suites authored.
- [x] Authenticated HTTP E2E suite authored, including cleanup and cross-role checks.
- [x] New finance contract tests added to `npm test`.
- [x] GitHub CI workflow authored for fresh finance migration replay and fixture-based SQL regression.
- [ ] Local Phase 3E reporting migration and SQL suites executed successfully (device-side command gate blocked).
- [x] GitHub CI fresh database replay + 92 functional SQL and 21 security SQL checks passed.
- [x] Authenticated Phase 3E HTTP suite executed and passed all 80 assertions.
- [x] Local and remote branch SHA equality and clean worktree confirmed after implementation commits.

The checkboxes are **status**, not a promise: a suite that has not run is not marked passed. Do not call Phase 3E production-ready until the pending validation and tax/compliance controls are resolved.
