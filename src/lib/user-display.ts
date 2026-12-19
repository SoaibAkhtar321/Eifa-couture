/* ============================================
   EIFA COUTURE — User Display Helpers
   ============================================
   Single source of truth for deriving a display name/initial/avatar
   from the raw Supabase auth user. Used by Header and AccountDashboard
   so this logic isn't duplicated in two places.
   ============================================ */

type MinimalAuthUser =
  | {
      email?: string | null;
      user_metadata?: Record<string, unknown> | null;
    }
  | null
  | undefined;

export function getUserDisplayName(user: MinimalAuthUser): string {
  const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
  for (const value of [metadata.full_name, metadata.name]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return user?.email?.split('@')[0] || 'Customer';
}

export function getUserInitial(user: MinimalAuthUser): string {
  return getUserDisplayName(user).trim()[0]?.toUpperCase() ?? 'A';
}

export function getUserAvatarUrl(user: MinimalAuthUser): string | null {
  const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
  for (const value of [metadata.avatar_url, metadata.picture]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}