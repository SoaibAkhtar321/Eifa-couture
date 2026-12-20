/** Only public catalogue metadata and image snapshots already associated with an order. */
export interface PublicProductMedia {
  href: string | null;
  imageUrl: string | null;
}
export type PublicProductMediaMap = Readonly<Record<string, PublicProductMedia>>;

type PublicGalleryImage = {
  url: string;
  is_primary: boolean;
  sort_order: number;
  variant_id: string | null;
};

export interface PublicProductRow {
  id: string;
  slug: string | null;
  product_images?: PublicGalleryImage[] | null;
}

export function publicProductIds(ids: readonly (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))].sort();
}

export function safeOrderImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^\/images\/[a-z0-9/_-]+\.(png|jpe?g|webp|avif)$/i.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? value : null;
  } catch {
    return null;
  }
}

/** Product-level images only; never substitute another variant's photo. */
export function toPublicProductMedia(row: PublicProductRow): PublicProductMedia {
  const slug = row.slug;
  const href = slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? `/product/${slug}` : null;
  const images = (row.product_images ?? [])
    .filter((image) => !image.variant_id && safeOrderImageUrl(image.url))
    .slice()
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.sort_order - b.sort_order);
  return { href, imageUrl: images[0]?.url ?? null };
}

export function resolveOrderItemMedia(snapshot: string | null | undefined, product: PublicProductMedia | undefined) {
  const historicalImage = safeOrderImageUrl(snapshot);
  const currentImage = safeOrderImageUrl(product?.imageUrl);
  return {
    imageUrl: historicalImage ?? currentImage,
    href: product?.href ?? null,
    isCurrentPhoto: !historicalImage && Boolean(currentImage),
  };
}
