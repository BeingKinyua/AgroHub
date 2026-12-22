"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createSupabaseImplicitBrowserClient } from "@/lib/supabase/client";

function safeNextPath(value: string | null) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/dashboard";
  }
  return value;
}

export default function AuthCallbackPage() {
  const router = useRouter();
  const [message, setMessage] = useState("Verifying your invitation…");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createSupabaseImplicitBrowserClient();
    let active = true;
    let redirected = false;
    const params = new URLSearchParams(window.location.search);
    const next = safeNextPath(params.get("next"));

    const fail = (reason: string) => {
      if (!active || redirected) return;
      setError(reason);
      setMessage("We couldn't verify this sign-in link.");
    };

    const finish = () => {
      if (!active || redirected) return;
      redirected = true;
      router.replace(next);
      router.refresh();
    };

    const authError = params.get("error_description") || params.get("error");
    if (authError) {
      fail("The invitation link is invalid, expired, or has already been used. Ask an administrator to resend it.");
      return () => { active = false; };
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION")) {
        finish();
        return;
      }
      if (event === "INITIAL_SESSION" && !session && !params.has("code")) {
        fail("No active invitation session was found. The link may have expired or already been used.");
      }
    });

    const initialize = async () => {
      const code = params.get("code");
      if (code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeError) {
          fail("The sign-in code could not be exchanged. The link may have expired; ask an administrator to resend the invitation.");
          return;
        }
      }

      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        fail("We couldn't establish your invitation session. Ask an administrator to resend the invitation.");
        return;
      }
      if (data.session) {
        finish();
        return;
      }

      // The browser client processes implicit-flow tokens from the URL fragment
      // and emits INITIAL_SESSION with the resulting session when initialization completes.
    };

    void initialize();

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [router]);

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
      <section className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center shadow-xl">
        <h1 className="font-heading text-2xl font-semibold text-[var(--text-primary)]">Secure sign-in</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]" role="status">{message}</p>
        {error && (
          <>
            <p className="mt-4 text-sm text-[var(--status-danger-fg)]" role="alert">{error}</p>
            <Link href="/login" className="ui-button ui-button-primary mt-6 inline-flex">Return to login</Link>
          </>
        )}
      </section>
    </main>
  );
}
