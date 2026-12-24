import 'server-only';
import type { RazorpayRefundResult } from '@/lib/razorpay';
import type { createServiceClient } from '@/lib/supabase/service';

export async function recordRefundResult(
  service: ReturnType<typeof createServiceClient>, refundId: string,
  expectedPaise: number, result: RazorpayRefundResult
) {
  if (result.amount !== expectedPaise || !result.razorpayRefundId) throw new Error('Refund requires reconciliation.');
  if (result.status !== 'processed' && result.status !== 'failed') {
    const { error } = await service.from('refunds')
      .update({ razorpay_refund_id: result.razorpayRefundId })
      .eq('id', refundId).eq('status', 'processing');
    if (error) throw new Error('Refund requires reconciliation.');
    return { status: 'processing' as const, data: null };
  }
  const { data, error } = await service.rpc('finalize_refund', {
    p_refund_id: refundId,
    p_status: result.status,
    p_razorpay_refund_id: result.razorpayRefundId,
    p_error_message: result.status === 'failed' ? 'Provider reported refund failed.' : null,
  });
  if (error || !data) throw new Error('Refund requires reconciliation.');
  return { status: data.status as 'processed' | 'failed', data };
}
