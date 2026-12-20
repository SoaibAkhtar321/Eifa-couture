import { createClient } from '@/lib/supabase/client';
import { HERO_VIDEO_BUCKET, validateHeroVideoFile } from '@/lib/hero-media';

/** No overwrite: old cached banners keep their original media URL. */
export async function uploadHeroVideo(bannerId: string, file: File): Promise<{ url: string | null; error: string | null }> {
  const invalid = validateHeroVideoFile(file);
  if (invalid) return { url: null, error: invalid };
  const supabase = createClient();
  const path = `${bannerId}/${crypto.randomUUID()}.${file.type === 'video/webm' ? 'webm' : 'mp4'}`;
  const { error } = await supabase.storage.from(HERO_VIDEO_BUCKET).upload(path, file, {
    cacheControl: '3600',
    contentType: file.type,
    upsert: false,
  });
  if (error) return { url: null, error: error.message };
  return { url: supabase.storage.from(HERO_VIDEO_BUCKET).getPublicUrl(path).data.publicUrl, error: null };
}
