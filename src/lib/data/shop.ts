/* ============================================
   EIFA COUTURE — Shop data access (server-side filtering)
   ============================================
   The shop page used to download every product and filter in the
   browser. Base filters and normal pagination run in Supabase; derived
   variant price and inventory filters run on the server. Only the
   requested page of products is sent to the client.
   ============================================ */

import type { SupabaseClient } from '@supabase/supabase-js';

import { expandCategorySlugs, type Audience } from '@/lib/catalog';
import { SIZES } from '@/lib/constants';
import { mapProductRow, PRODUCT_SELECT, type ProductRow } from '@/lib/data/products';
import { productMatchesPrice } from '@/lib/search';
import type { ShopFilters } from '@/lib/shop-filters';
import type { Category, Product } from '@/types';

export interface ShopFacets {
  sizes: string[];
  colors: { name: string; hex: string }[];
  fabrics: string[];
}

export interface ShopResult {
  products: Product[];
  total: number;
}

const EMPTY: ShopResult = { products: [], total: 0 };

/** Strips characters that have a meaning inside a PostgREST filter. */
function safeSearchTerm(value: string): string {
  return value.replace(/[%*,()"\\:]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Derived filters must use the same active variants and price as the displayed card. */
function matchesDerivedFilters(product: Product, filters: ShopFilters): boolean {
  if (!productMatchesPrice(product, filters.price)) return false;
  if (!filters.sizes.length && !filters.colors.length && !filters.inStock) return true;
  return product.variants.some((variant) =>
    (!filters.sizes.length || filters.sizes.includes(variant.size)) &&
    (!filters.colors.length || filters.colors.includes(variant.colorName)) &&
    (!filters.inStock || variant.stock > 0)
  );
}

export async function fetchShopProducts(
  supabase: SupabaseClient,
  filters: ShopFilters,
  categories: Category[]
): Promise<ShopResult> {
  // Category (plus its sub-categories) -> ids. An unknown slug is ignored.
  let categoryIds: string[] | null = null;
  if (filters.category && categories.some((c) => c.slug === filters.category)) {
    const slugs = expandCategorySlugs(categories, [filters.category]);
    categoryIds = categories.filter((c) => slugs.has(c.slug)).map((c) => c.id);
  }

  let fabricIds: string[] | null = null;
  if (filters.fabrics.length) {
    const { data, error } = await supabase.from('fabrics').select('id').in('name', filters.fabrics);
    if (error) throw new Error('Unable to load shop filters.', { cause: error });
    fabricIds = (data ?? []).map((row: { id: string }) => row.id);
    if (!fabricIds.length) return EMPTY;
  }

  let query = supabase
    .from('products')
    .select(PRODUCT_SELECT, { count: 'exact' })
    .eq('is_active', true)
    .is('deleted_at', null);

  // Strict: the product's OWN audience, never guessed from the category.
  if (filters.audience) query = query.eq('audience', filters.audience satisfies Audience);
  if (categoryIds) query = query.in('category_id', categoryIds);
  if (filters.collection === 'new-arrivals') query = query.eq('is_new_arrival', true);
  if (filters.collection === 'best-sellers') query = query.eq('is_best_seller', true);
  if (filters.collection === 'featured') query = query.eq('is_featured', true);
  if (fabricIds) query = query.in('fabric_id', fabricIds);

  const term = safeSearchTerm(filters.q);
  if (term) {
    query = query.or(
      `name.ilike.%${term}%,short_description.ilike.%${term}%,description.ilike.%${term}%`
    );
  }

  query = query.order('created_at', { ascending: false }).order('id', { ascending: true });

  const offset = ((filters.page ?? 1) - 1) * filters.limit;
  const needsDerivedValues = filters.price !== 'all' || filters.inStock ||
    filters.sizes.length > 0 || filters.colors.length > 0 || filters.sort !== 'newest';

  if (!needsDerivedValues) {
    const { data, error, count } = await query.range(offset, offset + filters.limit - 1);
    if (error?.code === 'PGRST103' && offset > 0) return { products: [], total: count ?? 0 };
    if (error || !data) throw new Error('Unable to load the shop catalogue.', { cause: error });
    return { products: (data as unknown as ProductRow[]).map(mapProductRow), total: count ?? data.length };
  }

  // The card price and matching stock are derived from joined active variants.
  // Scan the already narrowed catalogue in bounded batches, then page the
  // exact results. No entire catalogue is sent to the browser. A database
  // view/index for these derived values would be a future scaling optimization.
  const matches: Product[] = [];
  const batchSize = 200;
  let start = 0;
  while (true) {
    const { data, error, count } = await query.range(start, start + batchSize - 1);
    if (error?.code === 'PGRST103' && start > 0) break;
    if (error || !data) throw new Error('Unable to load the shop catalogue.', { cause: error });
    if (!data.length) break;
    for (const row of data as unknown as ProductRow[]) {
      const product = mapProductRow(row);
      if (matchesDerivedFilters(product, filters)) matches.push(product);
    }
    start += data.length;
    if (count !== null && start >= count) break;
  }

  // Stable JS sort preserves the created_at / id tie-breaker from the DB.
  if (filters.sort === 'price-low-high') matches.sort((a, b) => a.minPrice - b.minPrice);
  if (filters.sort === 'price-high-low') matches.sort((a, b) => b.minPrice - a.minPrice);
  return { products: matches.slice(offset, offset + filters.limit), total: matches.length };
}

/**
 * Filter options that actually exist in the catalogue (scoped to the
 * chosen audience), so a shopper is never offered a size, colour or
 * fabric that matches nothing.
 */
export async function fetchShopFacets(
  supabase: SupabaseClient,
  audience: Audience | null
): Promise<ShopFacets> {
  let variantQuery = supabase
    .from('product_variants')
    .select('size, color_name, color_hex, products!inner ( is_active, deleted_at, audience )')
    .eq('is_active', true)
    .eq('products.is_active', true)
    .is('products.deleted_at', null);
  let fabricQuery = supabase
    .from('products')
    .select('fabrics ( name )')
    .eq('is_active', true)
    .is('deleted_at', null)
    .not('fabric_id', 'is', null);
  if (audience) {
    variantQuery = variantQuery.eq('products.audience', audience);
    fabricQuery = fabricQuery.eq('audience', audience);
  }

  const [variantResult, fabricResult] = await Promise.all([variantQuery.limit(5000), fabricQuery.limit(1000)]);

  const sizeSet = new Set<string>();
  const colorMap = new Map<string, string>();
  for (const row of (variantResult.data ?? []) as unknown as {
    size: string;
    color_name: string;
    color_hex: string | null;
  }[]) {
    sizeSet.add(row.size);
    if (!colorMap.has(row.color_name)) colorMap.set(row.color_name, row.color_hex ?? '#CCCCCC');
  }

  const order = new Map<string, number>(SIZES.map((size, index) => [size, index]));
  const sizes = Array.from(sizeSet).sort((a, b) => {
    const oa = order.get(a) ?? 99;
    const ob = order.get(b) ?? 99;
    return oa === ob ? a.localeCompare(b) : oa - ob;
  });

  const fabrics = Array.from(
    new Set(
      ((fabricResult.data ?? []) as unknown as { fabrics: { name: string } | { name: string }[] | null }[])
        .map((row) => (Array.isArray(row.fabrics) ? row.fabrics[0]?.name : row.fabrics?.name))
        .filter((name): name is string => !!name)
    )
  ).sort((a, b) => a.localeCompare(b));

  return {
    sizes,
    colors: Array.from(colorMap, ([name, hex]) => ({ name, hex })).sort((a, b) => a.name.localeCompare(b.name)),
    fabrics,
  };
}
