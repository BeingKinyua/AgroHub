# Phase 2B Identity and Protected Routes Implementation Plan

> **For agentic workers:** Execute this plan natively in this session. Preserve the existing login and recovery flows.

**Goal:** Require a verified Supabase identity and an Active AgroHub profile for protected pages and BOS APIs.

**Architecture:** Keep Proxy responsible for refreshing Supabase cookies. Resolve the verified user and `public.users` profile in a server-only identity helper; protected layouts and Route Handlers independently call it. The database remains the authority for profile status and role permissions.

**Tech Stack:** Next.js 16 App Router, Supabase SSR, Supabase RLS, TypeScript, existing jiti test suite.

**Spec:** Referenced ChatGPT conversation “AgroHub BOS (5)”, Phase 2B.

## Global Constraints

- Require `Active` account status for BOS access.
- `public.users` remains authoritative for identity profile, status, and role assignment.
- Do not rely on React state, request body identity, or editable Auth metadata for authorization.
- Keep `/login`, `/forgot-password`, and `/reset-password` publicly accessible.
- API handlers independently authenticate and authorize callers.

## Review Focus

- Missing or invalid session redirects protected pages to `/login` and returns API 401.
- Missing, Invited, Suspended, or Disabled profiles cannot use the BOS and return API 403.
- Database lookup failures fail closed as server errors, not as successful authorization.
- Request body actor identifiers never override verified identity.
- Recovery routes remain outside the protected layout.

---

### Task 1: Server identity and access rules

**Files:**
- Create: `src/lib/auth/identity-access.ts`
- Create: `src/lib/auth/server-identity.ts`
- Create: `src/lib/services/__tests__/auth-access.test.ts`
- Modify: `src/lib/services/__tests__/business-rules.test.ts`

- [x] Test access decisions for Active, missing, and each non-Active profile status, plus database permission membership.
- [x] Implement a server-only verified identity resolver using `auth.getUser()` and `fetchInternalUserProfile()`.

### Task 2: Protected layout and client identity handoff

**Files:**
- Modify: `src/app/(protected)/layout.tsx`
- Modify: `src/components/layout/AppShell.tsx`

- [x] Resolve identity server-side before rendering the protected shell; redirect denied requests to `/login`.
- [x] Seed the existing client auth context with the server-resolved profile while retaining `useBos()` compatibility.

### Task 3: Independent API authorization

**Files:**
- Modify: `src/app/api/bos/action/route.ts`
- Modify: `src/app/api/ai/brief/route.ts`

- [x] Require the verified Active profile in each handler.
- [x] Check BOS action permissions against `public.role_permissions`; ignore any body-supplied actor identity.
- [x] Build the AI brief role permission set from the database rather than demo users or static fixtures.

### Task 4: Verify Phase 2B behavior

- [x] Run `npm test` and `npm run lint`.
- [x] Run the production build and confirm protected pages are server rendered while recovery pages remain public.
- [x] Review `git diff --check`.
- [ ] Run unauthenticated and four-account runtime API checks. The local server port was reserved, but loopback requests were unreachable from this execution environment.
