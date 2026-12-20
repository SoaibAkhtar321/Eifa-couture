'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { publicProductIds, toPublicProductMedia, type PublicProductMediaMap, type PublicProductRow } from '@/lib/order-product-media';

const EMPTY: PublicProductMediaMap = {};

/** Look up public product metadata separately from the already-authorized item snapshots.
 * Archived/deleted products are excluded even for privileged signed-in users.
 */
export function useOrderProductMedia(ids: readonly (string | null | undefined)[]): PublicProductMediaMap {
  const key = publicProductIds(ids).join(',');
  const [loaded, setLoaded] = useState<{ key: string; media: PublicProductMediaMap }>({ key: '', media: EMPTY });

  useEffect(() => {
    if (!key) return;
    let current = true;
    const load = async () => {
      const media: Record<string, ReturnType<typeof toPublicProductMedia>> = {};
      try {
        const client = createClient();
        const productIds = key.split(',');
        for (let offset = 0; offset < productIds.length && current; offset += 100) {
          const { data, error } = await client.from('products')
            .select('id, slug, product_images ( url, is_primary, sort_order, variant_id )')
            .in('id', productIds.slice(offset, offset + 100))
            .eq('is_active', true)
            .is('deleted_at', null);
          if (!error) {
            for (const row of (data ?? []) as unknown as PublicProductRow[]) {
              media[row.id] = toPublicProductMedia(row);
            }
          }
        }
      } catch {
        // Tracking still renders from the order snapshot if catalogue data is unavailable.
      }
      if (current) setLoaded({ key, media });
    };
    void load();
    return () => { current = false; };
  }, [key]);

  return loaded.key === key ? loaded.media : EMPTY;
}
