import assert from 'node:assert/strict';
import test from 'node:test';
import { publicProductIds, safeOrderImageUrl, toPublicProductMedia, resolveOrderItemMedia } from '../src/lib/order-product-media.ts';

const uuid = '00000000-0000-4000-8000-000000000001';
const uuid2 = '00000000-0000-4000-8000-000000000002';
const snapshot = '/images/products/saree-pink.png';
const primary = '/images/products/kurta-blue.png';

test('public lookup IDs are deduplicated, sorted and validated', () => {
  assert.deepEqual(publicProductIds([uuid2, null, uuid, uuid2, 'not-an-id']), [uuid, uuid2]);
});

test('order photo has priority over the current catalogue photo', () => {
  assert.deepEqual(resolveOrderItemMedia(snapshot, { href: '/product/saree', imageUrl: primary }), { imageUrl: snapshot, href: '/product/saree', isCurrentPhoto: false });
});

test('missing historical photo uses a clearly identified current catalogue image', () => {
  assert.deepEqual(resolveOrderItemMedia(null, { href: '/product/kurta', imageUrl: primary }), { imageUrl: primary, href: '/product/kurta', isCurrentPhoto: true });
});

test('removed or unavailable product retains snapshot and has no link', () => {
  assert.deepEqual(resolveOrderItemMedia(snapshot, undefined), { imageUrl: snapshot, href: null, isCurrentPhoto: false });
  assert.deepEqual(resolveOrderItemMedia(null, undefined), { imageUrl: null, href: null, isCurrentPhoto: false });
});

test('public media uses primary product-level gallery, never a different variant', () => {
  const row = { id: uuid, slug: 'hand-embroidered-kurta', product_images: [
    { url: snapshot, is_primary: true, sort_order: 0, variant_id: uuid2 },
    { url: primary, is_primary: true, sort_order: 5, variant_id: null },
    { url: '/images/products/kurta-white.png', is_primary: false, sort_order: 0, variant_id: null },
  ] };
  assert.deepEqual(toPublicProductMedia(row), { href: '/product/hand-embroidered-kurta', imageUrl: primary });
  assert.equal(toPublicProductMedia({ ...row, slug: '//evil.test' }).href, null);
});

test('photo URLs reject unsafe protocols and traversal', () => {
  assert.equal(safeOrderImageUrl(snapshot), snapshot);
  assert.equal(safeOrderImageUrl('https://example.com/product.webp'), 'https://example.com/product.webp');
  for (const value of ['javascript:alert(1)', 'data:image/svg+xml;base64,abc', '//example.com/x.png', '/images/../x.png', 'http://example.com/x.png', 'https://user:pass@example.com/x.png']) {
    assert.equal(safeOrderImageUrl(value), null, value);
  }
});
