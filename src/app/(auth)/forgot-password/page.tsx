'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowLeft, CheckCircle2, Leaf, Mail } from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function ForgotPasswordPage() {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo: `${window.location.origin}/reset-password` },
      );
      if (error) {
        setErrorMsg('We could not initiate password recovery. Please try again later.');
        return;
      }
      setSubmitted(true);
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
          <div>
            <div className="font-heading text-sm font-semibold tracking-wide">AGRO-DELIVERIES KE.</div>
            <div className="ui-meta">CREDENTIAL RECOVERY</div>
          </div>
        </div>

        <h1 className="font-heading text-2xl font-semibold">Reset workspace password</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          Enter your Agro-Deliveries work email. If an account matches this address, recovery instructions will be sent.
        </p>

        {errorMsg && (
          <div role="alert" className="mt-5 flex items-start gap-2 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-fg)]">
            <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {submitted ? (
          <div role="status" className="mt-6 space-y-2 rounded-lg border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-4 text-sm text-[var(--status-success-fg)]">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
              <span>Check your email</span>
            </div>
            <p className="wrap-break-word">
              If an account exists for <strong>{email}</strong>, you will receive a time-limited recovery link.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="recovery-email" className="ui-label mb-1.5 block">Work email</label>
              <div className="relative">
                <Mail aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  id="recovery-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@agrodeliveries.co.ke"
                  className="ui-field w-full pl-10"
                />
              </div>
            </div>
            <button type="submit" disabled={submitting} className="ui-button ui-button-primary w-full">
              {submitting ? 'Sending recovery link...' : 'Send recovery link'}
            </button>
          </form>
        )}

        <div className="mt-6 border-t border-[var(--border-subtle)] pt-5">
          <Link href="/login" className="ui-button ui-button-ghost text-[var(--brand-accent)]">
            <ArrowLeft aria-hidden="true" className="size-4" />
            <span>Return to Sign in</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
