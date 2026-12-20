import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCatalogue, validateOrigin, validateSnapshot } from './build.mjs';
import { createCatalogueWorker } from './handler.mjs';

const origin = 'https://catalogue.example.test';
const product = {slug:'test-saree',name:'Test <Saree>',audience:'women',description:'Fictitious local test description </script>',images:['/images/categories/sarees.png'],price:1200};
const fixture = {products:[product],collections:[{slug:'test-collection',name:'Test Collection',description:'Test group',products:[product.slug]}]};
const rendered = renderCatalogue(fixture,origin);
const worker = createCatalogueWorker(origin);

function mockAssets() {
  const calls = [];
  const files = new Map([
    ...[...rendered.pages].map(([path,html])=>[path==='/'?'/index.html':path+'/index.html',html]),
    ['/404.html',rendered.notFound], ['/sitemap.xml',rendered.sitemap],
    ['/robots.txt',rendered.robots], ['/catalogue.css','/* test CSS */'],
  ]);
  return {calls,env:{ASSETS:{fetch:async req=>{
    const path=new URL(req.url).pathname;
    calls.push({method:req.method,path});
    const content=files.get(path);
    return content===undefined?new Response(null,{status:404}):new Response(req.method==='HEAD'?null:content,{
      headers:{'content-type':path.endsWith('.xml')?'application/xml':path.endsWith('.txt')?'text/plain':'text/html','set-cookie':'bad=1'}
    });
  }}}};
}

test('requires a genuine independent HTTPS origin',()=>{
  for (const invalid of ['https://eifacouture.com','https://www.eifacouture.com','http://catalogue.example.test','https://catalogue.example.test/other','https://name:password@catalogue.example.test','https://localhost']) {
    assert.throws(()=>validateOrigin(invalid));
  }
  assert.equal(validateOrigin(origin+'/'),origin);
});
test('does not manufacture products or accept invalid inputs',()=>{
  assert.throws(()=>validateSnapshot({products:[]}));
  assert.throws(()=>validateSnapshot({products:[product,product]}));
  assert.throws(()=>validateSnapshot({products:[{...product,images:['javascript:alert(1)']}]}));
  assert.throws(()=>validateSnapshot({products:[{...product,images:['/images/../secret.png']}]}));
  assert.throws(()=>validateSnapshot({products:[product],collections:[{...fixture.collections[0],products:['unknown']}]}));
});
test('renders page metadata, valid escaped product JSON-LD, catalogue routes and sitemap',()=>{
  const page=rendered.pages.get('/product/test-saree');
  assert.match(page,/rel="canonical" href="https:\/\/catalogue.example.test\/product\/test-saree"/);
  assert.match(page,/"@type":"Product"/);
  assert.match(page,/Test &lt;Saree&gt;/);
  assert.doesNotMatch(page,/<script[^>]+src=/);
  assert.doesNotMatch(page,/href="\/(?:checkout|admin|account)/);
  assert.doesNotMatch(page,/"offers":/);
  assert.ok(rendered.sitemap.includes(origin+'/collections/test-collection'));
  assert.ok(rendered.sitemap.includes(origin+'/product/test-saree'));
  assert.ok(!rendered.sitemap.includes('/404'));
  assert.match(rendered.robots,/Sitemap: https:\/\/catalogue.example.test\/sitemap.xml/);
});
test('catalogue list pagination keeps all products discoverable',()=>{
  const products=Array.from({length:39},(_,i)=>({...product,slug:'test-'+i,name:'Test '+i}));
  const site=renderCatalogue({products},origin);
  assert.match(site.pages.get('/shop'),/href="\/shop\/page\/2">Next/);
  assert.match(site.pages.get('/shop/page/2'),/href="\/product\/test-38"/);
  assert.ok(site.sitemap.includes(origin+'/product/test-38'));
});
test('worker serves only read-only catalogue pages with strict security and indexable canonical host',async()=>{
  const {env}=mockAssets();
  const response=await worker.fetch(new Request(origin+'/product/test-saree'),env);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-security-policy'),/form-action 'none'/);
  assert.equal(response.headers.get('set-cookie'),null);
  assert.equal(response.headers.get('x-robots-tag'),null);
  assert.match(await response.text(),/Test &lt;Saree&gt;/);
});
test('worker refuses checkout, admin, merchant routes and unknown pages',async()=>{
  const {env,calls}=mockAssets();
  for (const path of ['/checkout','/admin','/api/payments/razorpay/create-order','/account','/login','/product/unknown','/index.html']) {
    const response=await worker.fetch(new Request(origin+path),env);
    assert.equal(response.status,404,path);
    assert.match(response.headers.get('x-robots-tag'),/noindex/);
  }
  for (const call of calls) assert.ok(call.path==='/404.html'||call.path==='/product/unknown/index.html');
  const post=await worker.fetch(new Request(origin+'/shop',{method:'POST'}),env);
  assert.equal(post.status,405);
  assert.equal(post.headers.get('allow'),'GET, HEAD');
});
test('worker blocks incorrect hosts and production duplication; local responses are not indexable',async()=>{
  const {env,calls}=mockAssets();
  const bad=await worker.fetch(new Request('https://eifacouture.com/'),env);
  assert.equal(bad.status,421);
  assert.equal(calls.length,0);
  const local=await worker.fetch(new Request('http://127.0.0.1:8788/'),env);
  assert.equal(local.status,200);
  assert.match(local.headers.get('x-robots-tag'),/noindex/);
  assert.equal(local.headers.get('cache-control'),'no-store');
});
test('worker supports HEAD, redirects trailing slash, and serves robots/sitemap',async()=>{
  const {env}=mockAssets();
  const head=await worker.fetch(new Request(origin+'/shop',{method:'HEAD'}),env);
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');
  const redirect=await worker.fetch(new Request(origin+'/shop/'),env);
  assert.equal(redirect.status,308);
  assert.equal(redirect.headers.get('location'),origin+'/shop');
  const response=await worker.fetch(new Request(origin+'/sitemap.xml'),env);
  assert.equal(response.status,200);
  assert.match(await response.text(),/urlset/);
});
