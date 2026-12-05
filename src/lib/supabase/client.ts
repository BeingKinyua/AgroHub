import { createBrowserClient } from "@supabase/ssr";
import { getSupabasePublicEnv } from "./env";

export function createSupabaseBrowserClient() {
  const { url, publishableKey } = getSupabasePublicEnv();

  return createBrowserClient(url, publishableKey);
}


// Supabase invitation verification links return an implicit-flow session in the URL
// fragment; the PKCE default client intentionally does not consume that callback.
export function createSupabaseImplicitBrowserClient() {
  const { url, publishableKey } = getSupabasePublicEnv();

  return createBrowserClient(url, publishableKey, {
    auth: {
      flowType: "implicit",
    },
  });
}
