import { readBoundedJson } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Razorpay Create-Order Route
   ============================================
   Called by the client right after our own `create_order` RPC
   returns (see lib/orders.ts). Takes our internal order id, creates a
   matching Razorpay Order for that amount, and stamps
   `payment_provider_ref` on our order row so the two are linked.

   Auth model: session-scoped client (RLS-bound) verifies ownership.
   Service-role client is only used for the claim/link update on
   `payment_creation_claimed_at` / `payment_provider_ref`.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { createRazorpayOrder, getRazorpayInstance } from '@/lib/razorpay';
import { getClientIp, rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import type { DbOrder } from '@/types/database';

const STUCK_CLAIM_MS = 2 * 60 * 1000;

const bodySchema = z.object({
  orderId: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const limit = await rateLimit(`razorpay-create-order:${ip}`, RATE_LIMITS.razorpayCreateOrder);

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

  const { orderId } = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: { message: 'Not authenticated.' } }, { status: 401 });
  }

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select(
      'id, order_number, total, status, cancelled_by, payment_status, payment_provider, payment_provider_ref, stock_settled_at, payment_creation_claimed_at'
    )
    .eq('id', orderId)
    .eq('user_id', user.id)
    .maybeSingle<
      Pick<
        DbOrder,
        | 'id'
        | 'order_number'
        | 'total'
        | 'status'
        | 'cancelled_by'
        | 'payment_status'
        | 'payment_provider'
        | 'payment_provider_ref'
        | 'stock_settled_at'
      > & { payment_creation_claimed_at?: string | null }
    >();

  if (fetchError || !order) {
    return NextResponse.json({ error: { message: 'Order not found.' } }, { status: 404 });
  }

  if (order.payment_provider !== 'razorpay') {
    return NextResponse.json(
      { error: { message: 'This order is not set up for Razorpay payment.' } },
      { status: 400 }
    );
  }

  if (['paid', 'partially_refunded', 'refunded'].includes(order.payment_status)) {
    return NextResponse.json(
      { error: { message: 'This order has already been paid.' } },
      { status: 409 }
    );
  }

  if (order.status === 'cancelled' || order.stock_settled_at !== null) {
    return NextResponse.json(
      { error: { message: 'This order was cancelled. Please place a new order.' } },
      { status: 409 }
    );
  }

  const amountInPaise = Math.round(Number(order.total) * 100);
  if (!Number.isSafeInteger(amountInPaise) || amountInPaise <= 0) {
    return NextResponse.json({ error: { message: 'Invalid order total.' } }, { status: 400 });
  }

  const claimAgeMs = order.payment_creation_claimed_at
    ? Date.now() - new Date(order.payment_creation_claimed_at).getTime()
    : 0;
  const preparationStatus =
    !order.payment_provider_ref && claimAgeMs >= STUCK_CLAIM_MS
      ? 'needs_reconciliation'
      : 'preparing';

  const pending = (statusOverride?: 'preparing' | 'needs_reconciliation') => {
    const prepState = statusOverride ?? preparationStatus;
    return NextResponse.json(
      {
        preparationStatus: prepState,
        error: {
          message:
            prepState === 'needs_reconciliation'
              ? 'Payment preparation is taking longer than expected. Please check your order status before retrying or contact support.'
              : 'Payment preparation is pending. Refresh shortly or contact support if it persists.',
        },
      },
      { status: 503 }
    );
  };

  if (order.payment_provider_ref) {
    try {
      const existing = await getRazorpayInstance().orders.fetch(order.payment_provider_ref);
      if (
        existing.id !== order.payment_provider_ref ||
        Number(existing.amount) !== amountInPaise ||
        existing.currency !== 'INR' ||
        existing.status === 'paid'
      ) {
        logPaymentEvent('warn', 'create_order_existing_mismatch', {
          orderId: order.id,
          providerOrderRef: shortRef(order.payment_provider_ref),
          existingStatus: existing.status,
        });
        return pending('needs_reconciliation');
      }
      return NextResponse.json({
        razorpayOrderId: existing.id,
        amount: amountInPaise,
        currency: existing.currency,
        orderNumber: order.order_number,
      });
    } catch {
      logPaymentEvent('warn', 'create_order_fetch_existing_failed', {
        orderId: order.id,
        providerOrderRef: shortRef(order.payment_provider_ref),
      });
      // Never replace a payment reference after a transient gateway error.
      return pending('preparing');
    }
  }

  // Atomically claim the order before contacting the external service.
  // A claim older than STUCK_CLAIM_MS with no linked reference may be taken
  // over: an unlinked Razorpay order never reached a browser, so it is unpayable.
  const service = createServiceClient();
  const previousClaim = order.payment_creation_claimed_at;
  if (previousClaim && claimAgeMs < STUCK_CLAIM_MS) return pending();
  const claim = service
    .from('orders')
    .update({ payment_creation_claimed_at: new Date().toISOString() })
    .eq('id', order.id)
    .eq('user_id', user.id)
    .eq('status', order.status)
    .eq('payment_status', order.payment_status)
    .is('stock_settled_at', null)
    .is('payment_provider_ref', null);
  const { data: claimed, error: claimError } = await (
    previousClaim
      ? claim.eq('payment_creation_claimed_at', previousClaim)
      : claim.is('payment_creation_claimed_at', null)
  )
    .select('id')
    .maybeSingle();

  if (claimError || !claimed) return pending();

  try {
    const intent = await createRazorpayOrder({
      amountInPaise,
      internalOrderId: order.id,
      orderNumber: order.order_number,
    });

    if (intent.amount !== amountInPaise || intent.currency !== 'INR') {
      logPaymentEvent('error', 'create_order_intent_mismatch', {
        orderId: order.id,
        expectedPaise: amountInPaise,
        actualPaise: intent.amount,
        currency: intent.currency,
      });
      return pending('needs_reconciliation');
    }

    const { data: linked, error: linkError } = await service
      .from('orders')
      .update({ payment_provider_ref: intent.razorpayOrderId })
      .eq('id', order.id)
      .is('payment_provider_ref', null)
      .select('status, cancelled_by, payment_status')
      .maybeSingle();

    if (
      linkError ||
      !linked ||
      linked.status === 'cancelled' ||
      ['paid', 'partially_refunded', 'refunded'].includes(linked.payment_status)
    ) {
      logPaymentEvent('warn', 'create_order_link_conflict', {
        orderId: order.id,
        providerOrderRef: shortRef(intent.razorpayOrderId),
        linkedStatus: linked?.status ?? null,
      });
      return pending('needs_reconciliation');
    }

    await service.from('order_status_history').insert({
      order_id: order.id,
      event_type: 'razorpay_order_created',
      actor_type: 'customer',
      actor_id: user.id,
    });

    return NextResponse.json({
      razorpayOrderId: intent.razorpayOrderId,
      amount: intent.amount,
      currency: intent.currency,
      orderNumber: order.order_number,
    });
  } catch {
    logPaymentEvent('error', 'create_order_provider_failed', {
      orderId: order.id,
    });
    return pending('needs_reconciliation');
  }
}
