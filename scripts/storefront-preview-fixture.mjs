// Deliberately fictitious content for local SEO and rendering checks.
// This module is never imported by the production storefront.
const date = '2026-01-01T00:00:00Z';
const category = {
  id: 'preview-category', name: 'Preview category', slug: 'sarees',
  description: 'Local compatibility fixture', image_url: '/images/categories/sarees.png',
  audience: 'women', parent_id: null, sort_order: 1, is_active: true,
  deleted_at: null, created_at: date, updated_at: date,
};
const product = {
  id: 'preview-product', name: 'Preview Chikankari Saree', slug: 'preview-saree',
  description: 'Fictitious product for local rendering tests only.',
  short_description: 'Local compatibility fixture', price: 1200, compare_at_price: null,
  category_id: category.id, fabric_id: null, audience: 'women', tags: [],
  is_featured: true, is_best_seller: false, is_new_arrival: true, is_active: true,
  seo_title: 'Preview Chikankari Saree', seo_description: 'Local compatibility fixture',
  seo_keywords: [], rating_avg: 0, rating_count: 0, deleted_at: null,
  created_at: date, updated_at: date, product_type: 'simple', sku: 'PREVIEW-001',
  stock_quantity: 0, track_inventory: true, allow_backorders: false,
  categories: { slug: category.slug }, fabrics: null, product_variants: [],
  product_images: [{ id: 'preview-photo', url: category.image_url, alt_text: category.name,
    sort_order: 1, is_primary: true, variant_id: null }],
};
const collection = {
  id: 'preview-collection', name: 'Preview Collection', slug: 'preview-collection',
  description: 'Local compatibility fixture', image_url: category.image_url,
  is_featured: true, show_in_menu: true, sort_order: 1, is_active: true,
  starts_at: null, ends_at: null, deleted_at: null, created_at: date, updated_at: date,
};
const tables = {
  products: [product], collections: [collection], categories: [category],
  product_collections: [{ collection_id: collection.id, sort_order: 1, products: product }],
};

export function previewRows(url) {
  let rows = tables[url.pathname.split('/').at(-1)] ?? [];
  for (const key of ['slug', 'id', 'audience', 'category_id', 'collection_id']) {
    const filter = url.searchParams.get(key);
    if (filter?.startsWith('eq.')) rows = rows.filter((row) => row[key] === filter.slice(3));
    if (filter?.startsWith('neq.')) rows = rows.filter((row) => row[key] !== filter.slice(4));
  }
  const offset = Number(url.searchParams.get('offset') || 0);
  const limit = Number(url.searchParams.get('limit') || rows.length);
  return { total: rows.length, rows: rows.slice(offset, offset + limit) };
}
