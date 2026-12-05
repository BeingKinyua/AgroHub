import { NextRequest, NextResponse } from "next/server";
import { getCurrentOperator } from "@/lib/auth/server-identity";
import { profileUpdateSchema } from "@/lib/features/users/user-payload";
import { fetchInternalUserProfile } from "@/lib/services/auth-profile";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET() {
  const operator = await getCurrentOperator();
  if (operator.ok === false) {
    return NextResponse.json({ ok: false, error: operator.error }, { status: operator.status });
  }
  return NextResponse.json({ ok: true, profile: operator.profile });
}

export async function PATCH(request: NextRequest) {
  const operator = await getCurrentOperator();
  if (operator.ok === false) {
    return NextResponse.json({ ok: false, error: operator.error }, { status: operator.status });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ ok: false, error: "Invalid profile update request." }, { status: 400 });
  }
  const parsed = profileUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Enter valid profile details." }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const requestId = crypto.randomUUID();
  const { error } = await supabase.rpc("update_own_internal_profile", {
    p_full_name: parsed.data.fullName ?? null,
    p_nickname: parsed.data.nickname ?? null,
    p_department: parsed.data.department ?? null,
    p_branch: parsed.data.branch ?? null,
    p_phone: parsed.data.phone ?? null,
    p_request_id: requestId,
  });
  if (error) {
    console.error("[bos.profile] profile_update_failed", {
      requestId,
      code: error.code && /^[a-z0-9_-]{1,64}$/i.test(error.code) ? error.code : undefined,
    });
    return NextResponse.json({ ok: false, error: "Unable to save the operator profile." }, { status: 503 });
  }

  const refreshed = await fetchInternalUserProfile(
    supabase,
    operator.authUser.id,
  );
  if (!refreshed.user || refreshed.reason === "query-error") {
    return NextResponse.json({
      ok: false,
      error: "The profile was saved but could not be reloaded. Refresh the page before retrying.",
      committed: true,
      userId: operator.authUser.id,
    }, { status: 503 });
  }
  return NextResponse.json({ ok: true, profile: refreshed.user });
}
