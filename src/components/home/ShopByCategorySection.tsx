import Link from 'next/link';

import SectionHeader from '@/components/home/SectionHeader';
import Reveal from '@/components/motion/Reveal';
import { StaggerGroup, StaggerItem } from '@/components/motion/Stagger';
import CategoryImage from '@/components/ui/CategoryImage';
import { createClient } from '@/lib/supabase/server';
import { fetchActiveCategoriesWithImages } from '@/lib/data/categories';

function getCategoryHref(slug: string) {
  return `/shop?category=${slug}`;
}

/**
 * Card sizes for ANY number of categories (1 to 12+). Rows are centred
 * (flex-wrap + justify-center), so a short last row never leaves a hole.
 * Gaps are 12px (mobile), 20px (md) and 24px (lg), matching the classes
 * on the grid; the calc() widths subtract each breakpoint's share of the
 * gaps. Class names are written out in full so Tailwind can see them.
 *
 *   mobile : 2 columns (a single category is one centred card)
 *   tablet : 2 columns for 2 or 4 categories, otherwise 3
 *   desktop: 1-4 categories fill one row, then 3 (5, 6, 9), 5 (10) or 4
 */
function getCategoryGrid(count: number): { container: string; item: string } {
  if (count <= 1) {
    return { container: '', item: 'w-full max-w-[320px]' };
  }

  const base = 'w-[calc(50%-6px)]';
  const md = count === 2 || count === 4 ? 'md:w-[calc(50%-10px)]' : 'md:w-[calc(33.333%-14px)]';

  let lg: string;
  if (count === 2) lg = 'lg:w-[calc(50%-12px)]';
  else if (count === 3 || count === 5 || count === 6 || count === 9) lg = 'lg:w-[calc(33.333%-16px)]';
  else if (count === 10) lg = 'lg:w-[calc(20%-20px)]';
  else lg = 'lg:w-[calc(25%-18px)]';

  return {
    container: count === 2 ? 'mx-auto max-w-3xl' : '',
    item: `${base} ${md} ${lg}`,
  };
}

interface ShopByCategorySectionProps {
  limit?: number;
  title?: string | null;
  subtitle?: string | null;
}

export default async function ShopByCategorySection({
  limit,
  title,
  subtitle,
}: ShopByCategorySectionProps = {}) {
  const supabase = await createClient();
  const allCategories = await fetchActiveCategoriesWithImages(supabase);
  const topLevel = allCategories.filter((category) => !category.parentId);
  const categories = limit ? topLevel.slice(0, limit) : topLevel;

  if (categories.length === 0) return null;

  const count = categories.length;
  const grid = getCategoryGrid(count);

  return (
    <section
      className="bg-beige py-10 sm:py-12 md:py-14 lg:py-16"
      aria-labelledby="categories-heading"
    >
      <div className="luxury-container">
        <SectionHeader
          id="categories-heading"
          eyebrow="Explore"
          title={title || 'Shop by Category'}
          subtitle={
            subtitle ||
            'Move directly into the collection you are looking for — from handcrafted Chikankari classics to festive accessories.'
          }
        />

        <StaggerGroup className={`flex flex-wrap justify-center gap-3 md:gap-5 lg:gap-6 ${grid.container}`}>
          {categories.map((category, index) => (
            <StaggerItem key={category.id} className={`group ${grid.item}`}>
              <Link
                href={getCategoryHref(category.slug)}
                className="flex h-full flex-col overflow-hidden rounded-xl bg-white ring-1 ring-gold-deep/30 hover:ring-maroon"
                aria-label={`Explore ${category.name}`}
              >
                <div className="relative aspect-[4/5] overflow-hidden bg-beige">
                  <CategoryImage src={category.image} name={category.name} priority={index < 2}
                    sizes="(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw"
                    className="object-cover object-center transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none" />
                </div>
                <div className="flex min-h-[64px] flex-1 items-center justify-between gap-2 bg-white px-3 py-3 sm:px-4">
                  <h3 className="min-w-0 break-words font-heading text-base leading-tight text-ink sm:text-xl">{category.name}</h3>
                  <span aria-hidden="true" className="shrink-0 text-lg text-maroon">→</span>
                </div>
              </Link>
            </StaggerItem>
          ))}
        </StaggerGroup>

        <Reveal className="mt-8 flex justify-center md:mt-10">
          <Link href="/shop" className="btn-luxury btn-luxury-secondary">
            View All Collections
          </Link>
        </Reveal>
      </div>
    </section>
  );
}
