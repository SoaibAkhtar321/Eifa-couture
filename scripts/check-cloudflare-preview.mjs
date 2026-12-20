import assert from 'node:assert/strict';

const origin = 'http://127.0.0.1:8787';
const canonical = 'https://eifacouture.com';
const failures = [];

async function check(label, action) {
  try {
    await action();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures.push(label);
    console.error(`FAIL ${label}: ${error.message}`);
  }
}

async function get(path, status = 200) {
  const response = await fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Googlebot' } });
  assert.equal(response.status, status, path);
  assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
  return response;
}

for (const path of ['/', '/shop', '/women', '/men', '/accessories', '/about', '/product/preview-saree', '/collections/preview-collection']) {
  await check(`canonical and security headers ${path}`, async () => {
    const response = await get(path);
    const html = await response.text();
    assert.match(response.headers.get('content-type') || '', /text\/html/);
    assert.ok(response.headers.get('content-security-policy'), 'Content-Security-Policy');
    const link = html.match(/<link rel="canonical" href="([^"]+)"/);
    assert.ok(link, 'canonical link');
    assert.equal(new URL(link[1]).href, new URL(path, canonical).href, 'canonical domain/path');
    assert.ok(html.includes('og:title'), 'Open Graph title');
    if (path.startsWith('/product/')) assert.match(html, /"@type":"Product"/);
  });
}

await check('login and register remain non-indexable', async () => {
  for (const path of ['/login', '/register']) {
    const html = await (await get(path)).text();
    assert.match(html, /<meta name="robots" content="[^"]*noindex/);
  }
});

await check('robots.txt', async () => {
  const response = await get('/robots.txt');
  assert.ok((await response.text()).includes(`Sitemap: ${canonical}/sitemap.xml`));
});

await check('sitemap.xml with fixture URLs', async () => {
  const text = await (await get('/sitemap.xml')).text();
  for (const path of ['/shop', '/product/preview-saree', '/collections/preview-collection']) {
    assert.ok(text.includes(canonical + path), path);
  }
});

await check('branded social image', async () => {
  const html = await (await get('/shop')).text();
  const match = html.match(/<meta property="og:image" content="([^"]+)"/);
  assert.ok(match, 'Social image metadata');
  const image = new URL(match[1]);
  const response = await get(image.pathname + image.search);
  assert.match(response.headers.get('content-type') ?? '', /^image\//);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.byteLength > 1000);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);
});

await check('dynamic collection social image', async () => {
  const html = await (await get('/collections/preview-collection')).text();
  const match = html.match(/<meta property="og:image" content="([^"]+)"/);
  assert.ok(match, 'Collection social image metadata');
  const image = new URL(match[1]);
  const response = await get(image.pathname + image.search);
  assert.match(response.headers.get('content-type') ?? '', /^image\//);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.byteLength > 1000);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);
});

await check('Next image optimization', async () => {
  const response = await get('/_next/image?url=%2Fimages%2Fcategories%2Fsarees.png&w=640&q=75');
  assert.match(response.headers.get('content-type') ?? '', /^image\//);
});

await check('unknown product is not indexable', async () => {
  const response = await fetch(origin + '/product/preview-does-not-exist', {
    headers: { 'User-Agent': 'Googlebot' }, signal: AbortSignal.timeout(15000),
  });
  // Next's streaming not-found boundary can send HTTP 200 with a noindex
  // meta tag. Do not confuse that with a valid, indexable product page.
  assert.ok([404, 200].includes(response.status), 'not-found response status');
  const html = await response.text();
  assert.match(html, /Page Not Found|Product Not Found/);
  assert.match(html, /<meta name="robots" content="[^"]*noindex/);
  assert.doesNotMatch(html, /"@type":"Product"/);
});

for (const path of ['/checkout', '/api/payments/razorpay/create-order', '/admin']) {
  await check(`preview restriction ${path}`, async () => { await get(path, 403); });
}

if (failures.length) {
  console.error(`${failures.length} local compatibility checks failed.`);
  process.exitCode = 1;
}
