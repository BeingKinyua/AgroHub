# Phase 2C — Business operations and database enforcement

## Audit findings

- The protected layout, server identity resolver, action permission resolver, and RLS role helpers are present.
- `POST /api/bos/action` only acknowledges permission. It does not perform a business write.
- The BOS provider still treats products, suppliers, inventory, and procurement as in-memory demo state.
- `products` and `suppliers` exist in the schema. Product and supplier create/update policies already require their matching permissions. Inventory has stock-batch policies. There are no durable tables for supplier offerings, contracts, evaluations, supplier documents, or finance records.
- The current `invoice.issue` action is incorrectly coupled to `finance.record_payment`.
- Supplier status actions have separate app permissions but the SQL update policy only recognizes `suppliers.edit`. Broadening this policy would let approvers mutate unrelated supplier columns, so status transitions need a narrow database operation before they can be persisted safely.

## Implementation scope

1. Give invoice issuance a dedicated permission in the app and canonical role matrix.
2. Add a reusable, server-only operation boundary that resolves the active operator and checks a server-defined permission before handing the same request-scoped Supabase client to a database operation.
3. Add validated product create/update operations. Execute them with the authenticated caller's Supabase session so the existing products RLS policies independently enforce insert/edit.
4. Route the existing product create/update BOS methods through those operations and mutate client state only after a successful database response.
5. Add focused tests for the invoice permission and product payload mapping/validation.

## Remaining Phase 2C sequence

- Persist supplier onboarding and narrow approve/suspend/reactivate transitions; model supplier offerings, price history, contracts, evaluations, documents, and audit trail.
- Persist inventory movements with atomic batch quantity updates and enforce receive/adjust/transfer permissions in RLS or database procedures.
- Persist procurement requests, orders, receipts, and stage transitions with atomic stock/payable effects.
- Hydrate product/supplier/inventory/procurement screens from the database instead of demo fixtures.
- Run local integration tests for every canonical role, including inactive accounts, direct Data API attempts, and denied writes.

## Verification

- Run focused permission and payload tests, then the repository test/lint/build commands.
- If the local Supabase stack is available, apply the migration and verify authenticated writes against RLS. Do not use a service-role key for business operations.
