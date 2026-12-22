# Phase 2C.2 and 2D progress

## Completed

- Identity resolution preserves 401/403/503 distinctions and emits safe diagnostics.
- The BOS action endpoint is explicitly an authorization preflight; action detail fields are strictly validated.
- Product post-write failures report committed resource IDs; archive/restore callers preserve committed outcomes.
- Product image replacement removes the previous object only after the database update commits; definite create failures remove the newly uploaded image.
- Added server-only Auth Admin and Resend adapters, invitations and resending, persistent self/admin profile APIs, status changes, invitation completion, and related UI wiring.
- Added an additive user/audit migration and applied it to the existing local Supabase database without resetting data.
- Expanded authenticated local RLS checks to all nine seeded roles, permission catalogue parity, sensitive write denials, inactive access, product access, and storage ownership.
- `npm run lint`, `npm test`, `npm run build`, `npm run test:products:rls`, migration application, and `git diff --check` passed.

## Deferred certification

- Clean migration replay was not run because it would reset local data; only the new additive migration was applied and verified on the existing database.
- Full HTTP API integration coverage for invitation/profile routes and product archive/restore was not added in this pass.
- The RLS suite focuses on representative required tables and product workflows; it is not a full nine-role-by-every-table matrix for suppliers and orders.
- Dashboard and order statistics remain based on existing fixture-backed business data; the Products page labels this provenance and marks unavailable stock data.
- Resend delivery and invite acceptance were not exercised against a real mail delivery credential; no external email was sent.
