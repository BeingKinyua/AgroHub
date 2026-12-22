# Phase 3 UI: Consistency and UX amendments

## Scope
UI-only amendments based on the module audit. Preserves AgroHub's existing font families, type scale, color tokens, identity, business rules, routes, Supabase API behavior, permissions, and database schema. No migration or backend service is changed.

## Implemented
- [x] Branch `feature/phase-3-ui` created from the latest verified Phase 3F integration commit `f081f91`.
- [x] Phase 3E Finance, Invoices, and Payments: shared PageHeader, KPI, StatusBadge, EmptyState, ui-field, ui-button and ui-table conventions adopted instead of locally restyled equivalents. Existing transaction forms and requests remain unchanged.
- [x] Shared PageHeader layout now safely accommodates long headings on small screens throughout the application.
- [x] GitHub Verify and Finance workflows recognize the new UI branch.
- [x] Finance navigation: shared `ui-tab` with `aria-current` for the active workspace and more consistent spacing.
- [x] Finance notices: shared semantic status tokens and accessible status/alert roles, preserving operation text.
- [x] Customers: show the filtered record count adjacent to the directory; creation behavior unchanged.
- [x] Fleet & Drivers: remove duplicate breadcrumb already owned by AppShell, clear irrelevant search when changing tab, and allow wide desktop tables to scroll horizontally on narrow widths.
- [x] Reports: expose result count for the selected reporting period; preserve existing legacy report data and calculations.
- [x] Approvals: prevent simultaneous duplicate button submission while an action is pending; clarify that visual risk guidance is illustrative. Authorization and approval operations unchanged.
- [x] Documents: accurately label the existing metadata-indexing operation; remove misleading claims of actual file upload, private bucket verification, signed PDFs, checksum validation, and durable file deletion. Legacy operations unchanged.

## Out of scope / follow-up
- [ ] Persistence, RLS and RBAC changes.
- [ ] Documents real upload, storage, checksums, verification lifecycle.
- [ ] Persisted customers, fleet, approvals and reports integration.
- [ ] Full authenticated browser walkthrough across breakpoints and themes (must be verified separately).
- [ ] Additional visual refinement after user review.

## Verification gates
- [ ] Git diff contains only UI components/pages and this document.
- [ ] `npm run lint` (`tsc --noEmit`).
- [ ] `npm test`.
- [ ] `npm run build`.
- [ ] GitHub CI.
- [ ] Local / remote branch SHA parity.
