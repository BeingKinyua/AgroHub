# Phase 3 Customer Management: implementation report

Branch: feature/phase-3-customer (based on feature/phase-3-orderui).
Scope: persistent customer records, operational analytics, tender agreements, private documents, and CRM activity. Existing fonts, typography, palette, and brand tokens preserved.

## Phase 3-CUS-A: Persistent customer foundation
- [x] Customer directory reads public.customers under existing customers.view RLS.
- [x] Institutional and retail forms; persistent create and edit use existing customers.create/customers.edit policies.
- [x] Archive instead of destructive delete; historical orders/payables remain linked.
- [x] Clickable table rows open contextual detail drawer with account, finance links and orders.
- [x] Retain contract/payment fields in detail rather than dominating the table.
- [x] Search, type/zone/status/cadence filters, last-order/value/renewal sorting, CSV export and phone actions.
- [x] Surface RLS/write failures visibly; no optimistic success.

## Phase 3-CUS-B: Stats and operational health
- [x] Full-history read-only customer metrics function: 30/90 day active accounts, repeat order rate, order-value concentration, first-time buyers, AOV by segment, verified POD last delivery, and fill rates.
- [x] Cadence-aware off-cycle health; configurable defaults in presentation mapping (Daily >2, Twice Weekly >5, Weekly >10, Monthly >40 days).
- [x] Bento Stats tab; Customers remains default.
- [x] Distinguish expected order value from invoiced revenue; no invented on-time target or rates.
- [x] Read-only query checks customers.view and orders.view, never exposes unrestricted order data.
- [ ] Prior-period comparison delta and SLA-based on-time rate require further reporting contract / promised delivery time support.

## Phase 3-CUS-C: Institutional tenders and prices
- [x] Migration adds customer_agreements, customer_agreement_lines and private customer-tenders storage.
- [x] Versioned agreements, effective dates, amendment notes, document provenance and immutable approved historical lines.
- [x] RLS: draft edits require customers.edit; approval function independently checks permission and rejects self-approval.
- [x] Signed PDF uploaded to private bucket and linked to draft; cannot approve without PDF evidence and price lines.
- [x] Approved agreement visible in Documents, linked back to customer drawer; superseded documents retained.
- [x] Customer order creation reads current approved rates; contracted product prices shown read-only.
- [x] Database order-line trigger enforces agreed prices, including valid historical superseded versions, with errors on conflicting tender references.
- [x] Existing orders and financial transactions remain unchanged.
- [x] Draft correction/resume after partial upload/price validation errors.
- [ ] Payment-term, price-floor and multi-contract exception approvals continue to use existing business policy; a dedicated tender approval permission is a future RBAC improvement.

## Phase 3-CUS-D: Account relationships and follow-up
- [x] Immutable CRM touchpoint entries (Call, Email, Visit, Meeting, Other), linked to customer and employee.
- [x] Renewal and off-cycle persistent alert feed in dashboard Action Center and topbar notifications.
- [ ] Touchpoint task assignment and calendar reminders are a future phase.

## Phase 3-CUS-E: Retail readiness
- [x] Unified customer master supports a Retail segment with prepaid/receipt terms and ad-hoc cadence.
- [x] Retail account creation does not require institutional tender fields.
- [ ] Online store / POS transaction creation, anonymous walk-in customer sessions, customer loyalty and storefront checkout are future separate modules.

## Security / source of truth
- Migration: supabase/migrations/20261224075356_phase3_customer_commercial_agreements.sql
- Existing customers select/insert/update policies unchanged.
- Tender files private; storage upload restricted to authorized draft agreement scope.
- Approval uses guarded transaction and author separation, with archived customers excluded where applicable.
- Legacy customer cards and records are not a persistent source for the new Customers workspace.
- No changes to theme tokens, fonts, branding.
- Full history metrics are accurate to persisted orders, but require orders.view permission.
- Customer contact master lacks full street address; remains delivery zone and county.
- Authenticated visual acceptance on desktop/mobile and both themes remains pending.

## Verification checklist
- [ ] npm run lint
- [ ] npm test (including customer analytics unit test)
- [ ] npm run build
- [x] Applied new schema against disposable local Supabase with psql ON_ERROR_STOP
- [x] RLS smoke: admin reads metrics; storekeeper and anon denied
- [x] Tender smoke: self approval denied; second authorized reviewer activates; incorrect price rejected; approved price accepted (all sample changes rolled back)
- [ ] GitHub CI Verify including fresh migration replay
- [ ] GitHub Finance regression (including concurrent fulfillment)
- [ ] Local and remote branch SHA parity

## Customer directory UX refinement (2026-12-24)
- [x] Bold operational exceptions strip showing counts derived from the same lifecycle/contract status classifier used by clickable table filters. Local seed: 11 accounts; 1 renewal pending, 1 expired, 1 suspended, 1 under review.
- [x] Six-column, single-line directory; human ID demoted under customer name; segment shown without retail redundancy; compact contact and phone copy.
- [x] Three-second clipboard success notification, contextual row chevron, no table route navigation on row click, existing filters and scroll preserved.
- [x] Quick segment/exception pills, delivery zone, ordering, and hide-zero-history toggle (disabled when historical read model unavailable).
- [x] Drawer: customer ID and UUID copy when ID contains a UUID; lifecycle/flag edit via account form; contract and tender action; fill-rate provenance; next cadence-estimated delivery; direct contact copy/call; activity notes; collapsed finance details.
- [x] Customer create/edit form reorganized into Identity & Type, Primary Contact, Fulfillment & Cadence; existing zone selection or add-new; helper text; sticky submit footer.
- [x] Six customer exception and date calculation assertions added.
- [ ] Legacy CUS-### records do not include a separate UUID; UI does not invent raw UUIDs.
- [ ] Authenticated responsive visual acceptance remains pending.
