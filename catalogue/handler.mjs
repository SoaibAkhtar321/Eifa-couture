const SECURITY = {
  'content-security-policy': "default-src 'none'; img-src 'self' https:; font-src 'self'; style-src 'self'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'x-frame-options': 'DENY',
};

const LIST = /^(?:\/(?:shop|women|men|accessories)(?:\/page\/[1-9]\d{0,3})?|\/(?:about|contact|faq))$/;
const DETAIL = /^\/(?:product|collections)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ASSET = /^\/(?:images|fonts)\/[a-zA-Z0-9_./-]+\.(?:png|jpg|jpeg|webp|avif|svg|woff2)$/;
const EXACT_ASSETS = new Set(['/catalogue.css', '/robots.txt', '/sitemap.xml', '/og-image.jpg', '/favicon.ico', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png']);

function securedResponse(response, options = {}) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY)) headers.set(name, value);
  headers.delete('set-cookie');
  const status = options.status ?? response.status;
  if (options.local || status >= 400) {
    headers.set('x-robots-tag', 'noindex, nofollow');
    headers.set('cache-control', 'no-store');
  } else {
    headers.set('cache-control', options.asset ? 'public, max-age=86400' : 'public, max-age=300');
  }
  return new Response(options.head ? null : response.body, { status, headers });
}

export function createCatalogueWorker(canonicalOrigin) {
  const origin = new URL(canonicalOrigin).origin;
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      const head = request.method === 'HEAD';

      if (!local && url.origin !== origin) {
        return securedResponse(new Response('Unconfigured catalogue hostname', { status: 421 }), { head });
      }
      if (!['GET', 'HEAD'].includes(request.method)) {
        return securedResponse(new Response('Method not allowed', {
          status: 405, headers: { Allow: 'GET, HEAD' },
        }), { local });
      }

      async function getAsset(path) {
        // The only backend is the read-only, local static asset binding.
        // Never use an origin URL supplied by a visitor.
        return env.ASSETS.fetch(new Request(new URL(path, url.origin), { method: head ? 'HEAD' : 'GET' }));
      }
      async function notFound() {
        const page = await getAsset('/404.html');
        if (!page.ok) return securedResponse(new Response('Page not found', { status: 404 }), { local, head });
        return securedResponse(page, { status: 404, local, head });
      }
      if (url.pathname.includes('%') || url.pathname.includes('//')) return notFound();
      const stripped = url.pathname !== '/' ? url.pathname.replace(/\/+$/, '') : '/';
      const isPage = stripped === '/' || LIST.test(stripped) || DETAIL.test(stripped);
      const isAsset = EXACT_ASSETS.has(stripped) || ASSET.test(stripped);
      if (!isPage && !isAsset) return notFound();

      if (isPage && url.pathname !== stripped) {
        const location = new URL(stripped, local ? url.origin : origin);
        return securedResponse(new Response(null, { status: 308, headers: { Location: location.href } }), { local, head });
      }
      const path = isPage ? (stripped === '/' ? '/index.html' : stripped + '/index.html') : stripped;
      const res = await getAsset(path);
      if (!res.ok) return notFound();
      return securedResponse(res, { local, head, asset: isAsset });
    },
  };
}
