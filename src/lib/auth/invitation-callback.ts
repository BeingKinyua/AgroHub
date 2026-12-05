/**
 * Build the application callback URL used by Supabase Auth invitation links.
 * APP_URL is preferred; Vercel's deployment URL is a safe fallback.
 */
export function getInvitationCallbackUrl(): string {
  const vercelHost = process.env.VERCEL_ENV === "production"
    ? process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
    : process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const configuredUrl = process.env.APP_URL?.trim() ||
    (vercelHost ? `https://${vercelHost.trim().replace(/^https?:\/\//i, "")}` : undefined);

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
