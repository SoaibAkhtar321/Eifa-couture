import { readBoundedJson } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Razorpay Verify Route
   ============================================
   Fast path to confirming payment after Checkout.js returns. The
   webhook handler (/api/webhooks/razorpay) is the authoritative path.
   Always verifies: ownership -> order reference -> HMAC hex signature
   -> live Razorpay capture status/amount/currency -> idempotent
   mark_order_paid RPC.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { getClientIp, rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import {
  getRazorpayInstance,
  normalizeRazorpayMethod,
  verifyCheckoutSignature,
} from '@/lib/razorpay';
import { refundPaymentOnCancelledOrder } from '@/lib/refund-cancelled-payment';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import type { DbOrder } from '@/types/database';

const bodySchema = z.object({
  orderId: z.string().uuid(),
  razorpay_order_id: z.string().min(1).max(128),
  razorpay_payment_id: z.string().min(1).max(128),
  razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/i, 'Invalid signature format.'),
});

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const limit = await rateLimit(`razorpay-verify:${ip}`, RATE_LIMITS.razorpayVerify);

  if (!limit.success) {
    return NextResponse.json(
      { error: { message: 'Too many requests. Please try again shortly.' } },
      { status: 429, headers: rateLimitResponseHeaders(limit.retryAfterSeconds!) }
    );
  }

  const json = await readBoundedJson(request);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: { message: 'Invalid request body.' } }, { status: 400 });
  }

  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: { message: 'Not authenticated.' } }, { status: 401 });
  }

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, order_number, payment_provider_ref, payment_status, total, payment_provider')
    .eq('id', orderId)
    .eq('user_id', user.id)
    .maybeSingle<
      Pick<
        DbOrder,
        'id' | 'order_number' | 'payment_provider_ref' | 'payment_status' | 'total' | 'payment_provider'
      >
    >();

  if (fetchError || !order) {
    return NextResponse.json({ error: { message: 'Order not found.' } }, { status: 404 });
  }

  if (order.payment_provider_ref !== razorpay_order_id) {
    logPaymentEvent('warn', 'verify_order_ref_mismatch', {
      orderId,
      providerOrderRef: shortRef(razorpay_order_id),
    });
    return NextResponse.json(
      { error: { message: 'Payment does not match this order.' } },
      { status: 400 }
    );
  }

  let signatureValid = false;
  try {
    signatureValid = verifyCheckoutSignature({
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
    });
  } catch {
    logPaymentEvent('error', 'verify_missing_credentials', { orderId });
    return NextResponse.json(
      { error: { message: 'Payment verification is temporarily unavailable.' } },
      { status: 500 }
    );
  }

  if (!signatureValid) {
    logPaymentEvent('warn', 'verify_signature_invalid', {
      orderId,
      providerOrderRef: shortRef(razorpay_order_id),
    });
    return NextResponse.json(
      { error: { message: 'Payment signature verification failed.' } },
      { status: 400 }
    );
  }

  const expectedPaise = Math.round(Number(order.total) * 100);
  let paymentMethod: string | null = null;
  const serviceClient = createServiceClient();

  // A valid callback signature proves association, not capture.
  try {
    const payment = await getRazorpayInstance().payments.fetch(razorpay_payment_id);
    if (
      order.payment_provider !== 'razorpay' ||
      payment.id !== razorpay_payment_id ||
      payment.order_id !== razorpay_order_id ||
      payment.status !== 'captured' ||
      payment.currency !== 'INR' ||
      Number(payment.amount) !== expectedPaise
    ) {
      // Best-effort attempt recording so authorized/failed attempts remain visible.
      if (payment.id === razorpay_payment_id && payment.order_id === razorpay_order_id) {
        const mappedAttemptStatus =
          payment.status === 'authorized' || payment.status === 'failed' || payment.status === 'created'
            ? payment.status
            : 'created';
        await serviceClient.rpc('record_payment_attempt', {
          p_order_id: orderId,
          p_razorpay_order_id: razorpay_order_id,
          p_razorpay_payment_id: razorpay_payment_id,
          p_status: mappedAttemptStatus,
          p_amount_paise: Number.isFinite(Number(payment.amount)) ? Number(payment.amount) : 0,
          p_currency: String(payment.currency ?? 'INR'),
          p_payment_method: normalizeRazorpayMethod(payment as { method?: string; card?: { type?: string } | null }),
          p_source: 'verify',
        });
      }

      logPaymentEvent('warn', 'verify_payment_not_captured', {
        orderId,
        paymentRef: shortRef(razorpay_payment_id),
        providerStatus: payment.status,
      });
      return NextResponse.json(
        { error: { message: 'Payment has not been confirmed yet. Please refresh your order status shortly.' } },
        { status: 409 }
      );
    }

    paymentMethod = normalizeRazorpayMethod(
      payment as { method?: string; card?: { type?: string } | null }
    );
  } catch {
    logPaymentEvent('error', 'verify_provider_fetch_failed', {
      orderId,
      paymentRef: shortRef(razorpay_payment_id),
    });
    return NextResponse.json(
      { error: { message: 'Payment verification is temporarily unavailable.' } },
      { status: 503 }
    );
  }

  await serviceClient.rpc('record_payment_attempt', {
    p_order_id: orderId,
    p_razorpay_order_id: razorpay_order_id,
    p_razorpay_payment_id: razorpay_payment_id,
    p_status: 'captured',
    p_amount_paise: expectedPaise,
    p_currency: 'INR',
    p_payment_method: paymentMethod,
    p_source: 'verify',
  });

  const { data: result, error: rpcError } = await serviceClient.rpc('mark_order_paid', {
    p_order_id: orderId,
    p_razorpay_payment_id: razorpay_payment_id,
    p_razorpay_signature: razorpay_signature,
    p_payment_method: paymentMethod,
    p_actor_type: 'customer',
  });

  if (rpcError) {
    const isConflict = rpcError.message?.includes('payment_id_conflict');
    logPaymentEvent(isConflict ? 'warn' : 'error', 'verify_mark_order_paid_failed', {
      orderId,
      paymentRef: shortRef(razorpay_payment_id),
      conflict: isConflict,
      code: rpcError.code ?? null,
    });
    if (isConflict) {
      await serviceClient.rpc('record_duplicate_capture', {
        p_order_id: orderId,
        p_razorpay_payment_id: razorpay_payment_id,
      });
      return NextResponse.json(
        { error: { message: 'This order is already linked to a different confirmed payment. Please contact support.' } },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: { message: 'Could not confirm payment. Please contact support.' } },
      { status: 500 }
    );
  }

  let refundStatus: 'initiated' | 'processing' | 'pending_manual' | null = null;
  if (result?.cancelled_order_paid) {
    refundStatus = await refundPaymentOnCancelledOrder({
      orderId,
      orderNumber: result.order_number,
    });
  }

  if (result?.needs_stock_review) {
    logPaymentEvent('warn', 'verify_needs_stock_review', {
      orderId,
      orderNumber: result.order_number,
    });
  }

  return NextResponse.json({
    id: result.id,
    orderNumber: result.order_number,
    status: result.status,
    paymentStatus: result.payment_status,
    cancelledOrderPaid: Boolean(result.cancelled_order_paid),
    refundStatus,
  });
}