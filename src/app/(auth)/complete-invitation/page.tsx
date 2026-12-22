"use client";

import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export default function CompleteInvitationPage() {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      setBusy(false);
      setError("This invitation session is missing or expired. Ask an administrator to resend the invitation.");
      return;
    }
    const { error: passwordError } = await supabase.auth.updateUser({ password });
    if (passwordError) {
      setBusy(false);
      setError("Unable to set the password. Please try again.");
      return;
    }
    const response = await fetch("/api/auth/accept-invitation", { method: "POST" });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      setBusy(false);
      setError(typeof result?.error === "string" ? result.error : "Unable to activate this invitation.");
      return;
    }
    await supabase.auth.signOut();
    router.replace("/login?invitation=accepted");
    router.refresh();
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
      <section className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 shadow-xl">
        <h1 className="font-heading text-2xl font-semibold text-[var(--text-primary)]">Complete your invitation</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">Choose a password to activate your Agro-Deliveries workspace account.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="invitation-password" className="ui-label mb-1 block">New password</label>
            <input id="invitation-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} className="ui-field w-full" />
          </div>
          <div>
            <label htmlFor="invitation-confirm-password" className="ui-label mb-1 block">Confirm password</label>
            <input id="invitation-confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="ui-field w-full" />
          </div>
          {error && <p role="alert" className="text-sm text-[var(--status-danger-fg)]">{error}</p>}
          <button type="submit" disabled={busy} className="ui-button ui-button-primary w-full">
            {busy ? "Activating account…" : "Set password and continue"}
          </button>
          <p className="text-center text-xs text-[var(--text-secondary)]"><Link href="/login" className="underline">Return to login</Link></p>
        </form>
      </section>
    </main>
  );
}
