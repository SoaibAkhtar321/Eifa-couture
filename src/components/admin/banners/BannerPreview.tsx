'use client';

import { useState } from 'react';
import { HeroPoster, HeroVideo } from '@/components/home/HeroMedia';
import { resolveHeroMedia, type HeroMediaMode } from '@/lib/hero-media';

interface BannerPreviewProps {
  title: string;
  subtitle: string;
  imageUrl: string | null;
  mobileImageUrl: string | null;
  videoUrl: string | null;
  mediaMode: HeroMediaMode;
  ctaLabel: string | null;
}

/** Shares the public poster/video renderer; the editor never autoplays. */
export default function BannerPreview({ title, subtitle, imageUrl, mobileImageUrl, videoUrl, mediaMode, ctaLabel }: BannerPreviewProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const media = resolveHeroMedia({ hero_media_mode: mediaMode, image_url: imageUrl, mobile_image_url: mobileImageUrl, video_url: videoUrl });
  const activeImage = viewport === 'mobile' ? media.mobileImage : media.image;
  const isVideo = mediaMode === 'video';
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {(['desktop', 'mobile'] as const).map((size) => (
          <button key={size} type="button" aria-pressed={viewport === size}
            onClick={() => setViewport(size)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition ${viewport === size ? 'bg-maroon text-ivory' : 'bg-charcoal/10 text-ink-muted hover:bg-charcoal/15'}`}>
            {size}
          </button>
        ))}
      </div>
      <div className={`mx-auto grid items-center gap-5 overflow-hidden rounded-lg bg-espresso p-4 text-ivory ${viewport === 'mobile' ? 'max-w-[320px]' : 'grid-cols-2'}`}>
        <div className={`relative mx-auto w-full overflow-hidden rounded-xl border border-gold/30 ${isVideo ? 'aspect-[9/16] max-w-[220px]' : viewport === 'mobile' ? 'aspect-[4/5]' : 'aspect-square'} ${viewport === 'desktop' ? 'order-2' : ''}`}>
          {media.mode === 'video' ? (
            <HeroVideo key={media.video} video={media.video} image={activeImage} mobileImage={activeImage} alt={title || 'Hero preview'} preview />
          ) : (
            <HeroPoster key={activeImage} image={activeImage} mobileImage={activeImage} alt={title || 'Hero preview'} contain={isVideo} />
          )}
          {isVideo && viewport === 'mobile' && (
            <div className="absolute inset-x-3 top-3 z-10 flex justify-center">
              <span className="inline-flex min-h-11 max-w-full items-center justify-center rounded-full bg-gold px-5 py-2 text-center text-[11px] font-semibold uppercase leading-snug tracking-[0.10em] text-espresso shadow-[0_4px_18px_rgba(0,0,0,0.25)]">
                {ctaLabel || 'Shop New Arrivals'}
              </span>
            </div>
          )}
        </div>
        <div className={`space-y-3 ${viewport === 'mobile' ? 'text-center' : ''}`}>
          <p className="font-heading text-xl leading-tight text-ivory">{title || 'Lucknow’s heritage, woven in silk.'}</p>
          {subtitle && <p className="text-xs leading-relaxed text-ivory/80">{subtitle}</p>}
          {!(isVideo && viewport === 'mobile') && <span className="inline-block rounded-full bg-gold px-4 py-2 text-[10px] font-medium uppercase text-espresso">{ctaLabel || 'Shop New Arrivals'}</span>}
        </div>
      </div>
      {mediaMode === 'slideshow' && <p className="text-xs text-ink-muted">Preview shows the first photo of the original slideshow.</p>}
      {isVideo && media.mode !== 'video' && <p className="text-xs text-ink-muted">Add a valid video to preview playback. Until then the poster is shown.</p>}
    </div>
  );
}
