'use client';

import { useEffect, useRef, useState } from 'react';
import { getImageProps } from 'next/image';
import { DEFAULT_HERO_POSTER } from '@/lib/hero-media';

interface PosterProps {
  image: string;
  mobileImage: string;
  alt: string;
  contain?: boolean;
  priority?: boolean;
}

/** One responsive image request, with the original hero photo as a safe fallback. */
export function HeroPoster({ image, mobileImage, alt, contain, priority }: PosterProps) {
  const [failed, setFailed] = useState(false);
  const desktopSrc = failed ? DEFAULT_HERO_POSTER : image;
  const mobileSrc = failed ? DEFAULT_HERO_POSTER : mobileImage;
  const sizes = contain ? '(max-width: 767px) 100vw, 40vw' : '(max-width: 1023px) 96vw, 48vw';
  const common = { alt, fill: true as const, sizes };
  const { props: desktop } = getImageProps({ ...common, src: desktopSrc });
  const { props: mobile } = getImageProps({ ...common, src: mobileSrc });
  return (
    <picture className="absolute inset-0">
      {mobileSrc !== desktopSrc && <source media="(max-width: 639px)" srcSet={mobile.srcSet} sizes={mobile.sizes} />}
      {/* getImageProps generates the same optimized srcSet as Next Image for art direction. */}
      <img {...desktop} alt={alt} loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'}
        onError={() => setFailed(true)}
        className={contain ? 'object-contain' : 'object-cover object-[50%_12%]'} />
    </picture>
  );
}

interface VideoProps extends PosterProps {
  video: string;
  /** Admin preview stays paused until the editor clicks play. */
  preview?: boolean;
}

/** Portrait media, no overlay gradient, native silent inline playback and accessible control. */
export function HeroVideo({ video, image, mobileImage, alt, preview = false, priority }: VideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (preview) return;
    const element = videoRef.current;
    if (!element) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncPreference = () => {
      if (motion.matches) element.pause();
    };
    if (!motion.matches) void element.play().catch(() => { /* poster + play button remain */ });
    motion.addEventListener('change', syncPreference);
    return () => {
      motion.removeEventListener('change', syncPreference);
      element.pause();
    };
  }, [preview, video]);

  function togglePlayback() {
    const element = videoRef.current;
    if (!element || failed) return;
    if (element.paused) void element.play().catch(() => { /* retain the image on rejected autoplay */ });
    else element.pause();
  }

  return (
    <div className="absolute inset-0 bg-espresso">
      <HeroPoster key={image + mobileImage} image={image} mobileImage={mobileImage} alt={alt} contain priority={priority} />
      {!failed && (
        <>
          <video ref={videoRef} src={video} muted playsInline loop preload={preview ? 'none' : 'metadata'}
            aria-label="Eifa Couture collection video"
            onPlaying={() => { setReady(true); setPlaying(true); }}
            onPause={() => setPlaying(false)}
            onError={() => { setFailed(true); setPlaying(false); }}
            className={`absolute inset-0 h-full w-full bg-espresso object-contain ${ready ? 'opacity-100' : 'opacity-0'}`} />
          <button type="button" onClick={togglePlayback}
            aria-label={playing ? 'Pause hero video' : 'Play hero video'}
            className="absolute bottom-3 right-3 z-10 grid h-11 w-11 place-items-center rounded-full bg-espresso/90 text-base font-medium text-ivory focus-visible:outline-2 focus-visible:outline-gold"
            title={playing ? 'Pause video' : 'Play video'}>
            <span aria-hidden="true">{playing ? 'Ⅱ' : '▶'}</span>
          </button>
        </>
      )}
      {failed && preview && <p className="absolute bottom-3 inset-x-3 rounded bg-espresso/90 p-2 text-center text-xs text-ivory">Video could not load. The poster is shown instead.</p>}
    </div>
  );
}
