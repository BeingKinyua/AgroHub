import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inviteUserSchema } from "@/lib/features/users/user-payload";
import { loadInternalUsers } from "@/lib/features/users/user-service";
import { sendInvitationEmail, InvitationEmailDeliveryError } from "@/lib/email/invitations";

function safeErrorDetails(error: unknown) {
  if (typeof error !== "object" || error === null) return {};
  const read = (key: string) => key in error ? (error as Record<string, unknown>)[key] : undefined;
  const code = read("code");
  const message = read("message");
  const details = read("details");
  const hint = read("hint");
  const status = read("statusCode") ?? read("status");
  return {
    ...(typeof code === "string" && /^[a-z0-9_-]{1,64}$/i.test(code) ? { code } : {}),
    ...(typeof status === "number" ? { httpStatus: status } : {}),
    ...(typeof message === "string" ? { message: message.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[redacted-email]").slice(0, 500) } : {}),
    ...(typeof details === "string" ? { details: details.slice(0, 500) } : {}),
    ...(typeof hint === "string" ? { hint: hint.slice(0, 300) } : {}),
    ...(error instanceof InvitationEmailDeliveryError ? error.toDiagnostic() : {}),
  };
}

function getInvitationCallback() {
  const vercelHost = process.env.VERCEL_ENV === "production"
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
    : process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const configuredUrl = process.env.APP_URL?.trim() ||
    (vercelHost ? `https://${vercelHost.trim().replace(/^https?:\\/\\//i, "")}` : undefined);

  if (!configuredUrl) {
    throw new Error("APP_URL is required outside a Vercel deployment.");
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(configuredUrl);
  } catch {
    throw new Error("APP_URL must be a valid absolute URL.");
  }

  if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new Error("APP_URL must be a valid HTTP or HTTPS origin without credentials.");
  }

  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname);
  if (process.env.NODE_ENV === "production" && (baseUrl.protocol !== "https:" || isLoopback)) {
    throw new Error("Production invitation links must use a public HTTPS application URL.");
  }

  return new URL("/auth/callback?next=%2Fcomplete-invitation", baseUrl.origin).toString();
}

function invitationFailureMessage(stage: string, error: unknown, requestId: string) {
  if (stage === "email_delivery") {
    const status = error instanceof InvitationEmailDeliveryError ? error.httpStatus : undefined;
    if (status === 401 || status === 403) {
      return `The email provider rejected the API key or sender address. Verify RESEND_API_KEY and that RESEND_FROM_EMAIL uses a verified sender/domain. Reference: ${requestId}.`;
    }
    if (status === 429) {
      return `The email provider rate limit was reached. Wait a little before retrying. Reference: ${requestId}.`;
    }
    return `Supabase prepared the invitation, but the email provider could not send it. Check the Resend configuration and server log using reference ${requestId}.`;
  }
  if (stage === "profile_persistence") {
    return `The invitation email was sent, but the operator profile could not be saved. Do not resend yet; ask an administrator to reconcile this invitation. Reference: ${requestId}.`;
  }
  if (stage === "auth_link_generation") {
    return `The invitation link could not be generated. Check the local Supabase Auth configuration. Reference: ${requestId}.`;
  }
  return `The invitation could not be completed. Check the server log using reference ${requestId}.`;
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
    console.error("[bos.users] directory_load_failed", safeErrorDetails(error));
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
  let stage = "existing_user_lookup";

  try {
    const { data: role, error: roleError } = await admin
      .from("roles").select("id,name").eq("id", roleId).maybeSingle();
    if (roleError) {
      stage = "role_lookup";
      throw roleError;
    }
    if (!role) {
      return NextResponse.json({ ok: false, error: "Select a valid internal role." }, { status: 400 });
    }

    const { data: existing, error: lookupError } = await admin
      .from("users").select("id").eq("email", email).maybeSingle();
    if (lookupError) throw lookupError;
    if (existing) {
      return NextResponse.json({ ok: false, error: "An internal operator with this email already exists." }, { status: 409 });
    }

    stage = "auth_link_generation";
    const { data: generated, error: authError } = await admin.auth.admin.generateLink({
      type: "invite",
      email,
      options: {
        redirectTo: getInvitationCallback(),
        data: { full_name: fullName },
      },
    });
    if (generated?.user?.id) authUserId = generated.user.id;
    if (authError || !authUserId || !generated.properties?.action_link) {
      throw authError ?? new Error("Supabase did not return a complete invitation link.");
    }

    stage = "email_delivery";
    await sendInvitationEmail({
      email,
      fullName,
      actionLink: generated.properties.action_link,
    });
    emailSent = true;

    stage = "profile_persistence";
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
      requestId,
    }, { status: 201 });
  } catch (error) {
    console.error("[bos.users] invite_failed", {
      requestId,
      stage,
      emailSent,
      ...safeErrorDetails(error),
      ...(authUserId ? { authUserId } : {}),
    });

    // Only compensate before delivery. Once the email is sent, deleting the Auth
    // user would invalidate the link already received by the employee.
    if (authUserId && !emailSent) {
      try {
        const { error: cleanupError } = await admin.auth.admin.deleteUser(authUserId);
        if (cleanupError) {
          console.error("[bos.users] invite_compensation_failed", {
            requestId,
            stage: "auth_user_cleanup",
            ...safeErrorDetails(cleanupError),
          });
        }
      } catch (cleanupError) {
        console.error("[bos.users] invite_compensation_failed", {
          requestId,
          stage: "auth_user_cleanup",
          ...safeErrorDetails(cleanupError),
        });
      }
    }

    const message = invitationFailureMessage(stage, error, requestId);
    const status = stage === "profile_persistence" ? 500 : 503;
    return NextResponse.json({ ok: false, error: message, requestId, stage }, { status });
  }
}
