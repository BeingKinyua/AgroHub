const PLACEHOLDER_VALUES = [
  "your-project-ref",
  "your-supabase-anon-key",
  "your-supabase-publishable-key",
  "placeholder",
];

function getRequiredPublicEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  if (
    PLACEHOLDER_VALUES.some((placeholder) =>
      value.toLowerCase().includes(placeholder),
    )
  ) {
    throw new Error(`Invalid placeholder value for ${name}`);
  }

  return value;
}

export function getSupabasePublicEnv() {
  const url = getRequiredPublicEnv("NEXT_PUBLIC_SUPABASE_URL");
  const publishableKey = getRequiredPublicEnv(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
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
    process.env.NODE_ENV === "production" &&
    parsedUrl.protocol !== "https:"
  ) {
    throw new Error("Production Supabase URLs must use HTTPS.");
  }

  return { url, publishableKey };
}
