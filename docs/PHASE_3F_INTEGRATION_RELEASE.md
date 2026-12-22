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
- [x] Finance CI exposed UTC/Nairobi midnight date mismatch in the authenticated customer-statement test; corrected the fixture date helper, added boundary tests, and passed rerun [#50905962770](https://github.com/BeingKinyua/AgroHub/actions/runs/50905962770). [Verify #50905962799](https://github.com/BeingKinyua/AgroHub/actions/runs/50905962799) also passed.
- [x] Explicitly label legacy-data routes and the global-search modal in the application shell to prevent misleading financial/operational use; remaining legacy state migration is still pending.
- [x] Isolated GitHub finance HTTP E2E test passed on commit `fabbf5d` after the Nairobi-calendar correction (includes authorized pages, source-aware fulfillment, 80 finance/POD assertions and fixture cleanup).
- [ ] Local-device authenticated HTTP E2E rerun; device-side execution approval is still pending. CI equivalent passed.
- [x] Rerun local Phase 3C inventory SQL functional/security/rollback checks: 194 assertions, 0 reported failures across nine scripts.
- [x] Rerun local Phase 3D fulfillment SQL: 51 functional and 20 authorization checks, all passed.
- [x] Execute local two-session concurrency suites: Phase 3C picking **10/10**, Phase 3C stock controls **10/10**, Phase 3D fulfillment **8/8**, with fixture cleanup (28/28).
- [ ] Run remaining authenticated local HTTP suites using authorized device-side credentials; the equivalent finance HTTP suite passed in isolated GitHub CI.
- [x] Audit legacy UI state references and disclose demo figures on affected pages and global search.
- [ ] Replace the remaining production-facing legacy mock-state dependencies with persisted read/write services.
- [x] Inspect Vercel environment-variable target metadata without decrypting values; preview lacks the required public publishable key.
- [x] Restrict existing `SUPABASE_SERVICE_ROLE_KEY` Vercel variable to production only; the privileged key is no longer scoped to preview.
- [ ] Establish isolated preview database and safe public credentials, then validate Vercel preview and hosted database migration state.
- [ ] Integrate into `develop`, promote to `staging`, and validate before `main`.
- [x] GitHub [Verify #50905962799](https://github.com/BeingKinyua/AgroHub/actions/runs/50905962799) and [Finance #50905962770](https://github.com/BeingKinyua/AgroHub/actions/runs/50905962770) passed on commit `fabbf5d`, including fresh migration replay and authenticated HTTP checks.
- [ ] Confirm final documentation/UI adjustment commit CI and local/remote SHA equality.
- [ ] Production release smoke tests, disaster recovery, and rollback exercise.

## Release blockers and constraints
- Verified Vercel environment metadata: `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is configured for **production only**, not preview, explaining preview prerender failures. The `SUPABASE_SERVICE_ROLE_KEY` was previously available in preview; Phase 3F restricted this variable to production only. Review all other preview credentials for isolation before attempting any preview deployment. Never copy production credentials into preview or put privileged keys in `NEXT_PUBLIC_` variables.
- The hosted database schema could not be verified in the prior audit because of a connection timeout. Do not apply migrations remotely until the backup/recovery state and expected migration history are established.
- Legacy dashboard modules may still use `useBos()` seeded state. Do not treat them as authoritative business data.
- Internal commercial invoices are not KRA eTIMS fiscal documents. Supplier payouts still require independent approval controls.

## Release rule
Never declare Phase 3F production-ready solely because tests pass locally. Hosted schema reconciliation, safe environment configuration, UI workflow tests, backup/restore and production smoke verification are separate gates.
