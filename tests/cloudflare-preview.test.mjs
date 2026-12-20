import test from 'node:test';
import assert from 'node:assert/strict';
import { isPreviewRequest } from '../scripts/storefront-preview-policy.mjs';
import { previewRows } from '../scripts/storefront-preview-fixture.mjs';

test('preview allows only loopback read-only storefront requests', () => {
  for (const path of ['/', '/shop', '/product/preview-saree', '/shop/opengraph-image-56ka1w', '/sitemap.xml', '/_next/static/chunk.js']) {
    assert.equal(isPreviewRequest(new Request('http://localhost:8787' + path)), true, path);
  }
  for (const path of ['/checkout', '/admin', '/api/orders', '/api/payments/razorpay/create-order', '/auth/callback', '/account', '/api/auth/register']) {
    assert.equal(isPreviewRequest(new Request('http://localhost:8787' + path)), false, path);
  }
  assert.equal(isPreviewRequest(new Request('https://eifacouture.com/shop')), false);
  assert.equal(isPreviewRequest(new Request('http://localhost:8787/shop', { method: 'POST' })), false);
});

test('fixture distinguishes existing and missing product URLs', () => {
  assert.equal(previewRows(new URL('http://localhost/rest/v1/products?slug=eq.preview-saree')).rows[0].slug, 'preview-saree');
  assert.equal(previewRows(new URL('http://localhost/rest/v1/products?slug=eq.missing')).rows.length, 0);
  assert.equal(previewRows(new URL('http://localhost/rest/v1/collections')).total, 1);
});
