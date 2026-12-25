# AgroHub Orders Pricing Integration

## Scope
Implement approved customer quotation pricing across Customers, Quotes & Tenders and Orders while preserving the existing brand and typography. Development branch: `feature/phase-3-documents`.

## Workflow
1. New Quote creates **Draft only**. The modal has **Save Quote** (primary) and **Cancel** (secondary).
2. Draft and Pending Approval quotes appear in the live notification menu and dashboard Action Center. Both automatically disappear when a quote becomes Approved. A quote owner or reviewer visits `/customers?tab=quotes&quoteId=<id>`.
3. Quote approval is an explicit action in the quotation drawer. Below 15% estimated product margin or unavailable supplier cost requires independent approval. The approver appears by **full user name**, not UUID.
4. Approval automatically links the approved quote reference to its institutional customer; an authorized user can choose another approved customer-matching quote via the Customer editor's **Quote Reference** select. Only Approved/Sent quotes may be linked.
5. The standalone quote Award tab and Accepted/Declined transitions are retired. The quotation document drawer uses a private PDF attachment-style preview card with Download and Send CTAs. Resend delivery retains existing provider-idempotent, securely persisted evidence.
6. Customer creation/editing groups fields in collapsible Identity, Contact, Fulfillment and Finance accordions. The customer drawer has Fulfillment, Contact, Orders, Quotes & Agreements (institutional only), Activity Timeline and Finance accordions; no customer ID in its header. A customer with no linked quote can launch New Quote with their account preselected.
7. Customer table filters are reduced while retaining search, sorting and zones.

## Order price hierarchy
The requested delivery date controls applicability:
- An applicable approved commercial agreement takes precedence.
- Otherwise, if the customer explicitly has a linked quotation with status **Approved** or **Sent**, containing the product and covering the delivery date, use its exact quoted product price.
- Otherwise, use `products.institutional_price_kes`.

The quote owner, status, or prices shown by the browser are **not trusted** during order creation. Both client-side `get_customer_order_prices` and the order persistence function call the same server resolver. All institutional prices are read-only in the order creation UI, with source labels. The database BEFORE INSERT trigger rejects mismatched prices, including institutional fallback.

Order lines persist `unit_price_kes`, `price_source`, `price_reference`, `priced_at` and applicable quotation/line or agreement foreign keys. A BEFORE UPDATE trigger prevents historical price or provenance changes.

## Database migrations
- `20261224170000_customer_quotations.sql`: customer quote data and RPCs.
- `20261224190000_quote_pricing_pdf_delivery.sql`: secure PDF, Resend, order resolver.
- `20261224193000_quote_order_permission_guard_fix.sql`: preserved canonical `orders.create` role permission.
- `20261225120000_quote_approval_pricing_integration.sql`: Approved/Sent price authority, quote reference validation, automatic linking upon approval, retired Award states, approver name RPC.
- `20261225123000_order_pricing_snapshots.sql`: immutable order-line provenance.

The existing database column `customers.tender_reference` remains for backward compatibility. The user-facing field is now `Quote Reference`. Legacy approved agreement records are preserved and retain higher pricing precedence; old free-text references cannot be selected as approved quote options.

## Verification
- Local migrations applied (hosted Supabase NOT updated).
- Transactional SQL test: `supabase/tests/manual/phase3_quotes_approved_linking.sql`, with all fixture changes rolled back. Covers draft, approval, linked quote, price provenance, mutation rejection, invalid reference and institutional fallback.
- `npm run lint` and `npm test`: TypeScript and existing regression checks.
- Controlled PDF and Resend simulator exercise performed on December 25, 2026; no institutional customer was emailed. **This does not constitute end-to-end live customer email acceptance.**

## Deployment checklist
Do not deploy until the target hosted database is backed up, the migrations are reviewed/applied in sequence, browser QA (responsive customer drawer/form and quotation PDF), proper sender domain, and any business taxation/legal wording are verified. No hosted database changes or application deployment are implied by a Git push.
