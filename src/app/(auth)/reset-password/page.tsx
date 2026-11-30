'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowLeft, CheckCircle2, Leaf } from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function ResetPasswordPage() {
  const router = useRouter();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [completed, setCompleted] = useState(false);
  const [checkingRecovery, setCheckingRecovery] = useState(true);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && session?.user && active) {
        setRecoveryReady(true);
        setCheckingRecovery(false);
      }
    });

    const verifySession = async () => {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (!active) return;
        if (!error && user) setRecoveryReady(true);
        else setErrorMsg('This recovery link is invalid or has expired. Request a new password reset link.');
      } catch {
        if (active) setErrorMsg('Unable to verify this recovery link. Request a new password reset link.');
      } finally {
        if (active) setCheckingRecovery(false);
      }
    };

    void verifySession();
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (newPassword !== confirmPassword) {
      setErrorMsg('The passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) {
        setErrorMsg(updateError.message || 'Unable to update your password. Please try again.');
        return;
      }

      const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
      if (signOutError) {
        setErrorMsg('Your password was updated, but this session could not be ended. Please sign out before continuing.');
        return;
      }

      setCompleted(true);
      window.setTimeout(() => router.replace('/login'), 1500);
    } catch {
      setErrorMsg('Unable to contact the authentication service. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] p-4 text-[var(--text-primary)]">
      <div className="w-full max-w-md rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 sm:p-8">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--nav-bg)] text-[var(--nav-active)]">
            <Leaf aria-hidden="true" className="size-4" />
          </div>
          <span className="font-heading text-sm font-semibold tracking-wide">AGRO-DELIVERIES KE.</span>
        </div>

        <h1 className="font-heading text-2xl font-semibold">Set new workspace password</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          Choose a strong password for your internal Agro-Deliveries operator account.
        </p>

        {errorMsg && (
          <div role="alert" className="mt-5 flex items-start gap-2 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-fg)]">
            <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {completed ? (
          <div role="status" className="mt-6 space-y-2 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-4 text-sm text-[var(--status-success-fg)]">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
              <span>Password updated</span>
            </div>
            <p>Your credentials have been updated. You may now sign in to the BOS.</p>
          </div>
        ) : checkingRecovery ? (
          <p role="status" className="mt-6 text-sm text-[var(--text-secondary)]">Verifying recovery link...</p>
        ) : recoveryReady ? (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="new-password" className="ui-label mb-1.5 block">New password</label>
              <input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="ui-field w-full" />
            </div>
            <div>
              <label htmlFor="confirm-password" className="ui-label mb-1.5 block">Confirm password</label>
              <input id="confirm-password" type="password" autoComplete="new-password" required minLength={8} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="ui-field w-full" />
            </div>
            <button type="submit" disabled={submitting} className="ui-button ui-button-primary w-full">
              {submitting ? 'Updating password...' : 'Update password'}
            </button>
          </form>
        ) : null}

        <div className="mt-6 border-t border-[var(--border-subtle)] pt-5">
          <Link href="/login" className="ui-button ui-button-ghost text-[var(--brand-accent)]">
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>Back to Sign in</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
