import Link from 'next/link';

import AudienceBanner from '@/components/audience/AudienceBanner';
import Reveal from '@/components/motion/Reveal';
import { StaggerGroup, StaggerItem } from '@/components/motion/Stagger';
import ProductCard from '@/components/product/ProductCard';
import CategoryImage from '@/components/ui/CategoryImage';
import { getAudienceContent } from '@/lib/audience-content';
import { getAudiencePanelImage } from '@/lib/data/audience-panels';
import { getAudienceRootCategories, type Audience } from '@/lib/catalog';
import { fetchActiveCategoriesWithImages } from '@/lib/data/categories';
import { fetchProductsByAudience } from '@/lib/data/products';
import { createClient } from '@/lib/supabase/server';

const OTHERS: Record<Audience, { href: string; label: string }[]> = {
  women: [
    { href: '/men', label: "Men's Collection" },
    { href: '/accessories', label: 'Bags & Accessories' },
  ],
  men: [
    { href: '/women', label: "Women's Collection" },
    { href: '/accessories', label: 'Bags & Accessories' },
  ],
  accessories: [
    { href: '/women', label: "Women's Collection" },
    { href: '/men', label: "Men's Collection" },
  ],
};

/**
 * Dedicated page for one audience (/women, /men, /accessories): editorial
 * banner, that audience's categories, then every product of that
 * audience only (strict `products.audience` filter, server-side).
 */
export default async function AudiencePage({ audience }: { audience: Audience }) {
  const supabase = await createClient();
  const [products, allCategories, panelImage] = await Promise.all([
    fetchProductsByAudience(supabase, audience, 60),
    fetchActiveCategoriesWithImages(supabase),
    getAudiencePanelImage(audience),
  ]);
  const content = getAudienceContent(audience, panelImage);
  const categories = getAudienceRootCategories(allCategories, audience);

  return (
    <main>
      <section className="bg-ivory py-5 md:py-8" aria-labelledby="audience-title">
        <div className="luxury-container">
          <AudienceBanner content={content} headingId="audience-title" headingLevel="h1" priority />
        </div>
      </section>

      {categories.length > 0 && (
        <section className="bg-parchment py-10 md:py-14" aria-label={`${content.title} categories`}>
          <div className="luxury-container">
            <StaggerGroup className="flex flex-wrap justify-center gap-3 md:gap-5">
              {categories.map((category) => (
                <StaggerItem key={category.id} className="w-[calc(50%-6px)] sm:w-60 md:w-64">
                  <Link
                    href={`/shop?audience=${audience}&category=${category.slug}`}
                    className="group flex h-full flex-col overflow-hidden rounded-xl bg-white ring-1 ring-gold-deep/30 hover:ring-maroon"
                  >
                    <div className="relative aspect-[4/5] overflow-hidden bg-beige">
                      <CategoryImage src={category.image} name={category.name} sizes="(max-width: 640px) 50vw, 256px"
                        className="object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none" />
                    </div>
                    <span className="flex min-h-[64px] flex-1 items-center justify-between gap-2 bg-white p-3 font-heading text-base text-ink sm:text-xl">
                      <span className="min-w-0 break-words">{category.name}</span>
                      <span aria-hidden="true" className="text-maroon">→</span>
                    </span>
                  </Link>
                </StaggerItem>
              ))}
            </StaggerGroup>
          </div>
        </section>
      )}

      <section className="bg-ivory py-12 md:py-16" aria-labelledby="audience-products">
        <div className="luxury-container">
          <Reveal className="mb-8 flex flex-col items-center text-center md:mb-12">
            <h2 id="audience-products" className="font-heading text-3xl text-ink md:text-5xl">
              {content.title}
            </h2>
            {products.length > 0 && (
              <p className="mt-3 text-sm text-ink-soft">
                {products.length} {products.length === 1 ? 'piece' : 'pieces'}
              </p>
            )}
          </Reveal>

          {products.length > 0 ? (
            <StaggerGroup className="flex flex-wrap justify-center gap-3 sm:gap-5">
              {products.map((product) => (
                <StaggerItem
                  key={product.id}
                  className="w-[calc(50%-6px)] sm:w-[calc(33.333%-14px)] lg:w-[calc(25%-15px)]"
                >
                  <ProductCard product={product} />
                </StaggerItem>
              ))}
            </StaggerGroup>
          ) : (
            <div className="mx-auto max-w-lg rounded-2xl border border-gold-deep/40 bg-white/60 px-6 py-12 text-center">
              <p className="font-heading text-2xl text-ink md:text-3xl">No pieces listed here yet</p>
              <p className="mt-3 text-sm leading-7 text-ink-soft md:text-base">
                Products added to this collection will appear on this page.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                {OTHERS[audience].map((other) => (
                  <Link
                    key={other.href}
                    href={other.href}
                    className="inline-flex min-h-11 items-center rounded-full border border-gold-deep px-6 text-[11px] font-medium uppercase tracking-[0.18em] text-ink transition-colors hover:bg-gold-deep hover:text-white"
                  >
                    {other.label}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
