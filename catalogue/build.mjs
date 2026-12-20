import { readFile, mkdir, writeFile, copyFile, rm, stat } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GENERATED = resolve(ROOT, 'catalogue/.generated');
const PUBLIC = resolve(ROOT, 'public');
const NAV = [['Shop all','/shop'], ['Women','/women'], ['Men','/men'], ['Accessories','/accessories'], ['About','/about']];
const GROUPS = {
  women: { label: 'Women', image: '/images/collections/women.png' },
  men: { label: 'Men', image: '/images/collections/men.png' },
  accessories: { label: 'Accessories', image: '/images/categories/dupattas.png' },
};
const PER_PAGE = 36;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
function requiredText(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid ' + field);
  return value.trim();
}
function slug(value) {
  if (typeof value !== 'string' || value.length > 140 || !slugPattern.test(value)) throw new Error('Invalid catalogue slug');
  return value;
}
function imagePath(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Invalid image URL');
  if (/^\/images\/[A-Za-z0-9_./-]+\.(?:png|jpg|jpeg|webp|avif)$/.test(value) && value.split('/').slice(1).every((part) => part && part !== '.' && part !== '..')) return value;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) throw new Error('Images must be public HTTPS URLs or bundled image paths');
  return url.href;
}
export function validateOrigin(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port || url.hostname.endsWith('.') || !url.hostname.includes('.') ||
      ['eifacouture.com','www.eifacouture.com','localhost','127.0.0.1','[::1]'].includes(url.hostname)) {
    throw new Error('Choose an independent HTTPS catalogue hostname, not the existing live website.');
  }
  return url.origin;
}
export function validateSnapshot(data) {
  if (!data || !Array.isArray(data.products) || !data.products.length || data.products.length > 10000) {
    throw new Error('A nonempty approved public product snapshot (up to 10000 rows) is required.');
  }
  const seen = new Set();
  const products = data.products.map((p) => {
    const s = slug(p.slug);
    if (seen.has(s)) throw new Error('Duplicate product slug: ' + s);
    seen.add(s);
    if (!Object.hasOwn(GROUPS, p.audience)) throw new Error('Invalid product audience: ' + s);
    if (!Array.isArray(p.images) || !p.images.length || p.images.length > 20) throw new Error('Missing or too many images: ' + s);
    if (p.price !== undefined && (typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price < 0 || p.price > 100000000)) throw new Error('Invalid display price: ' + s);
    return { slug: s, name: requiredText(p.name, 'product name', 200), audience:p.audience, description: requiredText(p.description, 'product description', 10000), images: p.images.map(imagePath), price:p.price };
  });
  const collections = data.collections ?? [];
  if (!Array.isArray(collections) || collections.length > 1000) throw new Error('Invalid collection list');
  const collectionSlugs = new Set();
  return { products, collections: collections.map((c) => {
    const s = slug(c.slug);
    if (collectionSlugs.has(s)) throw new Error('Duplicate collection slug: ' + s);
    collectionSlugs.add(s);
    if (!Array.isArray(c.products) || !c.products.length || c.products.some((p) => !seen.has(p))) throw new Error('A collection references an unknown product: ' + s);
    return { slug:s, name:requiredText(c.name, 'collection name', 200), description:requiredText(c.description,'collection description',10000), products:[...new Set(c.products)] };
  }) };
}
const brand = 'Eifa Couture';
const brandDescription = 'Explore Eifa Couture’s handcrafted Lucknowi Chikankari collection, from elegant womenswear to menswear and accessories.';
const shorten = (d) => d.replace(/\s+/g, ' ').slice(0, 160);
function image(src, alt, options = '') {
  return '<img src="' + esc(src) + '" alt="' + esc(alt) + '" ' + options + '>';
}
function card(p) {
  return '<a class="card" href="/product/' + esc(p.slug) + '">' +
    image(p.images[0], p.name, 'class="card-img" width="600" height="800" loading="lazy" decoding="async"') +
    '<div class="name">' + esc(p.name) + '</div>' +
    (p.price === undefined ? '' : '<div class="note">' + esc(new Intl.NumberFormat('en-IN', {style:'currency',currency:'INR',maximumFractionDigits:2}).format(p.price)) + '</div>') + '</a>';
}
function groupCard(key) {
  const group = GROUPS[key];
  return '<a class="card" href="/' + key + '">' + image(group.image, group.label, 'class="card-img" width="600" height="800" loading="lazy"') +
    '<div class="name">' + group.label + '</div></a>';
}
function productGrid(items) {
  return items.length ? '<div class="product-grid">' + items.map(card).join('') + '</div>' :
    '<p class="empty">No catalogue items in this category currently.</p>';
}
function shell(origin, path, title, description, main, options = {}) {
  const canonical = origin + path;
  const metaTitle = title + ' | ' + brand;
  const share = new URL(options.image ?? '/og-image.jpg', origin).href;
  const nav = NAV.map(([label,href]) => '<li><a href="' + href + '"' + (path === href ? ' aria-current="page"' : '') + '>' + label + '</a></li>').join('');
  const structured = options.structured ?? { '@context':'https://schema.org', '@type':'WebPage',name:title,url:canonical,description };
  return '<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(metaTitle) + '</title><meta name="description" content="' + esc(shorten(description)) + '">' +
    '<meta name="robots" content="' + (options.noindex ? 'noindex, nofollow' : 'index, follow') + '">' +
    '<link rel="canonical" href="' + esc(canonical) + '"><link rel="stylesheet" href="/catalogue.css"><link rel="icon" href="/favicon.ico">' +
    '<meta property="og:type" content="website"><meta property="og:site_name" content="Eifa Couture"><meta property="og:locale" content="en_IN"><meta property="og:title" content="' + esc(metaTitle) +
    '"><meta property="og:description" content="' + esc(shorten(description)) + '"><meta property="og:url" content="' + esc(canonical) + '"><meta property="og:image" content="' + esc(share) +
    '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + esc(metaTitle) + '"><meta name="twitter:description" content="' + esc(shorten(description)) +
    '"><meta name="twitter:image" content="' + esc(share) + '"><script type="application/ld+json">' + json(structured) + '</script></head>' +
    '<body><a class="skip" href="#content">Skip to content</a><header><nav class="wrap" aria-label="Main navigation"><a class="logo" href="/" aria-label="Eifa Couture home">' +
    image('/images/eifa-logo-header.png','Eifa Couture','width="185" height="56"') + '</a><ul>' + nav +
    '</ul></nav></header><main id="content">' + main + '</main><footer><div class="wrap"><span>Eifa Couture · Public catalogue</span><span>Catalogue viewing only</span><span><a href="/about">About</a> · <a href="/faq">FAQ</a> · <a href="/contact">Contact information</a></span></div></footer></body></html>';
}
function listing(origin, base, title, description, rows) {
  const pages = [];
  const pageCount = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  for (let page = 1; page <= pageCount; page++) {
    const path = page === 1 ? base : base + '/page/' + page;
    const prev = page > 1 ? '<a class="button" href="' + (page === 2 ? base : base + '/page/' + (page - 1)) + '">Previous</a>' : '';
    const next = page < pageCount ? '<a class="button" href="' + base + '/page/' + (page + 1) + '">Next</a>' : '';
    const body = '<section class="section wrap"><p class="eyebrow">Collection</p><h1>' + esc(title) + '</h1><p class="muted">' + esc(description) + '</p><div class="section-head"><span>' + rows.length + ' items</span></div>' +
      productGrid(rows.slice((page-1)*PER_PAGE,page*PER_PAGE)) +
      (pageCount > 1 ? '<nav class="pagination" aria-label="Catalogue pages">' + prev + '<span>Page ' + page + ' of ' + pageCount + '</span>' + next + '</nav>' : '') + '</section>';
    pages.push({ path, html:shell(origin,path,title + (page > 1 ? ' – Page ' + page : ''),description,body) });
  }
  return pages;
}
export function renderCatalogue(data, originInput) {
  const origin = validateOrigin(originInput);
  const { products, collections } = validateSnapshot(data);
  const pages = new Map();
  const add = (path, title, description, body, opts) => pages.set(path,shell(origin,path,title,description,body,opts));
  const homepage = '<section class="hero"><div class="hero-copy"><p class="eyebrow">Lucknowi Chikankari</p><h1>Elegance in every thread</h1><p>' + esc(brandDescription) + '</p><a class="button" href="/shop">Explore the catalogue</a></div>' +
    image('/images/hero/hero-1.png','Eifa Couture brand collection','class="hero-image" width="960" height="1000" fetchpriority="high"') +
    '</section><section class="section wrap"><div class="section-head"><h2>Discover our collections</h2></div><div class="audience-grid">' + Object.keys(GROUPS).map(groupCard).join('') +
    '</div></section><section class="section wrap divider"><div class="section-head"><h2>Explore the catalogue</h2><a href="/shop">View all</a></div>' + productGrid(products.slice(0,8)) +
    '</section>' + (collections.length ? '<section class="section wrap divider"><h2>Collections</h2><ul>' + collections.map(c=>'<li><a href="/collections/'+esc(c.slug)+'">'+esc(c.name)+'</a></li>').join('') + '</ul></section>' : '');
  add('/', 'Handcrafted Lucknowi Chikankari', brandDescription, homepage, { structured:{'@context':'https://schema.org','@type':'WebSite',name:brand,url:origin,description:brandDescription} });
  for (const page of listing(origin,'/shop','The catalogue',brandDescription,products)) pages.set(page.path,page.html);
  for (const [key, group] of Object.entries(GROUPS)) {
    for (const page of listing(origin,'/'+key,group.label+' collection','Explore the '+group.label.toLowerCase()+' catalogue from Eifa Couture.',products.filter(p=>p.audience===key))) pages.set(page.path,page.html);
  }
  const bySlug = new Map(products.map(p=>[p.slug,p]));
  for (const c of collections) {
    const path = '/collections/'+c.slug;
    const description = c.description;
    add(path,c.name,description,'<section class="section wrap"><p class="eyebrow">Collection</p><h1>'+esc(c.name)+'</h1><p class="paragraph text-content">'+esc(description)+'</p>'+productGrid(c.products.map(p=>bySlug.get(p)))+'</section>');
  }
  for (const p of products) {
    const path = '/product/'+p.slug;
    const body = '<section class="wrap section"><div class="breadcrumb"><a href="/shop">Catalogue</a> / <a href="/'+p.audience+'">'+GROUPS[p.audience].label+'</a></div><div class="product-detail"><div class="gallery">'+
      p.images.map((src,i)=>image(src,p.name+' – view '+(i+1),'width="900" height="1125" '+(i? 'loading="lazy"':'fetchpriority="high"'))).join('')+
      '</div><div><p class="eyebrow">'+GROUPS[p.audience].label+'</p><h1>'+esc(p.name)+'</h1>'+
      (p.price===undefined?'':'<p class="price">'+esc(new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2}).format(p.price))+'</p>')+
      '<p class="text-content">'+esc(p.description)+'</p><p class="muted">Product information only.</p><a class="button" href="/'+p.audience+'">Browse collection</a></div></div></section>';
    add(path,p.name,p.description,body,{image:p.images[0],structured:{'@context':'https://schema.org','@type':'Product',name:p.name,description:p.description,image:p.images.map(src=>new URL(src,origin).href),url:origin+path,brand:{'@type':'Brand',name:brand}}});
  }
  add('/about','About Eifa Couture',brandDescription,'<section class="section wrap"><h1>About Eifa Couture</h1><div class="product-detail"><div><p>'+esc(brandDescription)+'</p><p>Inspired by the craft traditions of Lucknow, Uttar Pradesh.</p></div>'+image('/images/about/heritage.png','Chikankari craftsmanship','class="card-img" width="800" height="1000" loading="lazy"')+'</div></section>');
  add('/contact','Contact information','Public brand information for Eifa Couture, Lucknow.','<section class="section wrap"><h1>Contact information</h1><p>Eifa Couture — Lucknow, Uttar Pradesh, India.</p><p>This catalogue does not collect personal data or accept submissions.</p></section>');
  add('/faq','Catalogue FAQ','Information about viewing the Eifa Couture catalogue.','<section class="section wrap"><h1>Catalogue FAQ</h1><div class="paragraph"><h2>What is this catalogue?</h2><p>It displays approved public product descriptions and photographs.</p><h2>Can I place an order here?</h2><p>No. This standalone catalogue is for viewing only.</p></div></section>');
  const notFound = shell(origin,'/404','Page not found','This catalogue page does not exist.','<section class="section wrap"><h1>Page not found</h1><p>The catalogue page you requested is not available.</p><a class="button" href="/shop">Browse the catalogue</a></section>',{noindex:true});
  const sitemap = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
    [...pages.keys()].map(path=>'<url><loc>'+esc(origin+path)+'</loc></url>').join('')+'</urlset>';
  const robots = 'User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nDisallow: /checkout\nSitemap: '+origin+'/sitemap.xml\n';
  return {origin, pages, notFound, sitemap, robots, products, collections};
}

async function checkBundledImages(site) {
  for (const p of site.products) for (const image of p.images) {
    if (image.startsWith('/')) {
      const path = resolve(PUBLIC, '.'+image);
      if (!relative(PUBLIC,path).startsWith('images/') || !(await stat(path)).isFile()) throw new Error('No bundled image at '+image);
    }
  }
}
async function cli() {
  const args = process.argv.slice(2);
  const option = (name)=>{const i=args.indexOf(name); return i>=0?args[i+1]:undefined;};
  const input = option('--data');
  const origin = option('--origin');
  if (!input || !origin) throw new Error('Usage: node catalogue/build.mjs --data PUBLIC_CATALOGUE_JSON --origin INDEPENDENT_HTTPS_ORIGIN');
  const site=renderCatalogue(JSON.parse(await readFile(resolve(input),'utf8')),origin);
  await checkBundledImages(site);
  await rm(GENERATED,{recursive:true,force:true});
  const out=resolve(GENERATED,'public');
  await mkdir(out,{recursive:true});
  const write = async (path,content)=>{const f=resolve(out,path); await mkdir(dirname(f),{recursive:true}); await writeFile(f,content,'utf8');};
  // The bundle contains static public brand assets and catalogue content only.
  const localImages = new Set([
    '/images/eifa-logo-header.png', '/images/hero/hero-1.png', '/images/about/heritage.png',
    ...Object.values(GROUPS).map(group => group.image),
    ...site.products.flatMap(product => product.images.filter(src => src.startsWith('/'))),
  ]);
  // Copy only referenced public images; never ship unused sample products.
  for (const src of localImages) {
    const target=resolve(out,'.'+src);
    await mkdir(dirname(target),{recursive:true});
    await copyFile(resolve(PUBLIC,'.'+src),target);
  }
  for (const file of ['og-image.jpg','icon-192.png','icon-512.png','apple-touch-icon.png']) await copyFile(resolve(PUBLIC,file),resolve(out,file));
  await copyFile(resolve(ROOT,'src/app/favicon.ico'),resolve(out,'favicon.ico'));
  await mkdir(resolve(out,'fonts'),{recursive:true});
  await copyFile(resolve(ROOT,'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),resolve(out,'fonts/inter.woff2'));
  await copyFile(resolve(ROOT,'node_modules/@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2'),resolve(out,'fonts/playfair.woff2'));
  await copyFile(resolve(ROOT,'catalogue/style.css'),resolve(out,'catalogue.css'));
  for (const [path,html] of site.pages) await write(path==='/'?'index.html':path.slice(1)+'/index.html',html);
  await write('404.html',site.notFound);
  await write('robots.txt',site.robots);
  await write('sitemap.xml',site.sitemap);
  await writeFile(resolve(GENERATED,'site-config.mjs'),'// Generated; do not commit.\nexport const catalogueOrigin = '+JSON.stringify(site.origin)+';\n');
  console.log('Catalogue built: '+site.pages.size+' public pages, '+site.products.length+' products, '+site.collections.length+' collections.');
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  cli().catch(err=>{console.error(err.message);process.exitCode=1;});
}
