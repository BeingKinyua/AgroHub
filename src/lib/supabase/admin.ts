import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv } from "./env";

const SERVICE_KEY_VARIABLE = "SUPABASE_SERVICE_ROLE_KEY";

export function createSupabaseAdminClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key || key === "your-server-only-secret") {
    throw new Error(`Missing required server-only environment variable: ${SERVICE_KEY_VARIABLE}`);
  }

  const { url } = getSupabasePublicEnv();
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}
