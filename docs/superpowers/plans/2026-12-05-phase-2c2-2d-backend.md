# AgroHub Phase 2C.2 and 2D Implementation Plan

## Execution status

Core authentication/action hardening, user and profile APIs, local migration, product image cleanup, and a nine-role RLS/permission check are implemented. Verification passed for unit tests, TypeScript, production build, local migration application, and the authenticated RLS suite. Remaining certification is recorded in [the implementation status](../status/2026-12-05-phase-2c2-2d-backend.md): clean replay is deferred to avoid resetting local data; HTTP API lifecycle tests, broader supplier/order RLS coverage, and dashboard metric persistence remain future work.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Certify authentication/RBAC/products backend behavior and make user invitations, profile edits and account administration persist through secure Supabase APIs.

**Architecture:** Retain current Next.js App Router, shared operator identity, database RBAC, Supabase request-scoped clients, and Products routes. Add narrow server-only Auth Admin and Resend services with dedicated user/profile routes; use additive Postgres migrations for audit and policy changes. Wire only existing user/profile UI to these APIs.

**Tech Stack:** Next.js 16, TypeScript, Supabase Auth/Postgres/RLS/Storage, `@supabase/ssr`, `@supabase/supabase-js`, Resend, Zod, jiti.

**Spec:** `docs/superpowers/specs/2026-12-05-phase-2c2-2d-backend-design.md`

## Global Constraints

- Work directly on `feature/phase-2-authentication`; do not merge, push, reset, rebase, or rewrite commits.
- Use local Supabase only; never run `supabase db push`, change hosted settings, or reset/delete existing local data.
- Create additive migrations with the installed Supabase CLI; do not edit historical migrations.
- Never expose service-role credentials, trust user metadata for authorization, accept client-provided audit actors, or bypass RLS for ordinary business CRUD.
- Do not introduce public self-registration or redesign existing UI/screens.
- Preserve pre-existing user changes in `.env.example`, `package.json`, and `package-lock.json`; replace any credential-like example value with a placeholder.

## Review Focus

- Supabase infrastructure errors must remain 503 rather than masquerading as missing identity (identity unit tests).
- Unknown action names, extra/malformed status details, and unauthorized transitions must be rejected (action permission tests).
- Duplicate invites and Resend failures must not leave misleading UI success or unsafe orphan profiles (user service/API tests).
- Self-profile edits must not change roles/status or another user's fields (API authorization tests).
- Suspending an operator must block existing sessions through database status checks (local authenticated RLS tests).

---

### Task 1: Identity failure diagnostics and audit actor foundation

**Files:** `src/lib/auth/server-identity.ts`, `src/lib/auth/authorize-server-operation.ts`, identity tests; additive migration and focused server helper for audit schema/writer if needed.

**Interfaces:** Preserve `getCurrentOperator(): Promise<OperatorResolution>` and its `401 | 403 | 503` result contract.

- [ ] Test unauthenticated, missing profile, inactive profile, and profile/role query failure mappings and safe structured diagnostics.
- [ ] Ensure all protected API routes use shared identity/authorization helpers; diagnose any exception routes.
- [ ] Extend the existing audit schema additively only for missing actor/request metadata; prevent authenticated direct writes.
- [ ] Add tests that audit actor derives from the verified operator and secret fields are excluded.
- [ ] Run identity and audit unit tests.

### Task 2: Permission catalogue and action preflight certification

**Files:** `src/lib/auth/action-permissions.ts`, `src/app/api/bos/action/route.ts`, existing auth/action tests, permission consistency test.

- [ ] Add failing tests for strict detail validation and status/conditional action cases.
- [ ] Compare `ALL_PERMISSIONS`, action requirements, migration seeds, and local role/permission data without silently granting permissions.
- [ ] Make preflight response explicitly state `authorized: true`, `persisted: false`; keep unknown/malformed operations rejected and status codes safe.
- [ ] Add a local permission consistency command and run it.

### Task 3: Security policy and storage certification

**Files:** additive migration only if required, authenticated RLS integration suite, test runner/config.

- [ ] Inventory all exposed tables, views, SECURITY DEFINER functions, UPDATE policies, and `product-images` policies.
- [ ] Test nine roles on relevant users/roles/role_permissions/products/history/stock/suppliers/orders/audit/storage operations using authenticated local sessions.
- [ ] Fix only confirmed policy/function/storage issues additively, with explicit `search_path` and least privilege.
- [ ] Run local migration validation and the role matrix without resetting local data.

### Task 4: Product lifecycle and image cleanup

**Files:** `src/app/api/bos/products/route.ts`, product image service, product page/context, product unit and RLS tests; additive migration if needed.

- [ ] Add RED tests for archive/restore idempotence, dependency-safe hard delete, and image replacement cleanup only after successful persistence.
- [ ] Implement focused API/service changes while retaining authenticated RLS product writes and committed-write handling.
- [ ] Run product unit tests and authenticated local RLS tests.

### Task 5: Product and dashboard metric provenance

**Files:** product/dashboard query service and current dashboard/product stats consumers; tests/docs.

- [ ] Trace each displayed metric to a persisted table or existing fixture source.
- [ ] Add tests for database-derived product/stock figures and explicit unavailable/provenance state for unsupported order metrics.
- [ ] Wire only metrics supported by persisted data; do not fabricate zeros or migrate unrelated business modules.

### Task 6: Server-only Supabase admin and Resend invitation services

**Files:** `src/lib/supabase/admin.ts` (or repository equivalent), `src/lib/email/invitations.ts`, environment example, package metadata only if dependency is genuinely absent, service tests.

- [ ] Test server-only credential validation and Resend delivery failure handling without exposing action links/tokens in logs.
- [ ] Use Supabase Auth `generateLink` with invite type and approved callback, then send its action link through Resend; never allow public signup.
- [ ] Replace credential-like values in `.env.example` with placeholders and document required server-only variables.
- [ ] Add safe compensation/diagnostics for partial failures and run invitation service tests.

### Task 7: User directory, invite, resend, status and revocation APIs

**Files:** new `src/app/api/bos/users/route.ts` and item route, validation/service modules, migration only if schema requires it, API tests.

- [ ] Test authorization, validation, duplicate email/role, success, resend expiry, status transitions, and revocation.
- [ ] Implement list/create/patch endpoints using `administration.users.view/create/edit`; verify caller with `authorizeServerOperation` before service-role operations.
- [ ] Persist `public.users` profile fields and verified inviter; status/revocation blocks sessions through active-profile checks and Auth Admin ban where needed.
- [ ] Return safe structured errors and only report invite success after both profile and email workflow succeed.
- [ ] Run API tests and local authenticated RLS/admin integration tests.

### Task 8: Profile read/edit persistence and audit

**Files:** `src/app/api/bos/profile/route.ts`, profile service/tests, additive audit migration if needed.

- [ ] Test self-edit field allowlist and denial of role/status/id/email mutation; test admin-only edits of other profile records.
- [ ] Implement authenticated self GET/PATCH and permission-checked admin profile edit.
- [ ] Persist profile and audit changes together where possible; use verified actor identity and safe before/after fields.
- [ ] Run profile tests and local API integration.

### Task 9: Connect existing screens and remove fixture-only success paths

**Files:** `src/lib/services/bos-context.tsx`, `src/app/(protected)/administration/users/page.tsx`, `src/app/(protected)/profile/page.tsx`, related tests.

- [ ] Add failing behavior tests for API failure leaving UI state unchanged and success refreshing persisted records.
- [ ] Load directory/profile from APIs and update local state only after successful mutation responses.
- [ ] Wire invite, resend, revoke/status, admin editing, and self-profile edit to APIs using current components and feedback.
- [ ] Preserve styles, navigation, dashboard, and unrelated workflows; run UI/service tests.

### Task 10: Migration/config/release gate and full verification

**Files:** package scripts, local-only test scripts, `supabase/config.jsonc`, implementation plan/status documentation.

- [ ] Validate the existing JSONC config with current CLI; do not convert it to TOML.
- [ ] Add repeatable checks for unit tests, permission consistency, RLS, lint, build and local migrations.
- [ ] Run all suites and `git diff --check`; ensure no unrelated/untracked user edits are overwritten.
- [ ] Update documentation with implemented/deferred coverage and remaining fixture-backed modules.
