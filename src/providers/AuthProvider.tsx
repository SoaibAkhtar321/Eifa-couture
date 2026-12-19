'use client';

/* ============================================
   EIFA COUTURE — Auth Provider
   ============================================
   Mounts once at the root layout. Owns the single browser Supabase
   client instance for the session, fetches the initial auth state,
   and subscribes to `onAuthStateChange` to keep `auth-store` in sync
   for the lifetime of the app.

   Also resolves and syncs the user's `role` from `profiles` whenever
   the session changes — this is UI-only convenience state (see
   auth-store.ts comment). It does not gate rendering on `isLoading`;
   guest browsing must keep working immediately (see project
   requirements — guests can browse/search/cart without auth), so
   children always render and consumers read `isLoading` from
   `useAuth` only where they need to.
   ============================================ */

import { useEffect, useState } from 'react';

import { createClient } from '@/lib/supabase/client';
import type { Session } from '@supabase/supabase-js';
import { useAuthStore } from '@/store/auth-store';
import type { UserRole } from '@/types/database';

export default function AuthProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [supabase] = useState(() => createClient());
  const setSession = useAuthStore((state) => state.setSession);
  const setLoading = useAuthStore((state) => state.setLoading);
  const setRole = useAuthStore((state) => state.setRole);

  useEffect(() => {
    let cancelled = false;
    let revision = 0;
    let receivedAuthEvent = false;

    const syncSession = (session: Session | null) => {
      if (cancelled) return;
      const currentRevision = ++revision;
      setSession(session);
      const userId = session?.user?.id;
      if (!userId) {
        setRole(null);
        return;
      }

      // Defer database work outside the auth callback and ignore stale
      // profile responses after account changes or sign-out.
      window.setTimeout(async () => {
        if (cancelled || revision !== currentRevision) return;
        try {
          const { data, error } = await supabase
            .from('profiles')
            .select('role')
            .eq('id', userId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .single();
          if (cancelled || revision !== currentRevision) return;
          setRole(error || !data ? null : (data as { role: UserRole }).role);
        } catch {
          if (!cancelled && revision === currentRevision) setRole(null);
        }
      }, 0);
    };

    setLoading(true);
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      receivedAuthEvent = true;
      syncSession(session);
    });

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!receivedAuthEvent) syncSession(session);
    }).catch(() => {
      if (!receivedAuthEvent) syncSession(null);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [supabase, setSession, setLoading, setRole]);

  return <>{children}</>;
}