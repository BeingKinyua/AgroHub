# Dashboard Persistent UI Refresh (23 December 2026)

## Scope
Read-only UI/data binding changes on `feature/phase-3-orderui`. Preserves all API handlers, database migrations, RLS/RBAC policies, financial mutation workflows, fonts, brand assets, design tokens and palette. Existing backend calculations remain authoritative.

## Implemented
- [x] Dashboard New order button opens the same modal and creation contract used by the Orders page, without navigating.
- [x] Persistent Finance snapshot powers MTD invoice totals, customer receivables, overdue balances, supplier payables and seven-day due balances.
- [x] Persistent Orders snapshot powers monthly order count, outstanding order count and average order value (within the existing latest-100 order window).
- [x] Gross profit card is explicitly unavailable: persistent finance read contract does not return purchase-cost basis. On-time delivery remains unavailable without a target delivery time.
- [x] Revenue trend uses actual issued invoices in the finance snapshot, with profit intentionally unavailable.
- [x] Dashboard Action Center now uses authenticated confirmed orders, ready-to-invoice handoffs, overdue invoices, due supplier payables and expiring inventory batches; old demonstration queues are not included in its displayed action list.
- [x] Topbar notifications display authenticated confirmed orders, finance handoffs, overdue receivables, and inventory expiry risk. Legacy seeded notification items are excluded from this menu.
- [x] Read-only feeds refresh upon page open, visibility/focus, successful order creation and approximately every 60 seconds.
- [x] Refresh failures display unavailable states, not legacy numbers.
- [x] Existing Order UI now accepts a modal-only mode so its create command, validation, selected-customer location and idempotency are reused without duplication.

## Existing backend limitations
- The fulfillment snapshot exposes the latest 100 orders. Monthly counts and average order values are limited to those records. A greater-than-or-equal indicator is shown if the cap is reached; this is not an all-history total.
- Finance and inventory follow their existing read-model coverage and pagination. Expiry alerts are based on a page of up to 50 eligible expiring batches. These are not exhaustive real-time alerts.
- Updates are near-real-time polling/on-focus snapshots, not Supabase Realtime subscriptions. Realtime streaming or durable notification read/unread requires an approved backend change.
- The persisted finance snapshot lacks invoice-level cost basis for verified gross profit calculations. Gross profit is unavailable rather than calculated from unrelated demo data.
- Delivery target time is absent from the current contract. No on-time rate is fabricated.
- Local/browser-only alert read state remains unchanged for new live alerts.
- Other historical analytics and business-insights sections of the dashboard may still use legacy BOS state, outside the requested summary-card and Action Center conversion.

## Verification
- [ ] TypeScript `npm run lint`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] GitHub Verify workflow
- [ ] GitHub Finance regression workflow
- [ ] Git local/remote SHA equality
- [ ] Authenticated visual walkthrough across breakpoints/themes
