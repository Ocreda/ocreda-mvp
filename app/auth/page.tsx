'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import SiteFooter from '@/components/SiteFooter';
import { ACCOUNT_DELETED_FLAG } from '@/lib/account';
import { useAuth } from '@/lib/auth-context';
import { hasPendingStart } from '@/lib/onboarding-start';
import { readPendingShare } from '@/lib/sharing-api';
import { Loader as Loader2 } from 'lucide-react';

function friendlyError(msg: string): string {
  const m = msg.toLowerCase();
  if (m.includes('rate limit') || m.includes('too many')) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (m.includes('invalid') && m.includes('email')) {
    return 'Please enter a valid email address.';
  }
  if (m.includes('network') || m.includes('fetch')) {
    return 'Network error. Check your connection and try again.';
  }
  return msg;
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.52 12.27c0-.82-.07-1.6-.2-2.36H12v4.47h6.47c-.28 1.5-1.13 2.78-2.4 3.63v3.02h3.88c2.27-2.09 3.57-5.17 3.57-8.76z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.95-2.9l-3.88-3.02c-1.08.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.27v3.11C3.25 21.3 7.31 24 12 24z" />
      <path fill="#FBBC05" d="M5.27 14.27a7.2 7.2 0 0 1 0-4.54V6.62H1.27a12 12 0 0 0 0 10.76l4-3.11z" />
      <path fill="#EA4335" d="M12 4.77c1.77 0 3.35.61 4.6 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.7 1.27 6.62l4 3.11c.95-2.85 3.6-4.96 6.73-4.96z" />
    </svg>
  );
}

export default function AuthPage() {
  const { user, loading, signInWithOtp, signInWithGoogle } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountDeleted, setAccountDeleted] = useState(false);
  // The last step of the welcome page, rather than someone coming back.
  const [startingOut, setStartingOut] = useState(false);

  useEffect(() => { setStartingOut(hasPendingStart()); }, []);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(ACCOUNT_DELETED_FLAG) !== '1') return;
      setAccountDeleted(true);
      sessionStorage.removeItem(ACCOUNT_DELETED_FLAG);
    } catch { /* storage off: no message */ }
  }, []);

  useEffect(() => {
    if (!loading && user) {
      const pendingShare = readPendingShare();
      router.replace(pendingShare ? `/s/${pendingShare}` : '/');
    }
  }, [user, loading, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { error: err } = await signInWithOtp(email);
      if (err) {
        setError(friendlyError(err));
      } else {
        router.push(`/auth/verify?email=${encodeURIComponent(email)}`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleSubmitting(true);
    // On success Supabase redirects to Google, so this component unmounts and
    // we only reach the code below if the OAuth request itself failed to start.
    const { error: err } = await signInWithGoogle();
    if (err) {
      setError(friendlyError(err));
      setGoogleSubmitting(false);
    }
  };

  if (loading || user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[100dvh] flex-col bg-background">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <div className="w-12 h-12 flex items-center justify-center mb-4">
            <Image src="/ocreda-logo.png" alt="Ocreda" width={48} height={48} className="object-contain" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">{startingOut ? 'Last step: sign in' : 'Access Ocreda'}</h1>
          <p className="text-sm text-muted-foreground mt-1">{startingOut ? 'Your choices are saved for when you’re in.' : 'You don’t look for your notes, they come to you'}</p>
        </div>

        {accountDeleted && (
          <p className="mb-4 px-3 py-2.5 rounded-lg border border-border bg-card text-sm text-foreground leading-snug" role="status">Your account and notes have been deleted.</p>
        )}

        {error && (
          <div className="mb-4 px-3 py-2.5 rounded-lg bg-destructive/10 border border-destructive/20 text-sm text-destructive leading-snug">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={googleSubmitting || submitting}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-border bg-card hover:bg-accent disabled:opacity-60 disabled:cursor-not-allowed text-sm font-medium text-foreground transition-all"
        >
          {googleSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <GoogleIcon />}
          Continue with Google
        </button>

        <div className="flex items-center gap-3 my-5">
          <div className="flex-1 h-px bg-border" />
          <span className="text-xs text-muted-foreground">or</span>
          <div className="flex-1 h-px bg-border" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input data-clarity-mask="True"
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => { setEmail(e.target.value); setError(null); }}
            className="w-full px-3 py-2.5 rounded-xl border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all"
            placeholder="Email"
          />

          <button
            type="submit"
            disabled={submitting}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary hover:bg-primary/90 disabled:opacity-60 text-white text-sm font-medium transition-all"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            Continue
          </button>
        </form>

        {!startingOut && <p className="mt-5 text-center text-sm text-muted-foreground">New here? <Link href="/welcome" className="font-medium text-foreground underline underline-offset-2">See how Ocreda works</Link></p>}

        <p className="mt-5 text-center text-[13px] leading-relaxed text-muted-foreground">
          By continuing, you agree to the <a href="/terms" className="text-foreground underline underline-offset-2">Terms</a> and the <a href="/privacy" className="text-foreground underline underline-offset-2">Privacy Policy</a>.
        </p>
      </div>
      </main>
      <SiteFooter />
    </div>
  );
}
