# Phase 3: Contextual Document Integration

Branch: feature/phase-3-documents. Base: feature/phase-3-customer.

## DOC-1: Document inventory and workflow ownership

| Evidence | Workflow destination | Actual source |
|---|---|---|
| Customer tenders and pricing amendments | Customers → Documents, customer details → Tenders | Existing versioned agreements and private tender PDFs |
| Supplier contracts and compliance | Suppliers → Documents, profile Contracts | Supplier metadata references preserved; new actual uploads supported |
| PO attachments / supplier quotes | Procurement → Documents | Persistent attachments plus native purchase-order references |
| GRNs / batch or quality evidence | Inventory → Documents | Persistent attachments plus native goods-receipt references |
| Picking/packing evidence | Fulfillment → Documents | Persistent attachments linked to customer orders |
| Delivery notes and POD evidence | Deliveries → Documents | Persistent attachments plus native POD references |
| Invoice and payment evidence | Finance / Invoices / Payments → Documents | Persistent attachments and native invoice references |
| Customer purchase-order evidence | Orders → Documents | Persistent attachments linked to customer orders |
| Legacy Documents page metadata | No independent module | Demonstration metadata only, not previously uploaded files |

Native workflow records are **not** represented as generated PDF documents. Signed file links appear only when an actual file exists.

## DOC-2: Shared document service / UI
- [x] New migration 20261224120711_phase3_contextual_documents.sql adds workflow_documents and immutable workflow_document_events audit rows.
- [x] Private workflow-evidence bucket, PDF/image restrictions, 10 MB limit, authenticated signed access.
- [x] Existing customer-tenders storage and tender approval functionality unchanged.
- [x] Module-specific RLS and valid parent record checks govern read, draft creation, draft updates and uploads.
- [x] Draft metadata editable; uploaded file and identity immutable; independent review locks document without approving a business transaction.
- [x] Separate versioned evidence preserves old files; no delete or overwriting of reviewed files.
- [x] Reusable table with search, filters, status, keyboard-accessible clickable rows, side drawer, view/download link, metadata edit, new version and interrupted-upload recovery.

## DOC-3: Module tabs
- [x] Customers, Suppliers, Procurement, Inventory, Fulfillment, Deliveries, Orders, Finance, Invoices and Payments expose contextual Documents tabs.
- [x] Customer tender documents linked back to their customer and commercial approvals.
- [x] Existing supplier metadata-only compliance references preserved and displayed in the Suppliers Documents tab as clearly labelled legacy references. Editing/verification of these legacy references remains in the supplier profile, pending supplier persistence modernization.
- [x] Invoice, receiving, delivery, procurement and finance business decisions remain within existing workflow APIs.

## DOC-4: Standalone retirement and compatibility
- [x] Documents sidebar entry, old pending badge, old mobile tab and seeded-doc global-search results removed.
- [x] Old /documents route replaced with a compatibility page linking to the authorized module tabs.
- [x] No previously stored files, bucket, or business history deleted.
- [x] Legacy metadata was not falsely migrated as an uploaded file.
- [ ] Full authenticated responsive and theme visual acceptance needed.
- [ ] Target hosted database needs migration approval before these features can operate there.
- [ ] Native record preview uses up to 100 records per type, subject to existing RLS; comprehensive paginated read models are future work.

## Verification
- [x] Applied new schema in local Supabase with psql ON_ERROR_STOP.
- [x] Local transactional security smoke: authorized document insert and Storage RLS upload, invalid entity rejected, author self-review denied, second authorized reviewer accepted, immutable reviewed evidence, new version retaining prior evidence, audit events, anonymous review denied. Fixture rolled back.
- [x] TypeScript, unit and business regression tests (including 85/85 core assertions).
- [x] Local Next.js production build (49 routes generated).
- [ ] GitHub CI and finance regression.
- [ ] Local/remote Git parity.

## Boundaries
Evidence review is not POD verification, tender approval, invoice issuance, goods receipt, or payment reconciliation. The shared service never invokes these actions. Existing typography, font families, brand, palette and design tokens remain unchanged.
