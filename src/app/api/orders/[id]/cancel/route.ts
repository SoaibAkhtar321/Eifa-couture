import { readBoundedJson } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Customer Order Cancel Route
   ============================================
   POST /api/orders/[id]/cancel   body: { reason?: string }
   Distinguishes refund outcomes accurately so the UI never claims a
   refund succeeded when it is still processing or requires review.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';
import { randomUUID } from 'crypto';
import { z } from 'zod';

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import { createRazorpayRefund, RazorpayRefundError } from '@/lib/razorpay';
import { recordRefundResult } from '@/lib/refund-result';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';

const bodySchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

const ERROR_RESPONSES: Record<string, { status: number; message: string }> = {
  order_not_found: { status: 404, message: 'Order not found.' },
  order_already_closed: { status: 409, message: 'This order is already closed.' },
  order_not_cancellable: {
    status: 409,
    message: 'This order has already shipped, so it can no longer be cancelled. You can request a return after delivery.',
  },
  refund_in_progress: { status: 409, message: 'A refund has already been started on this order.' },
};

function mapRpcError(message: string): { status: number; message: string } {
  for (const [code, mapped] of Object.entries(ERROR_RESPONSES)) {
    if (message.includes(code)) return mapped;
  }
  return { status: 500, message: 'Could not cancel the order. Please try again.' };
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await context.params;

  if (!z.string().uuid().safeParse(orderId).success) {
    return NextResponse.json({ error: { message: 'Invalid order id.' } }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: { message: 'Please sign in to cancel an order.' } }, { status: 401 });
  }

  const limit = await rateLimit(`order-cancel:${user.id}`, RATE_LIMITS.orderCancel);
  if (!limit.success) {
    return NextResponse.json(
      { error: { message: 'Too many attempts. Please wait a moment and try again.' } },
      { status: 429, headers: rateLimitResponseHeaders(limit.retryAfterSeconds!) }
    );
  }

  const json = await readBoundedJson(request);
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: { message: 'Invalid request.' } }, { status: 400 });
  }

  const service = createServiceClient();

  const { data: cancelled, error: cancelError } = await service.rpc('cancel_order_by_customer', {
    p_order_id: orderId,
    p_user_id: user.id,
    p_reason: parsed.data.reason ?? null,
  });

  if (cancelError || !cancelled) {
    const mapped = mapRpcError(cancelError?.message ?? '');
    return NextResponse.json({ error: { message: mapped.message } }, { status: mapped.status });
  }

  const result = cancelled as {
    id: string;
    order_number: string;
    total: number;
    needs_refund: boolean;
    payment_provider: string;
  };

  if (!result.needs_refund) {
    return NextResponse.json({
      orderId: result.id,
      orderNumber: result.order_number,
      cancelled: true,
      refund: 'not_required',
    });
  }

  const amount = Number(result.total);
  const amountInPaise = Math.round(amount * 100);
  const idempotencyKey = randomUUID();

  type RefundOutcome = 'initiated' | 'processing' | 'pending_manual';
  let refund: RefundOutcome = 'pending_manual';
  let refundId: string | null = null;

  try {
    if (result.payment_provider !== 'razorpay') {
      throw new Error('non_razorpay_order');
    }

    const { data: initiated, error: initiateError } = await service.rpc('initiate_refund', {
      p_order_id: orderId,
      p_amount: amount,
      p_reason: 'Order cancelled by customer',
      p_idempotency_key: idempotencyKey,
      p_initiated_by: user.id,
    });

    if (initiateError || !initiated) {
      throw new Error('initiate_refund_failed');
    }

    const initiatedRow = initiated as { refund_id: string; razorpay_payment_id: string };
    refundId = initiatedRow.refund_id;

    try {
      const razorpayResult = await createRazorpayRefund({
        razorpayPaymentId: initiatedRow.razorpay_payment_id,
        amountInPaise,
        idempotencyKey,
        notes: {
          internal_order_id: result.id,
          order_number: result.order_number,
          refund_id: refundId,
          source: 'customer_cancel',
        },
      });

      const recorded = await recordRefundResult(service, refundId, amountInPaise, razorpayResult);
      if (recorded.status === 'failed') {
        refund = 'pending_manual';
      } else if (recorded.status === 'processing') {
        refund = 'processing';
      } else {
        refund = 'initiated';
      }
    } catch (err) {
      if (err instanceof RazorpayRefundError && err.kind === 'definite_failure') {
        await service.rpc('finalize_refund', {
          p_refund_id: refundId,
          p_status: 'failed',
          p_razorpay_refund_id: null,
          p_error_message: err.message.slice(0, 240),
        });
        refund = 'pending_manual';
      } else {
        await service.rpc('flag_refund_reconciliation', {
          p_refund_id: refundId,
          p_reconciliation_status: 'needs_reconciliation',
          p_reason: 'Customer cancel refund outcome uncertain after provider error or timeout.',
        });
        refund = 'processing';
      }

      logPaymentEvent('warn', 'order_cancel_refund_issue', {
        orderId: result.id,
        refundId: shortRef(refundId),
        outcome: refund,
        errorKind: err instanceof RazorpayRefundError ? err.kind : 'unknown',
      });
    }

    const historyNote =
      refund === 'initiated'
        ? `Refund of ₹${amount.toFixed(2)} processed for cancelled order.`
        : refund === 'processing'
          ? `Refund of ₹${amount.toFixed(2)} is awaiting confirmation from the payment provider.`
          : 'Automatic refund could not be completed after customer cancel — manual review required.';

    await service.from('order_status_history').insert({
      order_id: result.id,
      event_type: 'payment_refunded',
      previous_status: null,
      new_status: null,
      actor_type: 'system',
      notes: historyNote,
    });
  } catch {
    logPaymentEvent('error', 'order_cancel_refund_error', {
      orderId: result.id,
      refundId: shortRef(refundId),
    });

    await service.from('order_status_history').insert({
      order_id: result.id,
      event_type: 'payment_refunded',
      previous_status: null,
      new_status: null,
      actor_type: 'system',
      notes: 'Automatic refund failed after customer cancel — needs manual refund from the Refund panel.',
    });
  }

  return NextResponse.json({
    orderId: result.id,
    orderNumber: result.order_number,
    cancelled: true,
    refund,
  });
}
