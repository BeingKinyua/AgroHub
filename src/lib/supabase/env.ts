const PLACEHOLDER_VALUES = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
];

function validateValue(name: string, value: string | undefined): string {
  const normalized = value?.trim();

  if (!normalized) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  if (
    PLACEHOLDER_VALUES.some((placeholder) =>
      normalized.toLowerCase().includes(placeholder),
    )
  ) {
    throw new Error(`Invalid placeholder value for ${name}`);
  }

  return normalized;
}

export function getSupabasePublicEnv() {
  // IMPORTANT:
  // Use direct process.env references.
  // Next.js needs these expressions to statically inline
  // public environment variables into browser bundles.

  const url = validateValue(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );

  const publishableKey = validateValue(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a valid URL.");
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error("Supabase URL must use HTTP or HTTPS.");
  }

  if (
    parsedUrl.hostname === "localhost" ||
    parsedUrl.hostname === "127.0.0.1"
  ) {
    // Local Supabase development is allowed to use HTTP.
  } else if (parsedUrl.protocol !== "https:") {
    throw new Error("Remote Supabase URLs must use HTTPS.");
  }

  return {
    url,
    publishableKey,
  };
}
