import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { PermissionKey } from "@/types/domain/bos";
import { hasDatabasePermission } from "./identity-access";
import { getCurrentOperator } from "./server-identity";

export type AuthorizedServerOperation =
  | { ok: true; operator: Extract<Awaited<ReturnType<typeof getCurrentOperator>>, { ok: true }>; supabase: Awaited<ReturnType<typeof createSupabaseServerClient>> }
  | { ok: false; status: 401 | 403 | 503; error: string };

/** Resolves a fresh active identity, checks the server-resolved permission, and
 * returns a request-scoped Supabase client whose JWT remains subject to RLS. */
export async function authorizeServerOperation(
  permission: PermissionKey,
): Promise<AuthorizedServerOperation> {
  const operator = await getCurrentOperator();
  if (operator.ok === false) {
    return { ok: false, status: operator.status, error: operator.error };
  }

  if (!Array.isArray(operator.profile.permissions)) {
    return {
      ok: false,
      status: 503,
      error: "Unable to verify the operator's permissions.",
    };
  }

  if (!hasDatabasePermission(permission, operator.profile.permissions)) {
    return {
      ok: false,
      status: 403,
      error: `The operator lacks permission '${permission}'.`,
    };
  }

  return {
    ok: true,
    operator,
    supabase: await createSupabaseServerClient(),
  };
}
