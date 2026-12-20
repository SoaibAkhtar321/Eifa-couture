'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion, useScroll, useSpring, useTransform } from 'framer-motion';

import { useIsDesktop } from '@/hooks/useMediaQuery';
import type { DbBanner } from '@/types/database';
import { resolveHeroMedia } from '@/lib/hero-media';
import { HeroPoster, HeroVideo } from './HeroMedia';

/** Banner fields the hero reads (text and links managed in Admin → Banners). */
export type HeroBanner = Pick<DbBanner, 'title' | 'subtitle' | 'link_url' | 'cta_label' | 'hero_media_mode' | 'image_url' | 'mobile_image_url' | 'video_url'>;

const AUDIENCE_TILES = [
  { key: 'women', href: '/women', label: 'For Women', sub: 'Sarees & suits', image: '/images/collections/women.png' },
  { key: 'men', href: '/men', label: 'For Men', sub: 'Kurtas', image: '/images/collections/men.png' },
  { key: 'accessories', href: '/accessories', label: 'Accessories', sub: 'Bags & dupattas', image: '/images/categories/dupattas.png' },
] as const;

/** Admin-set panel images (Admin → Homepage); a missing one keeps the default above. */
export type HeroPanelImages = Partial<Record<'women' | 'men' | 'accessories', string | null>>;

const LOOKS = [
  { src: '/images/hero/hero-1.png', alt: 'Model in a white hand-embroidered Chikankari kurta' },
  { src: '/images/hero/hero-2.png', alt: 'Model in an ivory and gold Chikankari anarkali' },
  { src: '/images/collections/women.png', alt: 'Model in a maroon silk Chikankari anarkali' },
  { src: '/images/collections/men.png', alt: 'Model in an ivory Chikankari kurta for men' },
];

const STATS = [
  { value: '1998', label: 'Family atelier' },
  { value: '1,000+', label: 'Karigars' },
  { value: '36', label: 'Hand stitches' },
  { value: 'All India', label: 'Delivery' },
];

const MARQUEE = [
  'Hand-embroidered in Lucknow',
  'Pure silk & fine cotton',
  'Since 1998',
  'Sarees · Kurtas · Dupattas',
  'Silk bags & potlis',
  'Made by master karigars',
];

const ROTATE_MS = 4500;

export default function HeroSection({
  banner = null,
  panelImages = {},
}: {
  banner?: HeroBanner | null;
  panelImages?: HeroPanelImages;
}) {
  const media = resolveHeroMedia(banner);
  const isSlideshow = media.mode === 'slideshow';
  const isVideo = media.mode === 'video';

  // `maxSeen`: only mount the looks already shown (plus the next one) so a
  // phone downloads 1–2 hero images up front instead of all four.
  const [{ look, maxSeen }, setSlide] = useState({ look: 0, maxSeen: 0 });
  const showLook = (index: number) =>
    setSlide((s) => ({ look: index, maxSeen: Math.max(s.maxSeen, index) }));
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const reduce = useReducedMotion();
  const isDesktop = useIsDesktop();

  useEffect(() => {
    if (!isSlideshow || reduce || paused || hovered) return;
    const timer = window.setInterval(
      () =>
        setSlide((s) => {
          const next = (s.look + 1) % LOOKS.length;
          return { look: next, maxSeen: Math.max(s.maxSeen, next) };
        }),
      ROTATE_MS
    );
    return () => window.clearInterval(timer);
  }, [isSlideshow, reduce, paused, hovered]);

  // Scroll-linked parallax is a subtle desktop-only flourish.
  const parallax = isSlideshow && !reduce && isDesktop;

  const { scrollYProgress } = useScroll({ target: sectionRef, offset: ['start start', 'end start'] });
  const progress = useSpring(scrollYProgress, { stiffness: 90, damping: 24, mass: 0.4 });

  const imageY = useTransform(progress, [0, 1], ['0%', '3%']);
  const imageScale = useTransform(progress, [0, 1], [1, 1.08]);
  const frameY = useTransform(progress, [0, 1], [0, -40]);
  const insetY = useTransform(progress, [0, 1], [0, -90]);
  const cueOpacity = useTransform(progress, [0, 0.12], [1, 0]);

  return (
    <section
      ref={sectionRef}
      aria-label="Eifa Couture — Lucknow Chikankari & silk"
      className="relative overflow-hidden bg-espresso text-ivory"
    >
      {/* The mobile story sits below the unobstructed photograph; desktop retains the split editorial layout. */}
      <div className="relative mx-auto grid w-full max-w-[1400px] items-center gap-5 px-3 pb-5 pt-3 sm:gap-8 sm:px-6 lg:min-h-[calc(100svh-5rem)] lg:grid-cols-[1.05fr_1fr] lg:gap-10 lg:px-12 lg:pb-20 lg:pt-14 xl:px-16">
        {/* Visual: rotating looks with parallax + karigar inset */}
        <motion.div
          style={parallax ? { y: frameY } : undefined}
          className={`relative min-w-0 lg:order-2 ${isVideo ? 'flex justify-center' : ''}`}
        >
          <motion.div
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            className={`relative w-full overflow-hidden rounded-xl border border-gold/30 bg-espresso lg:rounded-[1.75rem] lg:shadow-[0_20px_55px_rgba(0,0,0,0.25)] ${isVideo
              ? 'aspect-[9/16] max-w-[min(100%,calc(58svh*9/16))] sm:max-w-[min(100%,calc(64svh*9/16))] lg:max-w-[min(100%,calc(72svh*9/16))]'
              : 'aspect-[4/5] max-h-[49svh] sm:aspect-[5/4] sm:max-h-none lg:aspect-[5/5.2]'}`}
          >
            {media.mode === 'video' ? (
              <HeroVideo key={media.video} video={media.video} image={media.image} mobileImage={media.mobileImage} alt="Eifa Couture collection" priority />
            ) : media.mode === 'image' ? (
              <HeroPoster key={media.image + media.mobileImage} image={media.image} mobileImage={media.mobileImage} alt="Eifa Couture collection" priority />
            ) : (
            <motion.div
              style={parallax ? { y: imageY, scale: imageScale } : undefined}
              className="absolute inset-0 will-change-transform"
            >
              {LOOKS.map((item, i) =>
                i <= maxSeen + 1 ? (
                  <Image
                    key={item.src}
                    src={item.src}
                    alt={look === i ? item.alt : ''}
                    aria-hidden={look !== i}
                    fill
                    priority={i === 0}
                    sizes="(max-width: 640px) 96vw, (max-width: 1024px) 92vw, 48vw"
                    className={`object-cover object-[50%_12%] transition-[opacity,transform] duration-[1400ms] ease-out motion-reduce:transition-none ${
                      look === i ? 'scale-100 opacity-100' : 'scale-105 opacity-0'
                    }`}
                  />
                ) : null
              )}
            </motion.div>
            )}

            {/* Keep the browser's primary action visible before scrolling through a reel.
                Desktop keeps the original editorial text-side CTA. */}
            {isVideo && (
              <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex justify-center lg:hidden">
                <Link
                  href={banner?.link_url || '/shop?collection=new-arrivals'}
                  className="pointer-events-auto inline-flex min-h-11 max-w-full items-center justify-center rounded-full bg-gold px-5 py-2 text-center text-[11px] font-semibold uppercase leading-snug tracking-[0.10em] text-espresso shadow-[0_4px_18px_rgba(0,0,0,0.25)] transition-colors hover:bg-gold-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ivory"
                >
                  {banner?.cta_label || 'Shop New Arrivals'}
                </Link>
              </div>
            )}

            {!isVideo && <span className="absolute left-3 top-3 rounded-full bg-espresso/70 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-gold-light backdrop-blur sm:hidden">
              ✦ Since 1998 · Lucknow
            </span>}

            {isSlideshow && <div className="absolute bottom-3 right-3 flex items-center rounded-full bg-espresso/90 px-1 text-ivory">
              {LOOKS.map((item, i) => (
                <button
                  key={item.src}
                  type="button"
                  aria-label={`Show look ${i + 1}: ${item.alt}`}
                  aria-pressed={look === i}
                  onClick={() => { showLook(i); setPaused(true); }}
                  className="flex h-11 w-9 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-gold"
                >
                  <span aria-hidden="true" className={`h-1.5 rounded-full transition-[width,background-color] ${look === i ? 'w-5 bg-gold' : 'w-2 bg-ivory/60'}`} />
                </button>
              ))}
              <button
                  type="button"
                  aria-label={paused ? 'Play slideshow' : 'Pause slideshow'}
                  onClick={() => setPaused((value) => !value)}
                  className="flex h-11 w-11 items-center justify-center rounded-full text-lg focus-visible:outline-2 focus-visible:outline-gold motion-reduce:hidden"
                >
                  <span aria-hidden="true">{paused ? '▶' : 'Ⅱ'}</span>
              </button>
            </div>}
          </motion.div>

          {/* Karigar inset — the craft behind the brand (tablet/desktop only) */}
          {!isVideo && <motion.figure
            style={parallax ? { y: insetY } : undefined}
            className="absolute -bottom-6 left-3 hidden w-[34%] overflow-hidden rounded-2xl border-4 border-espresso bg-ivory shadow-[0_18px_40px_rgba(0,0,0,0.5)] sm:block lg:-bottom-8 lg:-left-6 lg:w-[38%]"
          >
            <div className="relative aspect-[4/3]">
              <Image
                src="/images/about/heritage.png"
                alt="A karigar hand-embroidering Chikankari on a wooden hoop"
                fill
                sizes="(max-width: 1024px) 34vw, 20vw"
                className="object-cover"
              />
            </div>
            <figcaption className="px-3 py-2 text-[10px] uppercase tracking-[0.18em] text-maroon sm:text-[11px]">
              Every stitch by hand
            </figcaption>
          </motion.figure>}
        </motion.div>

        {/* Story — separate from the image on every screen size. */}
        <motion.div
          className="relative min-w-0 px-3 pb-1 text-center sm:px-0 sm:pt-8 sm:text-left lg:order-1 lg:self-center lg:pt-0"
        >
          <motion.p
            className="flex items-center justify-center gap-2.5 text-[10px] uppercase tracking-[0.28em] text-gold-light sm:justify-start sm:text-xs lg:gap-3 lg:tracking-[0.32em]"
          >
            <span className="block h-px w-6 bg-gold lg:w-10" aria-hidden="true" />
            The Chikankari House of Lucknow
          </motion.p>

          <motion.h1
            className="mt-3 font-heading text-[2rem] leading-[1.08] text-ivory sm:text-5xl lg:mt-4 lg:text-6xl xl:text-[4rem]"
          >
            {banner?.title ? (
              banner.title
            ) : (
              <>
                Lucknow’s heritage,
                <span className="block italic text-gold-light">woven in silk.</span>
              </>
            )}
          </motion.h1>

          {/* Phones: one short, readable line of the story (tablet/desktop get the full paragraph below) */}
          <motion.p
            className="mx-auto mt-3 max-w-[25rem] text-sm leading-6 text-ivory/85 sm:hidden"
          >
            {banner?.subtitle || 'Hand-embroidered Chikankari on pure silk and fine cotton, made by Lucknow’s master karigars.'}
          </motion.p>

          {/* Long story copy is for tablet/desktop */}
          <motion.p
            className="mt-5 hidden max-w-xl text-base leading-8 text-ivory/85 sm:block"
          >
            {banner?.subtitle ||
              'For over two decades our family atelier has worked with Lucknow’s master karigars — hand-embroidering Chikankari on pure silk, chanderi and fine cotton. Sarees, kurtas, dupattas and silk accessories, made the slow, honest way.'}
          </motion.p>

          <motion.div className={isVideo ? 'hidden lg:mt-7 lg:block' : 'mt-4 lg:mt-7'}>
            <Link
              href={banner?.link_url || '/shop?collection=new-arrivals'}
              className="inline-flex min-h-12 items-center rounded-full bg-gold px-7 text-[11px] font-semibold uppercase tracking-[0.18em] text-espresso shadow-[0_10px_30px_rgba(200,165,72,0.35)] transition-colors hover:bg-gold-light lg:min-h-12 lg:px-7"
            >
              {banner?.cta_label || 'Shop New Arrivals'}
            </Link>

            {/* Desktop: Shop-by tiles (phones use the chip row below the image) */}
            <div className="hidden lg:block">
              <p className="mt-6 text-[11px] uppercase tracking-[0.26em] text-gold-light">Shop by</p>
              <ul className="mt-3 grid max-w-xl grid-cols-3 gap-3">
                {AUDIENCE_TILES.map((tile) => (
                  <li key={tile.href}>
                    <Link
                      href={tile.href}
                      className="group flex min-h-14 flex-row items-center overflow-hidden rounded-xl border border-gold/40 bg-espresso/60 backdrop-blur transition-colors hover:border-gold hover:bg-espresso"
                    >
                      <span className="relative block h-14 w-14 shrink-0 overflow-hidden">
                        <Image
                          src={panelImages[tile.key]?.trim() || tile.image}
                          alt=""
                          fill
                          sizes="64px"
                          className="object-cover object-[50%_20%] transition-transform duration-500 group-hover:scale-110"
                        />
                      </span>
                      <span className="px-3 py-2">
                        <span className="block text-xs font-semibold uppercase tracking-[0.12em] text-ivory">
                          {tile.label}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-tight text-ivory/80">{tile.sub}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </motion.div>

          <motion.dl
            className="mt-9 hidden max-w-xl grid-cols-4 gap-6 border-t border-gold/30 pt-6 sm:grid"
          >
            {STATS.map((stat) => (
              <div key={stat.label}>
                <dt className="sr-only">{stat.label}</dt>
                <dd className="whitespace-nowrap font-heading text-2xl text-gold-light lg:text-3xl">{stat.value}</dd>
                <dd className="mt-1 text-[11px] uppercase leading-tight tracking-[0.12em] text-ivory/80">
                  {stat.label}
                </dd>
              </div>
            ))}
          </motion.dl>
        </motion.div>
      </div>

      {/* Phones: one swipeable row of quick links instead of stacked tiles */}
      <nav aria-label="Shop by audience" className="px-3 pb-4 sm:px-6 lg:hidden">
        <ul className="flex gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {AUDIENCE_TILES.map((tile) => (
            <li key={tile.href} className="shrink-0 flex-1">
              <Link
                href={tile.href}
                className="flex min-h-11 items-center gap-2 rounded-full border border-gold/40 bg-espresso/60 py-1 pl-1 pr-3 transition-colors active:bg-espresso"
              >
                <span className="relative block h-8 w-8 shrink-0 overflow-hidden rounded-full">
                  <Image
                    src={panelImages[tile.key]?.trim() || tile.image}
                    alt=""
                    fill
                    sizes="32px"
                    className="object-cover object-[50%_20%]"
                  />
                </span>
                <span className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-[0.08em] text-ivory">
                  {tile.label.replace('For ', '')}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {/* Phones: the heritage numbers from the desktop hero, as one compact strip */}
      <dl className="mx-3 mb-4 grid grid-cols-4 gap-1 border-y border-gold/30 py-3 text-center sm:hidden">
        {STATS.map((stat) => (
          <div key={stat.label}>
            <dt className="sr-only">{stat.label}</dt>
            <dd className="whitespace-nowrap font-heading text-[15px] leading-none text-gold-light">{stat.value}</dd>
            <dd className="mt-1 text-[9px] uppercase leading-tight tracking-[0.08em] text-ivory/80">{stat.label}</dd>
          </div>
        ))}
      </dl>

      {/* Scroll cue */}
      <motion.div
        aria-hidden="true"
        style={parallax ? { opacity: cueOpacity } : undefined}
        className="pointer-events-none absolute bottom-16 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-gold-light lg:flex"
      >
        Scroll
        <span className="relative block h-10 w-px overflow-hidden bg-gold/30">
          <span className="absolute inset-x-0 top-0 h-4 animate-[eifa-scroll-cue_1.8s_ease-in-out_infinite] bg-gold motion-reduce:animate-none" />
        </span>
      </motion.div>

      {/* Moving heritage ribbon */}
      <div className="relative overflow-hidden border-y border-gold/30 bg-espresso py-2 text-ivory sm:py-3" aria-hidden="true">
        <div className={`flex w-max gap-10 whitespace-nowrap motion-reduce:animate-none ${paused || !isSlideshow ? '' : 'animate-[eifa-marquee_32s_linear_infinite]'}`}>
          {[...MARQUEE, ...MARQUEE].map((text, i) => (
            <span key={i} className="flex items-center gap-10 font-subheading text-sm italic tracking-wide sm:text-lg">
              {text}
              <span className="text-gold-light">✦</span>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
