import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ ok: false, error: "A valid invitation session is required." }, { status: 401 });
  }

  const { data: profile, error: profileError } = await supabase
    .from("users")
    .select("status")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("[auth.invitation] profile_check_failed", {
      code: profileError.code && /^[a-z0-9_-]{1,64}$/i.test(profileError.code) ? profileError.code : undefined,
    });
    return NextResponse.json({ ok: false, error: "Unable to verify this invitation." }, { status: 503 });
  }
  if (profile?.status !== "Invited") {
    return NextResponse.json({ ok: false, error: "This account has no pending invitation." }, { status: 403 });
  }

  const { error } = await supabase.rpc("accept_internal_invitation", {
    p_request_id: crypto.randomUUID(),
  });
  if (error) {
    console.error("[auth.invitation] acceptance_failed", {
      code: error.code && /^[a-z0-9_-]{1,64}$/i.test(error.code) ? error.code : undefined,
    });
    return NextResponse.json({ ok: false, error: "Unable to activate this invitation." }, { status: 503 });
  }

  return NextResponse.json({ ok: true });
}
