'use client';

/* ============================================
   EIFA COUTURE — useAuth Hook
   ============================================
 
   ============================================ */

import { getTurnstileToken } from '@/lib/auth/turnstile-client';
import { useMemo } from 'react';

import { createClient } from '@/lib/supabase/client';
import { useAuthStore } from '@/store/auth-store';
import { isSafeRedirectPath } from '@/lib/utils';

type AuthError = { message: string };
type SessionTokens = { access_token: string; refresh_token: string };
type AuthResult = { error: AuthError | null; session?: SessionTokens | null };

const AUTH_ERROR: AuthError = { message: 'Something went wrong. Please try again.' };

async function postAuth(path: string, body: Record<string, string>): Promise<AuthResult> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json: { error?: AuthError | null; session?: SessionTokens | null } | null = await res.json();
    if (!res.ok || json?.error || !json) {
      return { error: typeof json?.error?.message === 'string' ? json.error : AUTH_ERROR };
    }
    if (json.session && (typeof json.session.access_token !== 'string' || typeof json.session.refresh_token !== 'string')) {
      return { error: AUTH_ERROR };
    }
    return { error: null, session: json.session };
  } catch {
    return { error: AUTH_ERROR };
  }
}

export function useAuth() {
  const sessionUser = useAuthStore((state) => state.user);
  // A guest-checkout (anonymous) session is a real Supabase session, but
  // the rest of the app must treat the shopper as signed out. `user` is
  // therefore null for guests; `sessionUser` is the raw session user and
  // is only used by checkout / order confirmation / order tracking.
  const isGuest = !!sessionUser?.is_anonymous;
  const user = isGuest ? null : sessionUser;
  const session = useAuthStore((state) => state.session);
  const role = useAuthStore((state) => state.role);
  const isLoading = useAuthStore((state) => state.isLoading);

  const supabase = useMemo(() => createClient(), []);

  // Login, signup, and password-reset requests are proxied through
  // our own rate-limited Route Handlers (src/app/api/auth/*) instead
  // of calling supabase.auth.* directly from the browser — Supabase
  // Auth itself isn't behind anything we can rate-limit, so brute
  // force / abuse protection has to happen on our server first. On
  // success, the tokens returned are handed to `supabase.auth.setSession`
  // so the browser client and auth store hydrate exactly as before.
  const signInWithPassword = async (email: string, password: string) => {
    const { error, session } = await postAuth('/api/auth/login', { email, password });
    if (error || !session) return { error: error ?? AUTH_ERROR };
    try {
      const { error: sessionError } = await supabase.auth.setSession(session);
      return { error: sessionError };
    } catch {
      return { error: AUTH_ERROR };
    }
  };

  const signUp = async (email: string, password: string, fullName: string) => {
    const { error, session } = await postAuth('/api/auth/register', { email, password, fullName });
    if (error) return { error, needsConfirmation: false };
    if (session === null) return { error: null, needsConfirmation: true };
    if (!session) return { error: AUTH_ERROR, needsConfirmation: false };
    try {
      const { error: sessionError } = await supabase.auth.setSession(session);
      return { error: sessionError, needsConfirmation: false };
    } catch {
      return { error: AUTH_ERROR, needsConfirmation: false };
    }
  };

  const resetPasswordForEmail = async (email: string) => {
    const { error } = await postAuth('/api/auth/forgot-password', { email });
    return { error };
  };

  const updatePassword = async (password: string) => {
    try {
      const { error } = await supabase.auth.updateUser({ password });
      return { error };
    } catch {
      return { error: AUTH_ERROR };
    }
  };

  const updateProfile = async (data: {
    full_name?: string;
    phone?: string;
    gender?: string;
    date_of_birth?: string;
  }) => {
    const { error } = await supabase.auth.updateUser({ data });
    return { error };
  };

  /** Makes sure a Supabase session exists (creating an anonymous guest
   *  session if needed) so a not-signed-in shopper can place an order. */
  const ensureGuestSession = async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) return { error: null };

    let captchaToken: string | null = null;
    try {
      captchaToken = await getTurnstileToken();
    } catch {
      return { error: { message: 'We could not complete the security check. Please refresh and try again.' } };
    }

    const res = await fetch('/api/auth/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captchaToken }),
    });
    const json = await res
      .json()
      .catch(() => ({ error: { message: 'Something went wrong. Please try again.' } }));

    if (json.error) return { error: json.error as { message: string } };

    if (json.session) {
      const { error } = await supabase.auth.setSession({
        access_token: json.session.access_token,
        refresh_token: json.session.refresh_token,
      });
      if (error) return { error: { message: error.message } };
    }

    return { error: null };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  const signInWithGoogle = async (redirectTo?: string) => {
    // Remember where to return in a short-lived cookie instead of a query
    // string on `redirectTo`: Supabase only honours redirect URLs that match
    // its allow-list exactly, and otherwise falls back to the Site URL (the
    // home page). The callback route reads this cookie after sign-in.
    if (isSafeRedirectPath(redirectTo)) {
      document.cookie = `eifa_auth_next=${encodeURIComponent(redirectTo)}; path=/; max-age=600; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
    }
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      return { error };
    } catch {
      return { error: AUTH_ERROR };
    }
  };

  return {
    user,
    sessionUser,
    isGuest,
    ensureGuestSession,
    session,
    role,
    isLoading,
    isAuthenticated: !!user,
    isAdmin: role === 'admin' || role === 'superadmin',
    signInWithPassword,
    signUp,
    signInWithGoogle,
    resetPasswordForEmail,
    updatePassword,
    updateProfile,
    signOut,
  };
}