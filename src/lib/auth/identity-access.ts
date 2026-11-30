export type OperatorAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: "missing-profile" | "inactive-profile" };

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
