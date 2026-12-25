import 'server-only';

import type { RazorpayRefundResult } from '@/lib/razorpay';
import type { createServiceClient } from '@/lib/supabase/service';

export async function recordRefundResult(
  service: ReturnType<typeof createServiceClient>,
  refundId: string,
  expectedPaise: number,
  result: RazorpayRefundResult
) {
  if (result.amount !== expectedPaise || !result.razorpayRefundId) {
    await service.rpc('flag_refund_reconciliation', {
      p_refund_id: refundId,
      p_reconciliation_status: 'needs_reconciliation',
      p_reason: 'Provider refund response did not match requested amount or ID.',
      p_provider_status: result.status ?? null,
      p_razorpay_refund_id: result.razorpayRefundId ?? null,
    });
    throw new Error('Refund requires reconciliation.');
  }

  if (result.status !== 'processed' && result.status !== 'failed') {
    const { error } = await service
      .from('refunds')
      .update({
        razorpay_refund_id: result.razorpayRefundId,
        provider_status: result.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', refundId)
      .eq('status', 'processing');

    if (error) {
      await service.rpc('flag_refund_reconciliation', {
        p_refund_id: refundId,
        p_reconciliation_status: 'needs_reconciliation',
        p_reason: 'Could not persist provider refund reference.',
        p_provider_status: result.status,
        p_razorpay_refund_id: result.razorpayRefundId,
      });
      throw new Error('Refund requires reconciliation.');
    }

    return { status: 'processing' as const, data: null };
  }

  const { data, error } = await service.rpc('finalize_refund', {
    p_refund_id: refundId,
    p_status: result.status,
    p_razorpay_refund_id: result.razorpayRefundId,
    p_error_message: result.status === 'failed' ? 'Provider reported refund failed.' : null,
  });

  if (error || !data) {
    await service.rpc('flag_refund_reconciliation', {
      p_refund_id: refundId,
      p_reconciliation_status: 'needs_reconciliation',
      p_reason: 'Could not finalize refund status after provider response.',
      p_provider_status: result.status,
      p_razorpay_refund_id: result.razorpayRefundId,
    });
    throw new Error('Refund requires reconciliation.');
  }

  if (!data.already_processed && !data.reversed) {
    await service
      .from('refunds')
      .update({
        provider_status: result.status,
        reconciliation_status: 'resolved',
        last_reconciled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', refundId)
      .eq('reconciliation_status', 'needs_reconciliation');
  }

  return { status: data.status as 'processed' | 'failed', data };
}
