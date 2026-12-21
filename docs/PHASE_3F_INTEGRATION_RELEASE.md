# Phase 3F: Integration, Stabilization, and Release Readiness

## Purpose
Integrate the cumulative Phase 2/3 application into a shared development baseline, verify a fully local PostgreSQL migration chain, and establish reliable CI and production-release gates. No hosted Supabase data or schema is modified during this phase without a separate verified release procedure.

## Branch ancestry
`feature/phase-3-finances` contains `feature/phase-3-fulfillment`, which contains `feature/phase-3-inventory`, suppliers, and the Phase 2 authentication lineage. Work began from finance commit `fda9b67`. A dedicated `feature/phase-3f-integration` branch was created with a clean working tree.

## Checklist and evidence
- [x] Locate local repository and inspect origin and current branch; worktree clean before changes.
- [x] Verify cumulative feature-branch ancestry: origin/develop and origin/feature/phase-2-authentication are ancestors of finance head.
- [x] Identify two pending Phase 3E migrations in local Supabase: `20261218190622` and `20261218192311`.
- [x] Apply both migrations to the **local** Supabase stack using `supabase migration up --local`; CLI reported local database up to date.
- [x] Rerun rollback-only Phase 3E SQL functional suite: **92 passed, 0 failed**.
- [x] Rerun rollback-only Phase 3E SQL security suite: **21 passed, 0 failed**.
- [x] Run full `npm test` on the integration branch: process exited 0, including 85/85 business-rule assertions, 57 fulfillment, 49 sourcing, 80 finance, and additional contract suites.
- [x] Local TypeScript check, full regression suite, and Next.js production build completed with exit code 0.
- [x] First integration-branch GitHub `Verify` CI passed including fresh migration replay.
- [x] Finance CI exposed UTC/Nairobi midnight date mismatch in the authenticated customer-statement test; fixed the test fixture date helper, added boundary regression checks. Awaiting CI rerun.
- [x] Explicitly label legacy-data routes in the application shell to prevent misleading financial/operational use; remaining legacy state migration is still pending.
- [ ] Execute authenticated HTTP end-to-end tests against local Supabase and Next.js.
- [ ] Run all applicable earlier-phase integration and concurrency suites.
- [ ] Audit and remove production-facing legacy mock-state dependencies.
- [ ] Validate deployment environment and hosted database isolation.
- [ ] Integrate into `develop`, promote to `staging`, and validate before `main`.
- [ ] Confirm GitHub CI green on the integrated commit and local/remote SHA equality.
- [ ] Production release smoke tests, disaster recovery, and rollback exercise.

## Release blockers and constraints
- Production Vercel preview builds previously failed because `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` was absent. Do not put privileged keys in `NEXT_PUBLIC_` variables.
- The hosted database schema could not be verified in the prior audit because of a connection timeout. Do not apply migrations remotely until the backup/recovery state and expected migration history are established.
- Legacy dashboard modules may still use `useBos()` seeded state. Do not treat them as authoritative business data.
- Internal commercial invoices are not KRA eTIMS fiscal documents. Supplier payouts still require independent approval controls.

## Release rule
Never declare Phase 3F production-ready solely because tests pass locally. Hosted schema reconciliation, safe environment configuration, UI workflow tests, backup/restore and production smoke verification are separate gates.
