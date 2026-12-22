export type OperatorAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: "missing-profile" | "inactive-profile" };

export type AuthResolutionFailure = {
  status: 401 | 503;
  reason: "unauthenticated" | "auth-unavailable";
};

/** Treat credential rejection as unauthenticated, but keep outages and rate
 * limiting distinguishable so the application does not misreport valid users. */
export function classifyAuthResolutionFailure(error: unknown): AuthResolutionFailure {
  const status = typeof error === "object" && error !== null && "status" in error
    ? Number(error.status)
    : undefined;
  if (
    status &&
    status >= 400 &&
    status < 500 &&
    status !== 429
  ) {
    return { status: 401, reason: "unauthenticated" };
  }

  return { status: 503, reason: "auth-unavailable" };
}

export function safeAuthErrorCode(error: unknown): string | undefined {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
  return code && /^[a-z0-9_]{1,64}$/i.test(code) ? code : undefined;
}

export function evaluateOperatorAccess(
  status: string | null | undefined,
): OperatorAccessDecision {
  if (status === "Active") return { allowed: true };
  if (!status) return { allowed: false, reason: "missing-profile" };
  return { allowed: false, reason: "inactive-profile" };
}

export function hasDatabasePermission(
  requiredPermission: string,
  grantedPermissions: readonly string[],
): boolean {
  return grantedPermissions.includes(requiredPermission);
}
