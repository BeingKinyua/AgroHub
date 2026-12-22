// This keeps the database-to-application identity mapping out of the already large BosProvider.
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_ROLES } from "@/lib/permissions/rbac";
import type { AccountStatus, InternalUser, PermissionKey } from "@/types/domain/bos";

interface InternalUserRow {
  id: string;
  email: string;
  full_name: string;
  nickname: string | null;
  role_id: string;
  status: string;
  department: string;
  branch: string;
  phone: string | null;
  invited_by: string | null;
  last_active_at: string | null;
}

export async function fetchInternalUserProfile(
  supabase: SupabaseClient,
  authUserId: string,
): Promise<{
  user: InternalUser | null;
  error: string | null;
  reason?: "query-error" | "missing-profile";
}> {
  const { data, error } = await supabase
    .from("users")
    .select(
      "id, email, full_name, nickname, role_id, status, department, branch, phone, invited_by, last_active_at",
    )
    .eq("id", authUserId)
    .maybeSingle();

  if (error) {
    return { user: null, error: error.message, reason: "query-error" };
  }

  if (!data) {
    return {
      user: null,
      error: "No internal operator profile is associated with this account.",
      reason: "missing-profile",
    };
  }

  const row = data as unknown as InternalUserRow;
  const fallbackRole = DEFAULT_ROLES.find((item) => item.id === row.role_id);
  let roleName = fallbackRole?.name ?? "Unassigned Role";
  let permissions: PermissionKey[] | undefined;

  if (row.status === "Active") {
    const [roleResult, permissionResult] = await Promise.all([
      supabase.from("roles").select("name").eq("id", row.role_id).maybeSingle(),
      supabase
        .from("role_permissions")
        .select("permission_key")
        .eq("role_id", row.role_id),
    ]);

    if (roleResult.error || permissionResult.error || !roleResult.data) {
      return {
        user: null,
        error: "Unable to resolve the operator's database role and permissions.",
        reason: "query-error",
      };
    }

    roleName = roleResult.data.name;
    permissions = (permissionResult.data ?? []).map(
      (permission: { permission_key: string }) =>
        permission.permission_key as PermissionKey,
    );
  }

  const fullName = row.full_name.trim();

  return {
    user: {
      id: row.id,
      email: row.email,
      fullName,
      nickname: row.nickname?.trim() || fullName.split(/\s+/)[0] || fullName,
      roleId: row.role_id,
      roleName,
      status: row.status as AccountStatus,
      department: row.department,
      branch: row.branch,
      phone: row.phone ?? "",
      lastActiveAt: row.last_active_at
        ? new Date(row.last_active_at).toLocaleString()
        : "Not recorded",
      invitedBy: row.invited_by ?? "Administrator",
      permissions,
    },
    error: null,
  };
}
