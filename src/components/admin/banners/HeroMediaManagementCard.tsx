import Link from 'next/link';
import type { DbBanner } from '@/types/database';
import { findActiveHeroBanner, resolveHeroMedia } from '@/lib/hero-media';

export default function HeroMediaManagementCard({ banners, error }: { banners: DbBanner[] | null; error: string | null }) {
  const banner = findActiveHeroBanner(banners ?? []);
  const media = resolveHeroMedia(banner);
  const modeLabel = media.mode === 'video' ? 'Vertical video (9:16)' : banner?.hero_media_mode === 'video' ? 'Image fallback (video unavailable)' : media.mode === 'image' ? 'Custom image' : 'Original slideshow';
  const schemaMissing = (banners ?? []).some((item) => !Object.prototype.hasOwnProperty.call(item, 'hero_media_mode'));

  return (
    <section aria-labelledby="homepage-hero-media-title" className="flex flex-col gap-4 rounded-xl border border-charcoal/10 bg-ivory p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
      <div className="min-w-0">
        <h2 id="homepage-hero-media-title" className="font-heading text-xl text-maroon">Hero image &amp; video</h2>
        {error ? (
          <p role="status" className="mt-2 text-sm text-ink-muted">Could not load the current banner. Open Banners to check its status.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-soft">Current format: <strong className="font-semibold text-charcoal">{modeLabel}</strong></p>
            {banner && <p className="mt-1 break-words text-xs text-ink-muted">{banner.title}</p>}
            {schemaMissing && <p role="status" className="mt-2 rounded-md bg-cream p-2 text-xs text-ink-soft">The hero media database migration is required before saving video settings.</p>}
            <p className="mt-2 text-sm text-ink-muted">Replace the homepage visuals with a photo or a vertical reel. Existing photos stay until you save a different format.</p>
          </>
        )}
      </div>
      <Link
        href={error ? '/admin/banners' : banner ? `/admin/banners/${banner.id}/edit#hero-media` : '/admin/banners/new#hero-media'}
        className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-maroon px-5 py-2.5 text-center text-sm font-medium text-ivory transition hover:bg-maroon/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-maroon"
      >
        {error ? 'Open banners' : banner ? 'Edit hero media' : 'Create hero banner'}
      </Link>
    </section>
  );
}
