import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { InternalUser } from "@/types/domain/bos";

type UserRow = {
  id: string;
  email: string;
  full_name: string;
  nickname: string | null;
  role_id: string;
  status: InternalUser["status"];
  department: string;
  branch: string;
  phone: string | null;
  invited_by: string | null;
  last_active_at: string | null;
};

export async function loadInternalUsers(admin: SupabaseClient): Promise<InternalUser[]> {
  const { data, error } = await admin
    .from("users")
    .select("id,email,full_name,nickname,role_id,status,department,branch,phone,invited_by,last_active_at")
    .order("created_at", { ascending: false });
  if (error) throw error;

  const rows = (data ?? []) as UserRow[];
  const roleIds = [...new Set(rows.map((row) => row.role_id))];
  const inviterIds = [...new Set(rows.flatMap((row) => row.invited_by ? [row.invited_by] : []))];
  const [rolesResult, invitersResult] = await Promise.all([
    roleIds.length
      ? admin.from("roles").select("id,name").in("id", roleIds)
      : Promise.resolve({ data: [], error: null }),
    inviterIds.length
      ? admin.from("users").select("id,full_name").in("id", inviterIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (rolesResult.error) throw rolesResult.error;
  if (invitersResult.error) throw invitersResult.error;

  const roles = new Map((rolesResult.data ?? []).map((role: { id: string; name: string }) => [role.id, role.name]));
  const inviters = new Map((invitersResult.data ?? []).map((user: { id: string; full_name: string }) => [user.id, user.full_name]));

  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    nickname: row.nickname || row.full_name.trim().split(/\s+/)[0] || row.full_name,
    roleId: row.role_id,
    roleName: roles.get(row.role_id) ?? "Unassigned Role",
    status: row.status,
    department: row.department,
    branch: row.branch,
    phone: row.phone ?? "",
    lastActiveAt: row.last_active_at ? new Date(row.last_active_at).toLocaleString() : "Not recorded",
    invitedBy: row.invited_by ? (inviters.get(row.invited_by) ?? "Former operator") : "System",
  }));
}

export function userServiceErrorStatus(error: unknown): 400 | 403 | 404 | 409 | 503 {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
  if (code === "42501") return 403;
  if (code === "P0002") return 404;
  if (code === "23505") return 409;
  if (code === "23503" || code === "22023") return 400;
  return 503;
}
