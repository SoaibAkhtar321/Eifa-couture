/** Public host only; shared by Next configuration and browser media validation. */
export function getPublicSupabaseHostname(value = process.env.NEXT_PUBLIC_SUPABASE_URL): string {
  if (!value) return 'uipdsrgzqvwezkghxdih.supabase.co';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^[a-z0-9.-]+$/i.test(url.hostname)) return url.hostname;
  } catch { /* Invalid configuration falls back to the existing media host. */ }
  return 'uipdsrgzqvwezkghxdih.supabase.co';
}
