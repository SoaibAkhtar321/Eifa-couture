import { createClient } from '@/lib/supabase/client';
import type { OrderStatus } from '@/types/database';

export async function updateOrderStatus(
  orderId: string,
  status: OrderStatus,
  previousStatus: OrderStatus,
  notes?: string
): Promise<{ error: string | null }> {
  const { error } = await createClient().rpc('admin_transition_order', {
    p_order_id: orderId,
    p_expected_status: previousStatus,
    p_new_status: status,
    p_notes: notes?.trim() || null,
  });
  return { error: error?.message ?? null };
}
