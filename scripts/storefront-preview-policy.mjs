const PUBLIC_PATHS = new Set([
  '/', '/shop', '/women', '/men', '/accessories', '/about', '/contact',
  '/size-guide', '/faq', '/privacy-policy', '/shipping-policy',
  '/refund-policy', '/terms', '/search', '/wishlist', '/login',
  '/register', '/forgot-password', '/reset-password', '/robots.txt',
  '/sitemap.xml', '/llms.txt', '/favicon.ico', '/icon.png', '/apple-icon.png',
  '/og-image.jpg', '/manifest.webmanifest', '/apple-touch-icon.png',
  '/icon-192.png', '/icon-512.png',
]);

function allowedPath(pathname) {
  return PUBLIC_PATHS.has(pathname) ||
    /^\/(?:product|collections)\/[^/]+(?:\/opengraph-image(?:[-.][^/]+)?)?$/.test(pathname) ||
    /^\/(?:women|men|accessories|shop)\/opengraph-image(?:[-.][^/]+)?$/.test(pathname) ||
    /^\/(?:_next\/static|_next\/image|images|fonts)(?:\/|$)/.test(pathname);
}

export function isPreviewRequest(request) {
  const url = new URL(request.url);
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    ['GET', 'HEAD'].includes(request.method) &&
    allowedPath(url.pathname);
}
