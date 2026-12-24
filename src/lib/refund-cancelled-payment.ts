/* ============================================
   EIFA COUTURE — Auto-refund for payments on cancelled orders
   ============================================
   Server-only. When mark_order_paid() reports `cancelled_order_paid`
   (money arrived for an order the customer/admin had already
   cancelled), the order stays cancelled and this refunds the full
   amount. Uses initiate_refund -> Razorpay (X-Refund-Idempotency) ->
   recordRefundResult / flag_refund_reconciliation.
   Never throws.
   ============================================ */

import { randomUUID } from 'crypto';

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { createRazorpayRefund, RazorpayRefundError } from '@/lib/razorpay';
import { recordRefundResult } from '@/lib/refund-result';
import { createServiceClient } from '@/lib/supabase/service';

export type CancelledOrderRefundOutcome = 'initiated' | 'processing' | 'pending_manual';

export async function refundPaymentOnCancelledOrder(params: {
  orderId: string;
  orderNumber: string;
}): Promise<CancelledOrderRefundOutcome> {
  const service = createServiceClient();
  const idempotencyKey = randomUUID();

  const note = (notes: string) =>
    service.from('order_status_history').insert({
      order_id: params.orderId,
      event_type: 'payment_refunded',
      previous_status: null,
      new_status: null,
      actor_type: 'system',
      notes,
    });

  let refundId: string | null = null;

  try {
    const { data: order } = await service
      .from('orders')
      .select('total')
      .eq('id', params.orderId)
      .single<{ total: number }>();
    if (!order) throw new Error('Order not found.');

    const existing = await service
      .from('refunds')
      .select('id, status')
      .eq('order_id', params.orderId)
      .in('status', ['processing', 'processed'])
      .limit(1);

    if (existing.error) throw new Error('Refund state unavailable.');
    if (existing.data?.length) {
      return existing.data[0].status === 'processed' ? 'initiated' : 'processing';
    }

    const amount = Number(order.total);
    const amountInPaise = Math.round(amount * 100);

    const { data: initiated, error: initiateError } = await service.rpc('initiate_refund', {
      p_order_id: params.orderId,
      p_amount: amount,
      p_reason: 'Payment received after order was cancelled',
      p_idempotency_key: idempotencyKey,
      p_initiated_by: null,
    });
    if (initiateError || !initiated) {
      throw new Error('initiate_refund_failed');
    }

    const initiatedRow = initiated as { refund_id: string; razorpay_payment_id: string };
    refundId = initiatedRow.refund_id;

    try {
      const result = await createRazorpayRefund({
        razorpayPaymentId: initiatedRow.razorpay_payment_id,
        amountInPaise,
        idempotencyKey,
        notes: {
          internal_order_id: params.orderId,
          order_number: params.orderNumber,
          refund_id: refundId,
          source: 'payment_after_cancel',
        },
      });

      const recorded = await recordRefundResult(service, refundId, amountInPaise, result);
      if (recorded.status === 'failed') {
        await note(
          'Automatic refund was declined for a payment received after cancellation — manual refund required.'
        );
        return 'pending_manual';
      }

      if (recorded.status === 'processing') {
        await note(
          `Refund of ₹${amount.toFixed(2)} is processing for a payment received after cancellation.`
        );
        return 'processing';
      }
    } catch (err) {
      if (err instanceof RazorpayRefundError && err.kind === 'definite_failure') {
        await service.rpc('finalize_refund', {
          p_refund_id: refundId,
          p_status: 'failed',
          p_razorpay_refund_id: null,
          p_error_message: err.message.slice(0, 240),
        });
        logPaymentEvent('error', 'cancelled_order_refund_declined', {
          orderId: params.orderId,
          refundId: shortRef(refundId),
          httpStatus: err.httpStatus,
          providerCode: err.providerCode,
        });
        await note(
          'Automatic refund failed for a payment received after cancellation — needs manual refund from the Refund panel.'
        );
        return 'pending_manual';
      }

      // Ambiguous timeout / 5xx / 409 conflict: leave row 'processing' and flag reconciliation.
      await service.rpc('flag_refund_reconciliation', {
        p_refund_id: refundId,
        p_reconciliation_status: 'needs_reconciliation',
        p_reason: 'Outcome uncertain during automatic refund after cancellation.',
      });
      logPaymentEvent('warn', 'cancelled_order_refund_ambiguous', {
        orderId: params.orderId,
        refundId: shortRef(refundId),
        errorKind: err instanceof RazorpayRefundError ? err.kind : 'unknown',
      });
      await note(
        'Automatic refund for a payment received after cancellation is awaiting confirmation. Do not issue a duplicate refund before checking the Refunds panel.'
      );
      return 'processing';
    }

    await note(
      `Refund of ₹${amount.toFixed(2)} initiated for a payment received after cancellation.`
    );
    return 'initiated';
  } catch {
    logPaymentEvent('error', 'cancelled_order_refund_error', {
      orderId: params.orderId,
      refundId: shortRef(refundId),
    });
    await note(
      'Automatic refund failed for a payment received after cancellation — needs manual refund from the Refund panel.'
    );
    return 'pending_manual';
  }
}
