import type { NextConfig } from 'next';

import { getPublicSupabaseHostname } from './src/lib/supabase/public-host';

const supabaseHostname = getPublicSupabaseHostname();

// CSP intentionally lists only origins this app actually talks to
// today (Supabase + the demo image CDNs already in `images.remotePatterns`
// below). Extend this list, not `unsafe`-anything, if a new trusted
// origin is added later (e.g. a payment provider once implemented).
//
// `unsafe-eval` in `script-src` is dev-only: Next.js/React's dev-mode
// bundler (Fast Refresh/HMR) relies on `eval()`, which the production
// CSP below does not and must not allow.
const isDev = process.env.NODE_ENV !== 'production';

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  isDev ? "frame-ancestors 'self' https://*.google.com https://*.run.app" : "frame-ancestors 'self'",
  `img-src 'self' data: blob: https://images.unsplash.com https://images.pexels.com https://cdn.shopify.com https://cdn.razorpay.com https://${supabaseHostname}`,
  `media-src 'self' https://${supabaseHostname}`,
  `connect-src 'self' https://${supabaseHostname} wss://${supabaseHostname} https://api.razorpay.com https://lumberjack.razorpay.com https://challenges.cloudflare.com`,
  `script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://challenges.cloudflare.com${isDev ? " 'unsafe-eval'" : ''}`,
  // Razorpay Checkout renders inside an iframe served from api.razorpay.com.
  'frame-src https://api.razorpay.com https://checkout.razorpay.com https://challenges.cloudflare.com',
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "form-action 'self' https://api.razorpay.com",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  ...(isDev ? [] : [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }]),
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  allowedDevOrigins: ['192.168.1.36'],

  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },

  images: {
    // Local dev only: some home/ISP DNS setups (NAT64/DNS64) resolve public
    // hosts such as Supabase Storage to 64:ff9b:: addresses, which Next
    // 16's image optimizer rejects as "private ip". Production hosting
    // (Vercel) is unaffected and keeps the protection on.
    dangerouslyAllowLocalIP: isDev,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'images.pexels.com',
      },
      {
        protocol: 'https',
        hostname: 'cdn.shopify.com',
      },
      {
        // Supabase Storage — product-images bucket (see supabase/storage/STORAGE_PLAN.md)
        protocol: 'https',
        hostname: supabaseHostname,
      },
    ],
  },
};

export default nextConfig;