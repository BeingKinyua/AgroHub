# Phase 3 Order UI: Implementation and acceptance

## Scope and branch
- Branch: `feature/phase-3-orderui`, based on synchronized `feature/phase-3-ui` commit `2f6fda9`.
- Frontend UI/workspace only. No API endpoints, PostgreSQL migrations, authorization policies, financial transaction functions, font families, color tokens, or brand identity were changed.

## Implementation checklist
- [x] Replace the legacy sidebar Orders badge with an authenticated persistent fulfillment snapshot count.
- [x] Refresh sidebar count on focus, order refresh, and successful creation.
- [x] Do not show a falsely exact badge when the existing read model reaches its 100-record cap or the request fails.
- [x] Replace the Orders-specific part of the shared Phase 3D workbench with an independent Orders workspace. Fulfillment and Deliveries retain their existing operational interface.
- [x] Remove redundant five-link sub-navigation from Orders.
- [x] Move persistent Direct supplier sourcing presentation from Orders into the Fulfillment workspace without altering its service calls.
- [x] Place the existing create_order action behind a permission-aware Create Order modal. Keep the existing command shape, server authorization, idempotency, and retry behavior.
- [x] Show an order total preview using selected product quantities and unit prices.
- [x] Render a persistent Orders table with order number, customer, product count, order price, requested delivery date, status, expand control, and detail link.
- [x] Fetch selected order products through the existing authenticated fulfillment read endpoint with bounded parallelism and reuse returned data.
- [x] Animate expanded rows using the existing Motion library, with reduced-motion support and accessible expanded state.
- [x] Add a dedicated `/orders/[orderId]` record view with persistent order details, products, fulfillment quantities and workflow links.
- [x] Use existing dashboard/card primitives, KPI layout, status badges, input controls, and palette/typography tokens.
- [x] Add search, status filter, delivery sorting, and ten-row local pagination.
- [x] Extend the existing CI trigger and add frontend order presentation regression checks.

## Known contract limitations (intentionally not concealed)
1. **Order window and count**: The current `get_fulfillment_snapshot` RPC sends at most 100 recent orders. The table, filters, KPIs and client-side pagination operate within this window. If the window reaches 100, the UI explicitly discloses that it is not complete. The sidebar does not display a false exact open-order count in this situation. An exact all-history count and true server-side pagination require a subsequent authorized backend read-model extension.
2. **Product counts**: The snapshot includes product lines only for its selected order. Product counts and expansion for visible rows require separate read requests per order, with two concurrent requests at most, cached in the client component. This reuses the existing endpoint but can be network-intensive; a future backend list projection could include line counts.
3. **Delivery time**: Persistent customer orders expose a requested delivery date, not time. All UI surfaces display the date and explicitly mark time as not specified. Adding a real time requires a later contract/schema decision.
4. **Older direct-link orders**: Since the snapshot's order list is capped at 100, the detail route may be unable to render metadata for an older record even if the selected-order read returns its lines.
5. **Auth testing**: UI visibility follows existing server-provided `canCreateOrder`; backend authorization remains authoritative. Full browser testing requires a valid non-production authenticated account.

## Verification checklist
- [ ] TypeScript: `npm run lint`.
- [x] Presentation checks: `jiti src/components/orders/order-presentation.test.ts`: 14/14.
- [ ] Existing regression tests: `npm test` started; 85/85 core business assertions and early contract suites have passed; verify full exit status.
- [ ] Production build: `npm run build`.
- [ ] GitHub Verify workflow (typecheck/tests/build/fresh Supabase migration replay).
- [ ] GitHub Finance regression workflow.
- [ ] Local branch SHA equals remote SHA and worktree is clean.
- [ ] Authenticated UI walkthrough, mobile/tablet/desktop and both themes.

## No business behavior changes
The former Orders page exposed the same `create_order` action from `Phase3DWorkbench`. The new form uses that same action and payload contract. The direct-sourcing component is relocated visually to Fulfillment and retains its existing handlers. Finance, inventory, sourcing, dispatch and delivery rules remain unchanged.

## UI refinement follow-up (23 December 2026)
- [x] Match the Suppliers table's inner border, column padding, row rhythm and hover affordance.
- [x] Make order rows clickable and keyboard-activatable for the detail page; retain the independent accordion toggle.
- [x] Increase accordion padding and remove redundant preview title, secondary detail link, SKU text, and rounded product-table corners.
- [x] Remove duplicate KPI/bento cards from the individual order page; keep authoritative summary fields together.
- [x] Set delivery location from the selected customer's persisted `delivery_zone` and `county` through the existing authenticated Supabase browser client and RLS. The field is highlighted and read-only; a missing/inaccessible location blocks submission rather than falling back to Nairobi.
- [x] Show persisted Confirmed orders in the topbar notification list, linked to `/orders/[orderId]`, with local per-user read markers.
- [x] Surface confirmed persistent orders in the dashboard Action Center, linked to order details.
- [x] Refresh the confirmed-orders presentation feed on focus/visibility, on order-created events and while the application is open.
- [ ] Authenticated visual checks on desktop/mobile and both themes.

### Existing data limitations retained
- `public.customers` currently stores `delivery_zone` and `county`, not a full street/door address. The highlighted field accurately displays these two persisted fields, not a made-up street address.
- Topbar and Action Center order items are views derived from the latest-100 fulfillment snapshot. These are not persisted notification rows; read markers are local to each browser/user, and changes appear when the feed refreshes. The separate legacy notification system remains intact.
- Only `Confirmed` orders appear in the new action/notification feed. Their records remain linked to the persistent order detail view.
