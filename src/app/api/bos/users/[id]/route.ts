import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { userAdminUpdateSchema, userStatusSchema } from "@/lib/features/users/user-payload";
import { loadInternalUsers, userServiceErrorStatus } from "@/lib/features/users/user-service";
import { sendInvitationEmail } from "@/lib/email/invitations";

type RouteContext = { params: Promise<{ id: string }> };

function safeErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = String(error.code);
  return /^[a-z0-9_-]{1,64}$/i.test(code) ? code : undefined;
}

function getInvitationCallback() {
  const configuredUrl = process.env.APP_URL?.trim();
  if (!configuredUrl) throw new Error("APP_URL is not configured.");
  const baseUrl = new URL(configuredUrl);
  if (!("http:" === baseUrl.protocol || "https:" === baseUrl.protocol)) {
    throw new Error("APP_URL must use HTTP or HTTPS.");
  }
  return new URL("/auth/callback?next=%2Fcomplete-invitation", baseUrl).toString();
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ ok: false, error: "User not found." }, { status: 404 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ ok: false, error: "Invalid user update request." }, { status: 400 });
  }

  const status = userStatusSchema.safeParse(body);
  if (status.success) {
    const authorization = await authorizeServerOperation("administration.users.edit");
    if (authorization.ok === false) {
      return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
    }
    const admin = createSupabaseAdminClient();
    let directory: Awaited<ReturnType<typeof loadInternalUsers>>;
    try { directory = await loadInternalUsers(admin); } catch (error) {
      console.error("[bos.users] status_directory_load_failed", { userId: id, code: safeErrorCode(error) });
      return NextResponse.json({ ok: false, error: "Unable to load the current account state." }, { status: 503 });
    }
    const existing = directory.find((user) => user.id === id);
    if (!existing) return NextResponse.json({ ok: false, error: "User not found." }, { status: 404 });
    if (existing.id === authorization.operator.profile.id) {
      return NextResponse.json({ ok: false, error: "You cannot change your own account status." }, { status: 403 });
    }
    if (existing.status === status.data.status) {
      return NextResponse.json({ ok: true, user: existing, unchanged: true });
    }
    if (existing.status === "Invited" && status.data.status === "Active") {
      return NextResponse.json({ ok: false, error: "Pending invitations must be accepted from their invitation link." }, { status: 409 });
    }

    const { data: authUser, error: getAuthError } = await admin.auth.admin.getUserById(id);
    if (getAuthError || !authUser.user) {
      console.error("[bos.users] status_auth_lookup_failed", { userId: id, code: safeErrorCode(getAuthError) });
      return NextResponse.json({ ok: false, error: "Unable to verify this user's authentication account." }, { status: 503 });
    }

    const newBanDuration = status.data.status === "Suspended" || status.data.status === "Disabled"
      ? "876000h"
      : "none";
    const previousBanDuration = existing.status === "Suspended" || existing.status === "Disabled"
      ? "876000h"
      : "none";
    const { error: banError } = await admin.auth.admin.updateUserById(id, {
      ban_duration: newBanDuration,
    });
    if (banError) {
      console.error("[bos.users] status_auth_update_failed", { userId: id, code: safeErrorCode(banError) });
      return NextResponse.json({ ok: false, error: "Unable to update the authentication account status." }, { status: 503 });
    }

    const requestId = crypto.randomUUID();
    const { error } = await admin.rpc("update_internal_user_status", {
      p_actor_id: authorization.operator.profile.id,
      p_user_id: id,
      p_status: status.data.status,
      p_request_id: requestId,
    });
    if (error) {
      const { error: compensationError } = await admin.auth.admin.updateUserById(id, { ban_duration: previousBanDuration });
      console.error("[bos.users] status_persistence_failed", {
        requestId,
        code: safeErrorCode(error),
        compensationFailed: Boolean(compensationError),
        compensationCode: safeErrorCode(compensationError),
      });
      return NextResponse.json({ ok: false, error: "The account status could not be saved." }, { status: userServiceErrorStatus(error) });
    }

    let user: Awaited<ReturnType<typeof loadInternalUsers>>[number] | undefined;
    try { user = (await loadInternalUsers(admin)).find((item) => item.id === id); } catch (error) {
      console.error("[bos.users] status_hydration_failed", { requestId, code: safeErrorCode(error) });
      return NextResponse.json({ ok: false, error: "The account status was saved but could not be reloaded. Refresh the directory before retrying.", committed: true, userId: id }, { status: 503 });
    }
    if (!user) {
      return NextResponse.json({ ok: false, error: "The account status was saved but could not be reloaded. Refresh the directory before retrying.", committed: true, userId: id }, { status: 503 });
    }
    return NextResponse.json({ ok: true, ...(user && { user }) });
  }

  const parsed = userAdminUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Enter valid profile fields." }, { status: 400 });
  }
  const authorization = await authorizeServerOperation("administration.users.edit");
  if (authorization.ok === false) {
    return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
  }
  if (
    parsed.data.roleId &&
    parsed.data.roleId !== authorization.operator.profile.roleId &&
    !authorization.operator.profile.permissions?.includes("administration.roles.manage")
  ) {
    return NextResponse.json({ ok: false, error: "You are not permitted to assign that role." }, { status: 403 });
  }

  const admin = createSupabaseAdminClient();
  const requestId = crypto.randomUUID();
  const { data, error } = await admin.rpc("update_internal_user_profile", {
    p_actor_id: authorization.operator.profile.id,
    p_user_id: id,
    p_full_name: parsed.data.fullName ?? null,
    p_nickname: parsed.data.nickname ?? null,
    p_department: parsed.data.department ?? null,
    p_branch: parsed.data.branch ?? null,
    p_phone: parsed.data.phone ?? null,
    p_role_id: parsed.data.roleId ?? null,
    p_request_id: requestId,
  });
  if (error) {
    console.error("[bos.users] admin_profile_update_failed", { requestId, code: safeErrorCode(error) });
    return NextResponse.json({ ok: false, error: "Unable to save this user profile." }, { status: userServiceErrorStatus(error) });
  }
  let user: Awaited<ReturnType<typeof loadInternalUsers>>[number] | undefined;
  try { user = (await loadInternalUsers(admin)).find((item) => item.id === id); } catch (loadError) {
    console.error("[bos.users] profile_hydration_failed", { requestId, code: safeErrorCode(loadError) });
    return NextResponse.json({ ok: false, error: "The profile was saved but could not be reloaded. Refresh the directory before retrying.", committed: true, userId: id }, { status: 503 });
  }
  if (!user) {
    return NextResponse.json({ ok: false, error: "The profile was saved but could not be reloaded. Refresh the directory before retrying.", committed: true, userId: id }, { status: 503 });
  }
  return NextResponse.json({ ok: true, user, persisted: Boolean(data) });
}

export async function POST(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const authorization = await authorizeServerOperation("administration.users.create");
  if (authorization.ok === false) {
    return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ ok: false, error: "Pending invitation not found." }, { status: 404 });
  }
  const admin = createSupabaseAdminClient();
  let existing: Awaited<ReturnType<typeof loadInternalUsers>>[number] | undefined;
  try { existing = (await loadInternalUsers(admin)).find((user) => user.id === id); } catch (error) {
    console.error("[bos.users] resend_directory_load_failed", { userId: id, code: safeErrorCode(error) });
    return NextResponse.json({ ok: false, error: "Unable to load the current invitation state." }, { status: 503 });
  }
  if (!existing || existing.status !== "Invited") {
    return NextResponse.json({ ok: false, error: "Only pending invitations can be resent." }, { status: 404 });
  }

  const { data, error } = await admin.auth.admin.generateLink({
    type: "invite",
    email: existing.email,
    options: { redirectTo: getInvitationCallback() },
  });
  if (error || !data?.properties?.action_link) {
    console.error("[bos.users] resend_link_generation_failed", { userId: id, code: safeErrorCode(error) });
    return NextResponse.json({ ok: false, error: "Unable to regenerate the invitation link." }, { status: 503 });
  }

  try {
    await sendInvitationEmail({ email: existing.email, fullName: existing.fullName, actionLink: data.properties.action_link });
  } catch (deliveryError) {
    console.error("[bos.users] resend_delivery_failed", { userId: id, code: safeErrorCode(deliveryError) });
    return NextResponse.json({ ok: false, error: "The invitation email could not be delivered." }, { status: 503 });
  }

  const requestId = crypto.randomUUID();
  const { error: auditError } = await admin.rpc("mark_invitation_resent", {
    p_actor_id: authorization.operator.profile.id,
    p_user_id: id,
    p_request_id: requestId,
  });
  if (auditError) {
    console.error("[bos.users] resend_audit_failed", { requestId, userId: id, code: safeErrorCode(auditError) });
    return NextResponse.json({ ok: false, error: "The invitation email was sent, but its audit record could not be saved. Refresh the directory before retrying.", committed: true, userId: id }, { status: 503 });
  }
  return NextResponse.json({ ok: true, invitationSent: true });
}
