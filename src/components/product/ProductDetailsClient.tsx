'use client';

import { useLayoutEffect, useState } from 'react';
import Link from 'next/link';

import ProductImageGallery from '@/components/product/ProductImageGallery';
import ProductInfo from '@/components/product/ProductInfo';
import ProductReviews from '@/components/product/ProductReviews';
import RelatedProducts from '@/components/product/RelatedProducts';

import type { Product } from '@/types';

interface ProductDetailsClientProps {
  product: Product;
  relatedProducts: Product[];
  /** Live return window from store settings (same value the database enforces). */
  returnWindowDays?: number;
}

export default function ProductDetailsClient({
  product,
  relatedProducts,
  returnWindowDays,
}: ProductDetailsClientProps) {
  // Runs before paint, eliminating the visible scroll jump.
  // Combined with key={slug} on the parent, this now runs on a fresh mount
  // every time, instead of racing a prop update on a reused instance.
  useLayoutEffect(() => {
    const html = document.documentElement;
    const toTop = () => {
      // Smooth scrolling (if any) must not turn this into a slow animation.
      const previous = html.style.scrollBehavior;
      html.style.scrollBehavior = 'auto';
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      html.style.scrollBehavior = previous;
    };
    toTop();

    // The page grows as images and sections load, and the browser can restore
    // the previous page's scroll offset. Re-apply the reset a moment later,
    // unless the shopper has already started scrolling themselves.
    let userMoved = false;
    const markMoved = () => {
      userMoved = true;
    };
    window.addEventListener('wheel', markMoved, { passive: true, once: true });
    window.addEventListener('touchstart', markMoved, { passive: true, once: true });
    window.addEventListener('keydown', markMoved, { once: true });

    const frame = window.requestAnimationFrame(() => {
      if (!userMoved) toTop();
    });
    const timer = window.setTimeout(() => {
      if (!userMoved) toTop();
    }, 250);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.removeEventListener('wheel', markMoved);
      window.removeEventListener('touchstart', markMoved);
      window.removeEventListener('keydown', markMoved);
    };
  }, []);

  // Owned here (not inside ProductInfo) purely so the gallery — a
  // sibling — can react to it too. ProductInfo still owns size and
  // every other selection field; this is the one piece both halves
  // of the page need.
  const [selectedColor, setSelectedColor] = useState('');
  const galleryImages =
    (selectedColor && product.imagesByColor[selectedColor]?.length
      ? product.imagesByColor[selectedColor]
      : product.images) ?? product.images;

  if (!product) return null;

  return (
    <div className="bg-ivory w-full overflow-x-hidden">
      <section className="border-b border-beige bg-ivory">
        <div className="luxury-container py-2.5 sm:py-3">
          <nav
            aria-label="Breadcrumb"
            className="flex flex-wrap items-center gap-2 text-xs text-ink-soft sm:text-[11px]"
          >
            <Link href="/" className="transition-colors duration-300 hover:text-maroon">
              Home
            </Link>
            <span>/</span>
            <Link href="/shop" className="transition-colors duration-300 hover:text-maroon">
              Shop
            </Link>
            <span>/</span>
            <span className="line-clamp-1 text-ink-soft">
              {product.name || 'Product Details'}
            </span>
          </nav>
        </div>
      </section>

      {/* min-h-[400vh] removed — it was reserving 4x viewport height
          regardless of actual content, which is what was pushing
          the landing position into Reviews/Related/footer. */}
      <section className="pb-10 pt-3 sm:pb-12 sm:pt-5 lg:pb-16 lg:pt-8">
        <div className="luxury-container">
          <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-8 xl:gap-12">
            <ProductImageGallery product={product} images={galleryImages} />
            <ProductInfo product={product} onColorChange={setSelectedColor} returnWindowDays={returnWindowDays} />
          </div>
        </div>
      </section>

      <ProductReviews product={product} />
      <RelatedProducts products={relatedProducts} />
    </div>
  );
}