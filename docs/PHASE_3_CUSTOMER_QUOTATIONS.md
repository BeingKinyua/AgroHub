# AgroHub customer quotations

Quotes are customer-specific commercial offers. They are distinct from approved tender agreements, invoices and confirmed orders.

## Customer quote workflow

- **New Quote** saves only a Draft. Approval is separate and explicit.
- Draft and Pending Approval records are displayed as actions in the dashboard and topbar notifications.
- High-risk quotations (estimated gross margin under 15%, or missing/zero supplier cost) require approval by a different authorized user.
- After approval, the quote reference is automatically linked to the institutional customer. Staff may change the link only to another Approved/Sent quote owned by the same customer.
- Quote drawer: **Summary**, **Items & Pricing**, **Documents**, **Approvals**, **History**. The Award tab and transitions have been retired.
- Approvals display the approving user's **name**, not their UUID.
- The Documents tab contains a clickable PDF attachment-style preview with **Download** and **Send** actions. The controlled quotation PDF is kept in private Supabase Storage with a SHA-256 integrity fingerprint and immutable version path.
- Sending uses the server-authorized Resend endpoint and records provider acceptance; no direct client-side status spoofing is allowed.

## Price authority

For institutional order creation: existing effective approved commercial agreement, otherwise linked **Approved/Sent** quotation containing that product within the requested delivery date range, otherwise institutional catalog price. Order unit prices are system-controlled and immutable after insertion. An approved quote that is **not linked** to that customer does not override the institutional fallback.

See [PHASE_3_ORDERS_PRICING_INTEGRATION.md](./PHASE_3_ORDERS_PRICING_INTEGRATION.md) for schema, migration order, pricing precedence, testing and release requirements.

## Verification

Migration and transactional integration checks were performed in local Supabase with fixture rollback. Existing TypeScript, business rules and PDF contract tests passed. A controlled Resend simulator exercise accepted the PDF attachment. Hosted migrations, production deployment and customer-facing browser QA remain separate release steps.
