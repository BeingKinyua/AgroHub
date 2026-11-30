// This keeps the database-to-application identity mapping out of the already large BosProvider.
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_ROLES } from "@/lib/permissions/rbac";
import type { AccountStatus, InternalUser } from "@/types/domain/bos";

interface InternalUserRow {
  id: string;
  email: string;
  full_name: string;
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
): Promise<{ user: InternalUser | null; error: string | null }> {
  const { data, error } = await supabase
    .from("users")
    .select(
      "id, email, full_name, role_id, status, department, branch, phone, invited_by, last_active_at",
    )
    .eq("id", authUserId)
    .maybeSingle();

  if (error) {
    return { user: null, error: error.message };
  }

  if (!data) {
    return {
      user: null,
      error: "No internal operator profile is associated with this account.",
    };
  }

  const row = data as unknown as InternalUserRow;
  const role = DEFAULT_ROLES.find((item) => item.id === row.role_id);

  const fullName = row.full_name.trim();

  return {
    user: {
      id: row.id,
      email: row.email,
      fullName,
      nickname: fullName.split(/\s+/)[0] || fullName,
      roleId: row.role_id,
      roleName: role?.name ?? "Unassigned Role",
      status: row.status as AccountStatus,
      department: row.department,
      branch: row.branch,
      phone: row.phone ?? "",
      lastActiveAt: row.last_active_at
        ? new Date(row.last_active_at).toLocaleString()
        : "Not recorded",
      invitedBy: row.invited_by ?? "Administrator",
    },
    error: null,
  };
}
