import { getPublicSupabaseHostname } from './supabase/public-host.ts';
/** Public homepage media only; never contains account or payment data. */
export const HERO_MEDIA_MODES = ['slideshow', 'image', 'video'] as const;
export type HeroMediaMode = (typeof HERO_MEDIA_MODES)[number];
export const DEFAULT_HERO_POSTER = '/images/hero/hero-1.png';
export const HERO_VIDEO_BUCKET = 'hero-videos';
export const MAX_HERO_VIDEO_BYTES = 20 * 1024 * 1024;
export const HERO_VIDEO_TYPES = ['video/mp4', 'video/webm'] as const;

// Keep media sources within the storefront's existing image and media CSP.
const SUPABASE_HOST = getPublicSupabaseHostname();
const IMAGE_HOSTS = ['images.unsplash.com', 'images.pexels.com', 'cdn.shopify.com', SUPABASE_HOST];

export function isHeroImageUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  if (/^\/images\/[a-z0-9/_-]+\.(png|jpe?g|webp|avif)$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && IMAGE_HOSTS.includes(url.hostname) &&
      !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

export function isHeroVideoUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname === SUPABASE_HOST &&
      !url.username && !url.password && !url.port && !url.hash &&
      url.pathname.startsWith('/storage/v1/object/public/') &&
      /\.(mp4|webm)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export interface HeroMediaSource {
  hero_media_mode?: HeroMediaMode | null;
  image_url?: string | null;
  mobile_image_url?: string | null;
  video_url?: string | null;
}

export function resolveHeroMedia(source?: HeroMediaSource | null) {
  const image = isHeroImageUrl(source?.image_url) ? source.image_url : DEFAULT_HERO_POSTER;
  const mobileImage = isHeroImageUrl(source?.mobile_image_url) ? source.mobile_image_url : image;
  if (source?.hero_media_mode === 'video' && isHeroVideoUrl(source.video_url)) {
    return { mode: 'video' as const, image, mobileImage, video: source.video_url };
  }
  if (source?.hero_media_mode === 'image' || source?.hero_media_mode === 'video') {
    return { mode: 'image' as const, image, mobileImage, video: null };
  }
  return { mode: 'slideshow' as const, image: DEFAULT_HERO_POSTER, mobileImage: DEFAULT_HERO_POSTER, video: null };
}

export function validateHeroVideoFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (!HERO_VIDEO_TYPES.some((type) => type === file.type)) return 'Choose an MP4 or WebM video.';
  if (file.size <= 0) return 'The video is empty.';
  if (file.size > MAX_HERO_VIDEO_BYTES) return 'Choose a video up to 20 MB.';
  return null;
}

/** Same eligibility and priority as the published homepage banner lookup. */
export function findActiveHeroBanner<T extends {
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  sort_order: number;
  created_at: string;
}>(banners: readonly T[], now = Date.now()): T | null {
  return banners
    .filter((banner) => banner.is_active &&
      (!banner.starts_at || Date.parse(banner.starts_at) <= now) &&
      (!banner.ends_at || Date.parse(banner.ends_at) >= now))
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null;
}
