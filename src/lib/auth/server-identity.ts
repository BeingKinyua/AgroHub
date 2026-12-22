import "server-only";
import type { User } from "@supabase/supabase-js";
import { fetchInternalUserProfile } from "@/lib/services/auth-profile";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { InternalUser } from "@/types/domain/bos";
import {
  classifyAuthResolutionFailure,
  evaluateOperatorAccess,
  safeAuthErrorCode,
} from "./identity-access";

export type OperatorResolution =
  | {
      ok: true;
      authUser: User;
      profile: InternalUser;
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      reason: "unauthenticated" | "auth-unavailable" | "missing-profile" | "inactive-profile" | "profile-error";
      error: string;
    };

export async function getCurrentOperator(): Promise<OperatorResolution> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    const failure = classifyAuthResolutionFailure(authError);
    console.warn("[auth.identity] operator_resolution_failed", {
      stage: "auth_user_lookup",
      status: failure.status,
      reason: failure.reason,
      errorCode: safeAuthErrorCode(authError),
    });
    return {
      ok: false,
      status: failure.status,
      reason: failure.reason,
      error:
        failure.status === 401
          ? "Authentication is required."
          : "Unable to verify the authenticated session.",
    };
  }

  const { user: profile, error: profileError, reason: profileFailure } =
    await fetchInternalUserProfile(supabase, user.id);

  if (profileFailure === "query-error") {
    console.error("[auth.identity] operator_resolution_failed", {
      stage: "internal_profile_lookup",
      status: 503,
      reason: "profile_lookup_unavailable",
    });
    return {
      ok: false,
      status: 503,
      reason: "profile-error",
      error: "Unable to verify the operator profile.",
    };
  }

  const access = evaluateOperatorAccess(profile?.status);
  if (access.allowed === false) {
    console.info("[auth.identity] operator_access_denied", {
      stage: "internal_profile_validation",
      status: 403,
      reason: access.reason,
    });
    return {
      ok: false,
      status: 403,
      reason: access.reason,
      error:
        access.reason === "missing-profile"
          ? "No internal operator profile is associated with this account."
          : "This operator account is not active.",
    };
  }

  if (!profile) {
    return {
      ok: false,
      status: 403,
      reason: "missing-profile",
      error: profileError ?? "No internal operator profile is associated with this account.",
    };
  }

  return { ok: true, authUser: user, profile };
}

export function getOperatorRoleAccess(profile: InternalUser) {
  if (!profile.permissions) {
    return {
      role: null,
      permissions: [] as string[],
      error: "Unable to verify the operator role permissions.",
    };
  }

  return {
    role: { id: profile.roleId, name: profile.roleName },
    permissions: profile.permissions,
    error: null,
  };
}
