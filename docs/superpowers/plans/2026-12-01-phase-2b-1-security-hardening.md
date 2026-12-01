# Phase 2B.1 Security Hardening Plan

> **For agentic workers:** Execute this plan in the current checkout. Keep the existing UI behavior and `useBos()` consumer contract.

**Goal:** Close the authorization gaps identified in the Phase 2B audit before Phase 2C.

**Architecture:** Make BOS action permissions a server-controlled mapping from stable operation IDs to database permission requirements. Fail closed on every missing, denied, or unreachable authorization result. Keep AuthProvider as the owner of client identity, synchronize it from Supabase auth events, and expose only narrow profile-edit operations rather than a general state setter.

**Tech Stack:** Next.js 16 App Router, Supabase JS/SSR, React Context, TypeScript, existing jiti test suite.

**Spec:** Referenced ChatGPT conversation “AgroHub BOS (5)”, Phase 2B audit, section “Phase 2B.1 — Security hardening”.

## Global Constraints

- An operation cannot proceed unless server authorization succeeds.
- The server, not request data, determines required permissions.
- The database remains authoritative for active permissions and account status.
- Do not change the current UI or the existing `useBos()` contract.
- Keep profile recovery routes outside protected application routes.

## Review Focus

- Network errors, malformed responses, and non-2xx authorization responses deny the client operation.
- Missing or unknown operation IDs never authorize a request.
- Operation IDs map to their server-owned permission requirement, regardless of extra request fields.
- Dynamic order, inventory, procurement, and collection operations use validated parameters to resolve the correct server permission.
- Auth callbacks do no Supabase I/O inline and stale sessions clear client identity.
- Client profile updates cannot change user ID, email, status, role, or permissions.

---

### Task 1: Server-controlled operation authorization

**Files:**
- Create: `src/lib/auth/action-permissions.ts`
- Create: `src/lib/auth/action-client.ts`
- Modify: `src/app/api/bos/action/route.ts`
- Modify: `src/lib/services/bos-context.tsx`
- Create: `src/lib/services/__tests__/action-authorization.test.ts`
- Modify: `src/lib/services/__tests__/business-rules.test.ts`

- [x] Test operation-to-permission mapping, unknown operations, and fail-closed network/HTTP responses.
- [x] Replace caller-supplied permission checks with operation IDs and server-owned permission rules.
- [x] Stop client-side mutations when the server cannot verify authorization; show a useful error toast.

### Task 2: Consistent database-backed permission state

**Files:**
- Modify: `src/lib/services/bos-context.tsx`

- [x] Make `activePermissions` use the profile’s database-resolved permissions.

### Task 3: Auth synchronization and narrow identity API

**Files:**
- Modify: `src/providers/auth-provider.tsx`
- Modify: `src/lib/services/bos-context.tsx`
- Modify: `src/components/layout/AppShell.tsx`
- Modify: `src/app/(protected)/layout.tsx`

- [x] Subscribe to Supabase auth events and refresh profile state outside the synchronous event callback.
- [x] Remove the general-purpose client identity setter and the AppShell hydration bridge.
- [x] Expose only the profile detail fields needed by the existing profile editor.

### Task 4: Verify

- [x] Run focused tests, `npm test`, `npm run lint`, `npm run build`, and `git diff --check`.
- [ ] Record that runtime API and four-account checks remain a separate local integration step if the local Supabase stack is unavailable.
