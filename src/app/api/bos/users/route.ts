import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inviteUserSchema } from "@/lib/features/users/user-payload";
import { loadInternalUsers } from "@/lib/features/users/user-service";
import { sendInvitationEmail } from "@/lib/email/invitations";

function safeErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = String(error.code);
  return /^[a-z0-9_-]{1,64}$/i.test(code) ? code : undefined;
}

function getInvitationCallback() {
  const configuredUrl = process.env.APP_URL?.trim();
  if (!configuredUrl) throw new Error("APP_URL is not configured.");
  const baseUrl = new URL(configuredUrl);
  if (!(["http:", "https:"].includes(baseUrl.protocol))) {
    throw new Error("APP_URL must use HTTP or HTTPS.");
  }
  return new URL("/auth/callback?next=%2Fcomplete-invitation", baseUrl).toString();
}

export async function GET() {
  const authorization = await authorizeServerOperation("administration.users.view");
  if (authorization.ok === false) {
    return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
  }

  try {
    const users = await loadInternalUsers(createSupabaseAdminClient());
    return NextResponse.json({ ok: true, users });
  } catch (error) {
    console.error("[bos.users] directory_load_failed", { code: safeErrorCode(error) });
    return NextResponse.json({ ok: false, error: "Unable to load the internal user directory." }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  const authorization = await authorizeServerOperation("administration.users.create");
  if (authorization.ok === false) {
    return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid invitation request." }, { status: 400 });
  }
  const parsed = inviteUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Enter valid operator details." }, { status: 400 });
  }

  const { fullName, nickname, email, roleId, department, branch, phone } = parsed.data;
  if (roleId !== authorization.operator.profile.roleId &&
      !authorization.operator.profile.permissions?.includes("administration.roles.manage")) {
    return NextResponse.json({ ok: false, error: "You are not permitted to assign that role." }, { status: 403 });
  }

  const admin = createSupabaseAdminClient();
  const requestId = crypto.randomUUID();
  let authUserId: string | undefined;
  let emailSent = false;

  const { data: role, error: roleError } = await admin
    .from("roles").select("id,name").eq("id", roleId).maybeSingle();
  if (roleError) {
    console.error("[bos.users] role_lookup_failed", { requestId, code: safeErrorCode(roleError) });
    return NextResponse.json({ ok: false, error: "Unable to verify the selected role." }, { status: 503 });
  }
  if (!role) {
    return NextResponse.json({ ok: false, error: "Select a valid internal role." }, { status: 400 });
  }

  try {
    const { data: existing, error: lookupError } = await admin
      .from("users").select("id").eq("email", email).maybeSingle();
    if (lookupError) throw lookupError;
    if (existing) {
      return NextResponse.json({ ok: false, error: "An internal operator with this email already exists." }, { status: 409 });
    }

    const { data: generated, error: authError } = await admin.auth.admin.generateLink({
      type: "invite",
      email,
      options: {
        redirectTo: getInvitationCallback(),
        data: { full_name: fullName },
      },
    });
    if (authError || !generated?.user?.id || !generated.properties?.action_link) {
      console.error("[bos.users] invite_auth_provision_failed", { requestId, code: safeErrorCode(authError) });
      return NextResponse.json({ ok: false, error: "Unable to create the Supabase invitation." }, { status: 503 });
    }
    authUserId = generated.user.id;

    await sendInvitationEmail({
      email,
      fullName,
      actionLink: generated.properties.action_link,
    });
    emailSent = true;

    const { error: profileError } = await admin.rpc("create_internal_user_profile", {
      p_actor_id: authorization.operator.profile.id,
      p_user_id: authUserId,
      p_email: email,
      p_full_name: fullName,
      p_nickname: nickname?.trim() || fullName.trim().split(/\s+/)[0],
      p_role_id: roleId,
      p_department: department,
      p_branch: branch,
      p_phone: phone ?? "",
      p_request_id: requestId,
    });
    if (profileError) throw profileError;

    return NextResponse.json({
      ok: true,
      user: {
        id: authUserId,
        email,
        fullName,
        nickname: nickname?.trim() || fullName.trim().split(/\s+/)[0],
        roleId,
        roleName: role.name,
        status: "Invited",
        department,
        branch,
        phone: phone ?? "",
        lastActiveAt: "Invitation Sent (Pending Sign-In)",
        invitedBy: authorization.operator.profile.fullName,
      },
      userId: authUserId,
      invitationSent: true,
      message: "Invitation email sent.",
    }, { status: 201 });
  } catch (error) {
    console.error("[bos.users] invite_failed", {
      requestId,
      stage: emailSent ? "profile_persistence" : "invitation_delivery",
      emailSent,
      code: safeErrorCode(error),
    });
    if (authUserId) {
      const { error: cleanupError } = await admin.auth.admin.deleteUser(authUserId);
      if (cleanupError) {
        console.error("[bos.users] invite_compensation_failed", {
          requestId,
          stage: "auth_user_cleanup",
          code: safeErrorCode(cleanupError),
        });
      }
    }
    return NextResponse.json({ ok: false, error: "The invitation could not be completed. Please retry after checking the directory." }, { status: 503 });
  }
}
