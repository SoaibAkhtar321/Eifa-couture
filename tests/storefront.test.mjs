import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// The storefront helpers have TypeScript-only imports and the project's @ alias.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { isSafeRedirectPath, sanitizeRedirectPath } = await import('../src/lib/utils.ts');
const { getUserDisplayName } = await import('../src/lib/user-display.ts');
const { productMatchesPrice, sortProducts } = await import('../src/lib/search.ts');
const { DEFAULT_SHOP_FILTERS, parseShopFilters, shopFiltersToQuery } = await import('../src/lib/shop-filters.ts');
const { mapProductRow, fetchProductBySlug } = await import('../src/lib/data/products.ts');
const { fetchShopProducts } = await import('../src/lib/data/shop.ts');

test('auth redirect only accepts same-origin paths', () => {
  for (const path of ['/account', '/shop?collection=new-arrivals', '/account/settings#profile']) {
    assert.equal(isSafeRedirectPath(path), true);
  }
  for (const path of [null, 'https://example.org', '//example.org', '/\\example.org', '/\n/example.org', '/\t/example.org']) {
    assert.equal(sanitizeRedirectPath(path), '/account');
  }
});

test('customer display name safely handles malformed metadata', () => {
  assert.equal(getUserDisplayName({ user_metadata: { full_name: '  Aisha  ' } }), 'Aisha');
  assert.equal(getUserDisplayName({ email: 'customer@example.org', user_metadata: { full_name: {} } }), 'customer');
});

function row(index, overrides = {}) {
  return {
    id: `product-${index}`,
    name: `Piece ${index}`,
    slug: `piece-${index}`,
    price: 5000,
    short_description: 'Chikankari',
    description: 'Chikankari',
    is_active: true,
    created_at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
    categories: { slug: 'kurtas' },
    product_images: [],
    product_variants: [{
      id: `variant-${index}`, size: 'M', color_name: 'Ivory', color_hex: '#fff',
      price_override: index === 0 ? 1500 : null, is_active: true,
      inventory: { quantity: 4, reserved: 1 },
    }],
    ...overrides,
  };
}

// Query double for verifying range, ordering and failure behaviour with no live customer data.
function db(rows, error = null) {
  return {
    from() {
      const builder = {
        select() { return this; }, eq() { return this; }, is() { return this; },
        order() { return this; }, in() { return this; }, or() { return this; },
        range(start, end) { return Promise.resolve({ data: error ? null : rows.slice(start, end + 1), count: rows.length, error }); },
        maybeSingle() { return Promise.resolve({ data: null, error }); },
      };
      return builder;
    },
  };
}

test('search price filters and sorting use the displayed variant price', () => {
  const first = mapProductRow(row(0));
  const second = mapProductRow(row(1));
  assert.equal(first.minPrice, 1500);
  assert.equal(productMatchesPrice(first, 'under-2000'), true);
  assert.equal(productMatchesPrice(first, '4000-7000'), false);
  assert.deepEqual(sortProducts([second, first], 'price-low-high').map((p) => p.id), [first.id, second.id]);
});

test('product card fallback uses actual variant photography', () => {
  const product = mapProductRow(row(0, { product_images: [{ variant_id: 'variant-0', is_primary: true, sort_order: 0, url: '/ivory.jpg' }] }));
  assert.deepEqual(product.images, ['/ivory.jpg']);
});

test('shop can access products beyond the old 96-product limit', async () => {
  const products = Array.from({ length: 110 }, (_, index) => row(index));
  const filters = parseShopFilters({ page: '9' });
  const result = await fetchShopProducts(db(products), filters, []);
  assert.equal(result.total, 110);
  assert.equal(result.products[0].id, 'product-96');
  assert.equal(result.products.length, 12);
  assert.equal(new URLSearchParams(shopFiltersToQuery(filters)).get('page'), '9');
  assert.equal(parseShopFilters({ page: '-2' }).page, 1);
});

test('derived shop filters scan beyond the first batch, use variant stock and sort by displayed price', async () => {
  const rows = Array.from({ length: 205 }, (_, index) => row(index + 1));
  rows.push(row(0));
  const filters = { ...DEFAULT_SHOP_FILTERS, price: 'under-2000', inStock: true, sizes: ['M'], sort: 'price-low-high' };
  const result = await fetchShopProducts(db(rows), filters, []);
  assert.equal(result.total, 1);
  assert.equal(result.products[0].id, 'product-0');
  assert.equal((await fetchShopProducts(db(rows), { ...filters, colors: ['Blue'] }, [])).total, 0);
});

test('catalogue failures do not look like empty products or missing product URLs', async () => {
  const broken = db([], { message: 'Unavailable' });
  await assert.rejects(fetchShopProducts(broken, DEFAULT_SHOP_FILTERS, []), /Unable to load/);
  await assert.rejects(fetchProductBySlug(broken, 'any'), /Unable to load/);
});
