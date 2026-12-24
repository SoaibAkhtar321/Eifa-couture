'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { usePrefersReducedMotion } from '@/hooks/useMediaQuery';
import type { DbBanner } from '@/types/database';
import { resolveHeroMedia } from '@/lib/hero-media';
import { HeroPoster, HeroVideo } from './HeroMedia';

export type HeroBanner = Pick<DbBanner, 'title' | 'subtitle' | 'link_url' | 'cta_label' | 'hero_media_mode' | 'image_url' | 'mobile_image_url' | 'video_url'>;

const AUDIENCE_LINKS = [
  { href: '/women', label: 'Women' },
  { href: '/men', label: 'Men' },
  { href: '/accessories', label: 'Accessories' },
] as const;

const LOOKS = [
  { src: '/images/hero/hero-1.png', alt: 'Model in a white hand-embroidered Chikankari kurta' },
  { src: '/images/hero/hero-2.png', alt: 'Model in an ivory and gold Chikankari anarkali' },
  { src: '/images/collections/women.png', alt: 'Model in a maroon silk Chikankari anarkali' },
  { src: '/images/collections/men.png', alt: 'Model in an ivory Chikankari kurta for men' },
];

const ROTATE_MS = 4500;

export default function HeroSection({ banner = null }: {
  banner?: HeroBanner | null;
}) {
  const media = resolveHeroMedia(banner);
  const isSlideshow = media.mode === 'slideshow';
  const isVideo = media.mode === 'video';
  const [{ look, maxSeen }, setSlide] = useState({ look: 0, maxSeen: 0 });
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const reduce = usePrefersReducedMotion();

  useEffect(() => {
    if (!isSlideshow || reduce || paused || hovered) return;
    const timer = window.setInterval(() => setSlide((state) => {
      const next = (state.look + 1) % LOOKS.length;
      return { look: next, maxSeen: Math.max(state.maxSeen, next) };
    }), ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [isSlideshow, reduce, paused, hovered]);

  const ctaLabel = banner?.cta_label || 'Shop New Arrivals';
  const ctaHref = banner?.link_url || '/shop?collection=new-arrivals';
  const headline = banner?.title;
  const subtitle = banner?.subtitle || 'Hand-embroidered Chikankari on pure silk and fine cotton, made by Lucknow’s master karigars.';
  const ctaClass = 'inline-flex min-h-12 max-w-full items-center justify-center gap-2 rounded-md bg-gold px-6 py-3 text-center text-sm font-semibold text-espresso transition-colors hover:bg-gold-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ivory';

  return (
    <section aria-label="Eifa Couture — Lucknow Chikankari & silk" className="overflow-hidden bg-espresso text-ivory">
      <div className="mx-auto grid w-full max-w-[1300px] min-w-0 items-center gap-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-8 md:px-8 md:py-8 lg:gap-16 lg:px-14 lg:py-12">
        {/* One editorial composition: solid text surface beside the full media, no floating player card. */}
        <div className={`min-w-0 px-5 py-6 text-center sm:px-8 sm:py-8 md:order-1 md:px-0 md:py-0 md:text-left ${isVideo ? 'order-1' : 'order-2'}`}>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-gold-light">The Chikankari House of Lucknow</p>
          <h1 className="mt-3 break-words font-heading text-[clamp(1.8rem,4.7vw,4rem)] leading-[1.1] text-ivory">
            {headline || <>Lucknow’s heritage,<span className="block italic text-gold-light">woven in silk.</span></>}
          </h1>
          <p className={`mx-auto mt-3 max-w-md break-words text-sm leading-relaxed text-ivory md:mx-0 md:mt-5 md:text-base ${isVideo ? 'hidden md:block' : ''}`}>{subtitle}</p>
          <div className={`mt-5 md:mt-7 ${isVideo ? 'hidden md:block' : ''}`}>
            <Link href={ctaHref} className={ctaClass}>{ctaLabel}<span aria-hidden="true">→</span></Link>
          </div>
        </div>

        <div className={`relative min-w-0 md:order-2 ${isVideo ? 'order-2 mx-auto w-full max-w-[460px] md:max-w-[min(100%,calc(76svh*9/16),460px)]' : 'order-1 w-full'}`}>
          <div onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
            className={`relative isolate overflow-hidden bg-espresso ${isVideo
              ? 'aspect-[9/16] w-full'
              : 'aspect-[4/5] max-h-[58svh] w-full md:aspect-[5/6] md:max-h-[76svh]'}`}>
            {media.mode === 'video' ? (
              <HeroVideo key={media.video} video={media.video} image={media.image} mobileImage={media.mobileImage} alt="Eifa Couture collection" priority />
            ) : media.mode === 'image' ? (
              <HeroPoster key={media.image + media.mobileImage} image={media.image} mobileImage={media.mobileImage} alt="Eifa Couture collection" priority />
            ) : (
              LOOKS.map((item, index) => index <= maxSeen + 1 ? (
                <Image key={item.src} src={item.src} alt={look === index ? item.alt : ''} aria-hidden={look !== index}
                  fill priority={index === 0} sizes="(max-width: 767px) 100vw, 48vw"
                  className={`object-cover object-[50%_14%] transition-opacity duration-700 motion-reduce:transition-none ${look === index ? 'opacity-100' : 'opacity-0'}`} />
              ) : null)
            )}

            {isVideo && (
              <div className="pointer-events-none absolute inset-x-4 top-4 z-10 flex justify-center md:hidden">
                <Link href={ctaHref} className={`pointer-events-auto shadow-lg ${ctaClass}`}>{ctaLabel}<span aria-hidden="true">→</span></Link>
              </div>
            )}

            {isSlideshow && (
              <div className="absolute bottom-3 right-3 z-10 flex items-center rounded-full bg-espresso/90 px-1 text-ivory" aria-label="Slideshow controls">
                {LOOKS.map((item, index) => (
                  <button key={item.src} type="button" aria-label={`Show look ${index + 1}: ${item.alt}`} aria-pressed={look === index}
                    onClick={() => { setSlide((state) => ({ look: index, maxSeen: Math.max(state.maxSeen, index) })); setPaused(true); }}
                    className="flex h-11 w-10 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-gold">
                    <span aria-hidden="true" className={`h-1.5 rounded-full ${look === index ? 'w-5 bg-gold' : 'w-2 bg-ivory/70'}`} />
                  </button>
                ))}
                <button type="button" aria-label={paused ? 'Play slideshow' : 'Pause slideshow'} onClick={() => setPaused((value) => !value)}
                  className="flex h-11 w-11 items-center justify-center rounded-full text-lg motion-reduce:hidden">
                  <span aria-hidden="true">{paused ? '▶' : 'Ⅱ'}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {isVideo && <p className="order-3 px-5 py-4 text-center text-sm leading-relaxed text-ivory md:hidden">{subtitle}</p>}
      </div>

      <dl aria-label="Eifa Couture heritage" className="mx-auto grid w-full max-w-[850px] grid-cols-3 divide-x divide-gold/25 border-t border-gold/30 px-3 py-5 text-center sm:px-6 sm:py-6">
        {[
          { value: '1998', label: 'Family atelier' },
          { value: '1,000+', label: 'Karigars' },
          { value: '36', label: 'Hand stitches' },
        ].map(({ value, label }) => (
          <div key={label} className="flex min-w-0 flex-col gap-1 px-1 sm:px-3">
            <dt className="order-2 text-[11px] leading-snug text-ivory sm:text-sm">{label}</dt>
            <dd className="order-1 font-heading text-xl font-semibold leading-tight tabular-nums text-gold-light sm:text-3xl">{value}</dd>
          </div>
        ))}
      </dl>

      <nav aria-label="Shop by collection" className="border-t border-gold/30 px-4">
        <ul className="mx-auto grid max-w-[780px] grid-cols-3 divide-x divide-gold/25">
          {AUDIENCE_LINKS.map((item) => (
            <li key={item.href} className="min-w-0">
              <Link href={item.href} className="flex min-h-12 items-center justify-center px-2 text-center text-sm font-medium text-ivory hover:bg-ivory/10 hover:text-gold-light sm:text-base">{item.label}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}
