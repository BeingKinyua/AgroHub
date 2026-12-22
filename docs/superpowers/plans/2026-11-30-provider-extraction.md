# Provider Extraction Implementation Plan

> **For agentic workers:** Execute this plan natively in this session. Keep the existing `useBos()` consumer contract throughout the extraction.

**Goal:** Separate authentication and global UI state from the operational BOS context without changing current page behavior.

**Architecture:** Add dedicated auth and UI providers, composed by one app-level provider. `BosProvider` remains a business-state provider and compatibility facade; its returned `useBos()` shape continues to include auth and UI values so existing screens and actions remain unchanged.

**Tech Stack:** Next.js App Router, React Context, Supabase SSR browser client, TypeScript.

**Spec:** Referenced ChatGPT conversation “AgroHub BOS (5)” architecture proposal and the current user request.

## Global Constraints

- Preserve existing login, logout, recovery, role, UI, operational data, and mutation behavior.
- Keep the existing Supabase client and internal profile mapper.
- Do not introduce a state-management dependency.
- Keep `useBos()` source-compatible for existing pages during this first extraction.

## Review Focus

- Reset-password visits must not require an active internal profile.
- Non-reset routes must continue restoring only active internal users.
- Logout failures must continue surfacing through the existing toast behavior.
- Theme and dashboard preferences must retain their current local-storage keys and defaults.
- Toast consumers must continue receiving the same methods and item shape.

---

### Task 1: Extract authentication state and operations

**Files:**
- Create: `src/providers/auth-provider.tsx`
- Modify: `src/lib/services/bos-context.tsx`
- Modify: `src/providers/app-providers.tsx`
- Modify: `src/app/layout.tsx`

- [x] Move Supabase session hydration, active-profile validation, sign-in, and local sign-out into `AuthProvider`.
- [x] Keep auth audit entries and existing toast behavior in the BOS compatibility facade.
- [x] Compose `AuthProvider` with `BosProvider` through `AppProviders` and preserve every existing `useBos()` auth property.

### Task 2: Extract global UI state

**Files:**
- Create: `src/providers/ui-provider.tsx`
- Modify: `src/lib/services/bos-context.tsx`
- Modify: `src/providers/app-providers.tsx`

- [x] Move theme, demo mode, toast state, and dashboard widget preferences into `UiProvider`.
- [x] Preserve the existing storage keys, defaults, public value names, and notification behavior.
- [x] Compose the UI provider above auth and BOS providers and spread the same UI values through `useBos()`.

### Task 3: Verify the extraction

- [x] Run `npm run lint` and `npm run build`.
- [x] Review `git diff --check` and confirm page call sites still use the existing contract.
