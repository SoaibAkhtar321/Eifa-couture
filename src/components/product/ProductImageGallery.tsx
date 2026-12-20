'use client';

import { useEffect, useRef, useState } from 'react';
import ProductImage from '@/components/ui/ProductImage';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import type { Product } from '@/types';

interface ProductImageGalleryProps {
  product: Product;
  images?: string[];
}

export default function ProductImageGallery({ product, images = product.images }: ProductImageGalleryProps) {
  // Remount gallery selection only when the gallery changes (e.g. a different colour).
  return <Gallery key={JSON.stringify(images)} product={product} images={images} />;
}

function Gallery({ product, images }: { product: Product; images: string[] }) {
  const [index, setIndex] = useState(0);
  const [isZoomOpen, setIsZoomOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const dialog = useRef<HTMLDivElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  useBodyScrollLock(isZoomOpen);

  const count = images.length || 1;
  const current = Math.max(0, Math.min(index, count - 1));
  const selected = images[current] ?? '';
  const gallery = images.length ? images : [''];
  const choose = (next: number) => {
    const safe = (next + count) % count;
    setIndex(safe);
    if (track.current?.clientWidth) track.current.scrollTo({ left: safe * track.current.clientWidth, behavior: 'instant' });
  };

  useEffect(() => {
    if (!isZoomOpen) return;
    closeButton.current?.focus();
    const previous = opener.current;
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [isZoomOpen]);

  useEffect(() => {
    if (!isZoomOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (track.current?.clientWidth) track.current.scrollTo({ left: current * track.current.clientWidth, behavior: 'instant' });
        setIsZoomOpen(false);
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? -1 : 1;
        setIndex((value) => (value + delta + count) % count);
      }
      if (event.key === 'Tab') {
        const buttons = [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        if (!buttons.length) return;
        if (event.shiftKey && document.activeElement === buttons[0]) {
          event.preventDefault(); buttons.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
          event.preventDefault(); buttons[0].focus();
        }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isZoomOpen, count, current]);

  function openZoom(event: React.MouseEvent<HTMLButtonElement>, next = current) {
    opener.current = event.currentTarget;
    setIndex(next);
    setIsZoomOpen(true);
  }
  function finishZoom() {
    if (track.current?.clientWidth) track.current.scrollTo({ left: current * track.current.clientWidth, behavior: 'instant' });
    setIsZoomOpen(false);
  }

  return (
    <div className="min-w-0 w-full">
      {/* Small screens: a bounded, full-product photo with native swipe and visible thumbnails. */}
      <div className="lg:hidden">
        <div ref={track}
          className="flex snap-x snap-mandatory overflow-x-auto rounded-lg bg-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onScroll={(event) => {
            const element = event.currentTarget;
            if (element.clientWidth) setIndex(Math.max(0, Math.min(count - 1, Math.round(element.scrollLeft / element.clientWidth))));
          }} role="group" aria-roledescription="carousel" aria-label={`${product.name} photos`}>
          {gallery.map((image, position) => (
            <button key={`${position}-${image}`} type="button" onClick={(event) => openZoom(event, position)}
              aria-label={`Zoom photo ${position + 1} of ${count}`}
              className="relative aspect-[4/5] max-h-[54svh] w-full shrink-0 snap-center overflow-hidden bg-white">
              <ProductImage src={image} alt={`${product.name} photo ${position + 1}`} fill priority={position === 0}
                sizes="100vw" className="object-contain" />
            </button>
          ))}
        </div>
        {count > 1 && <div className="mt-2 flex items-center gap-3">
          <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto py-1">
            {gallery.map((image, position) => (
              <button key={`${position}-${image}`} type="button" onClick={() => choose(position)}
                aria-label={`Show photo ${position + 1}`} aria-pressed={position === current}
                className={`relative h-14 w-12 shrink-0 overflow-hidden rounded border-2 bg-white ${position === current ? 'border-maroon' : 'border-beige'}`}>
                <ProductImage src={image} alt="" fill sizes="48px" className="object-contain" />
              </button>
            ))}
          </div>
          <span className="shrink-0 text-xs font-medium text-ink-muted" aria-live="polite">{current + 1} / {count}</span>
        </div>}
      </div>

      {/* Desktop: one large portrait viewing area and a compact thumbnail rail. */}
      <div className="hidden min-w-0 gap-3 lg:grid lg:grid-cols-[76px_minmax(0,1fr)]">
        <div className="flex max-h-[min(70svh,640px)] flex-col gap-2 overflow-y-auto pr-1">
          {gallery.map((image, position) => (
            <button key={`${position}-${image}`} type="button" onClick={() => choose(position)}
              aria-label={`View product image ${position + 1}`} aria-pressed={position === current}
              className={`relative h-20 w-full shrink-0 overflow-hidden rounded border-2 bg-white ${position === current ? 'border-maroon' : 'border-beige hover:border-maroon'}`}>
              <ProductImage src={image} alt="" fill sizes="76px" className="object-contain" />
            </button>
          ))}
        </div>
        <button type="button" onClick={(event) => openZoom(event)}
          className="relative aspect-[4/5] max-h-[min(70svh,640px)] w-full cursor-zoom-in overflow-hidden rounded-lg border border-beige bg-white"
          aria-label={`Zoom ${product.name}`}>
          <ProductImage src={selected} alt={product.name} fill priority sizes="(max-width: 1279px) 45vw, 560px" className="object-contain" />
          <span className="absolute bottom-3 right-3 rounded bg-ivory px-3 py-1.5 text-xs font-medium text-ink shadow-sm">Zoom</span>
        </button>
      </div>

      {isZoomOpen && (
        <div ref={dialog} role="dialog" aria-modal="true" aria-label={`${product.name} image viewer`}
          className="fixed inset-0 z-(--z-fullscreen) flex items-center justify-center bg-charcoal/95 p-4">
          <button ref={closeButton} type="button" aria-label="Close image zoom" onClick={finishZoom}
            className="absolute right-4 top-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/60 bg-charcoal text-2xl text-white">×</button>
          {count > 1 && <>
            <button type="button" onClick={() => choose(current - 1)} aria-label="Previous photo"
              className="absolute left-3 top-1/2 z-10 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-white/60 bg-charcoal text-2xl text-white">‹</button>
            <button type="button" onClick={() => choose(current + 1)} aria-label="Next photo"
              className="absolute right-3 top-1/2 z-10 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-white/60 bg-charcoal text-2xl text-white">›</button>
          </>}
          <div className="relative h-[82svh] w-full max-w-4xl">
            <ProductImage src={selected} alt={product.name} fill sizes="90vw" className="object-contain" />
          </div>
          <span className="absolute bottom-3 rounded bg-charcoal px-3 py-1 text-sm text-white" aria-live="polite">{current + 1} / {count}</span>
        </div>
      )}
    </div>
  );
}
