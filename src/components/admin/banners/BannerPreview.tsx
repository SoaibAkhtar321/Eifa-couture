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

/** Scaled editorial composition with the same media renderer and portrait proportions as the homepage. */
export default function BannerPreview({ title, subtitle, imageUrl, mobileImageUrl, videoUrl, mediaMode, ctaLabel }: BannerPreviewProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const media = resolveHeroMedia({ hero_media_mode: mediaMode, image_url: imageUrl, mobile_image_url: mobileImageUrl, video_url: videoUrl });
  const activeImage = viewport === 'mobile' ? media.mobileImage : media.image;
  const isVideo = mediaMode === 'video';
  const mobile = viewport === 'mobile';
  const button = <span className="inline-flex min-h-9 items-center justify-center rounded bg-gold px-3 py-2 text-center text-xs font-semibold leading-tight text-espresso">{ctaLabel || 'Shop New Arrivals'} →</span>;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {(['desktop', 'mobile'] as const).map((size) => (
          <button key={size} type="button" aria-pressed={viewport === size} onClick={() => setViewport(size)}
            className={`min-h-10 rounded-md px-3 py-1.5 text-sm font-medium capitalize ${viewport === size ? 'bg-maroon text-ivory' : 'bg-charcoal/10 text-ink-muted hover:bg-charcoal/15'}`}>{size}</button>
        ))}
      </div>
      <div className={`mx-auto overflow-hidden bg-espresso text-ivory ${mobile ? 'flex max-w-[300px] flex-col' : 'grid grid-cols-2 items-center gap-2 p-3'}`}>
        <div className={`min-w-0 space-y-2 ${mobile ? `p-4 text-center ${isVideo ? 'order-1' : 'order-2'}` : 'order-1'}`}>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-gold-light">The Chikankari House of Lucknow</p>
          <p className="break-words font-heading text-lg leading-tight text-ivory">{title || 'Lucknow’s heritage, woven in silk.'}</p>
          {!(mobile && isVideo) && <p className="break-words text-xs leading-relaxed text-ivory">{subtitle || 'Hand-embroidered Chikankari on pure silk and fine cotton, made by Lucknow’s master karigars.'}</p>}
          {!(mobile && isVideo) && button}
        </div>
        <div className={`relative mx-auto w-full overflow-hidden bg-espresso ${isVideo ? 'aspect-[9/16]' : 'aspect-[4/5]'} ${mobile ? (isVideo ? 'order-2' : 'order-1') : 'order-2 max-w-[200px]'}`}>
          {media.mode === 'video' ? (
            <HeroVideo key={media.video} video={media.video} image={activeImage} mobileImage={activeImage} alt={title || 'Hero preview'} preview />
          ) : (
            <HeroPoster key={activeImage} image={activeImage} mobileImage={activeImage} alt={title || 'Hero preview'} contain={isVideo} />
          )}
          {isVideo && mobile && <div className="absolute inset-x-3 top-3 z-10 flex justify-center">{button}</div>}
        </div>
        {mobile && isVideo && <p className="order-3 break-words px-4 py-3 text-center text-xs text-ivory">{subtitle || 'Hand-embroidered Chikankari on pure silk and fine cotton, made by Lucknow’s master karigars.'}</p>}
      </div>
      {media.mode === 'video' && <p className="text-sm text-ink-muted">Press play to check the video in this editor.</p>}
      {mediaMode === 'slideshow' && <p className="text-xs text-ink-muted">Preview shows the first photo of the original slideshow.</p>}
      {isVideo && media.mode !== 'video' && <p className="text-xs text-ink-muted">Upload a video to preview it.</p>}
    </div>
  );
}
