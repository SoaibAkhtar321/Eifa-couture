'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { resolveOrderItemMedia, safeOrderImageUrl, type PublicProductMedia } from '@/lib/order-product-media';

export function OrderItemPhoto({ imageUrl, compact = false }: { imageUrl: string | null | undefined; compact?: boolean }) {
  const src = safeOrderImageUrl(imageUrl);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-beige bg-cream text-center text-[10px] leading-tight text-ink-muted ${compact ? 'h-14 w-12' : 'h-24 w-[76px] sm:h-28 sm:w-[88px]'}`}>
      {src && src !== failed ? (
        <Image src={src} alt="" fill unoptimized sizes={compact ? '48px' : '88px'} loading="lazy"
          className="object-cover object-center" onError={() => setFailed(src)} />
      ) : (
        <span className="px-1">No photo</span>
      )}
    </span>
  );
}

interface OrderProductSummaryProps {
  name: string;
  size?: string | null;
  colorName?: string | null;
  quantity: number;
  imageUrl?: string | null;
  product?: PublicProductMedia;
}

/** Same compact, read-only card for signed-in and verified guest tracking. */
export default function OrderProductSummary({ name, size, colorName, quantity, imageUrl, product }: OrderProductSummaryProps) {
  const media = resolveOrderItemMedia(imageUrl, product);
  const details = [size, colorName].filter(Boolean).join(' · ');
  const body = (
    <>
      <OrderItemPhoto imageUrl={media.imageUrl} />
      <span className="min-w-0 space-y-1">
        <span className="block break-words text-sm font-medium leading-snug text-charcoal">{name}</span>
        {details && <span className="block break-words text-xs text-ink-soft">{details}</span>}
        <span className="block text-xs text-ink-muted">Qty: {quantity}</span>
        {media.isCurrentPhoto && <span className="block text-[10px] text-ink-muted">Current catalogue photo</span>}
        {media.href && <span className="block pt-1 text-xs font-medium text-maroon underline-offset-4 group-hover:underline">View product <span aria-hidden="true">→</span></span>}
      </span>
    </>
  );
  const classes = 'flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left sm:gap-4';
  return media.href ? (
    <Link href={media.href} prefetch={false} className={`group ${classes} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-maroon`}>
      {body}
    </Link>
  ) : (
    <div className={classes}>{body}</div>
  );
}
