import { readBoundedJson } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Razorpay Create-Order Route
   ============================================
   Called by the client right after our own `create_order` RPC
   returns (see lib/orders.ts). Takes our internal order id, creates a
   matching Razorpay Order for that amount, and stamps
   `payment_provider_ref` on our order row so the two are linked.

   Auth model: this route uses the SESSION-scoped client (RLS-bound)
   to look up the order — a customer can only fetch their own order,
   so this route can never be used to probe/pay another user's order
   by guessing an id. The service-role client is only reached for the
   `payment_provider_ref` UPDATE, since that column has no
   authenticated-writable RLS policy (only the RPCs and this trusted
   server code may set it).

   Idempotent: if `payment_provider_ref` is already set (e.g. the
   customer's browser retried this call, or they refreshed on the
   checkout page), we return the existing Razorpay order rather than
   creating a second one — Razorpay would happily create a duplicate
   otherwise, leaving the customer with two live payment intents for
   one internal order.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { createRazorpayOrder, getRazorpayInstance } from '@/lib/razorpay';
import { getClientIp, rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import type { DbOrder } from '@/types/database';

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

  // Session-scoped client: RLS ensures this SELECT can only ever see
  // an order belonging to the signed-in user.
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: { message: 'Not authenticated.' } }, { status: 401 });
  }

  const { data: order, error: fetchError } = await supabase
    .from('orders')
    .select('id, order_number, total, status, cancelled_by, payment_status, payment_provider, payment_provider_ref, stock_settled_at')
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
      >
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

  // A deliberately cancelled order (by the customer or an admin) must
  // not be payable again — otherwise a late payment would settle and
  // bring it back to life. System expiry (cancelled_by = 'system')
  // stays retryable, as before.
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

  const pending = () => NextResponse.json(
    { error: { message: 'Payment preparation is pending. Refresh shortly or contact support if it persists.' } },
    { status: 503 }
  );

  if (order.payment_provider_ref) {
    try {
      const existing = await getRazorpayInstance().orders.fetch(order.payment_provider_ref);
      if (existing.id !== order.payment_provider_ref || Number(existing.amount) !== amountInPaise ||
          existing.currency !== 'INR' || existing.status === 'paid') return pending();
      return NextResponse.json({
        razorpayOrderId: existing.id, amount: amountInPaise,
        currency: existing.currency, orderNumber: order.order_number,
      });
    } catch {
      // Never replace a payment reference after a transient gateway error.
      return pending();
    }
  }

  // Atomically claim the order before contacting the external service.
  // Never clear a claim on ambiguous failures: the provider might have
  // created an order even when the HTTP response was lost.
  const service = createServiceClient();
  const { data: claimed, error: claimError } = await service.from('orders')
    .update({ payment_creation_claimed_at: new Date().toISOString() })
    .eq('id', order.id).eq('user_id', user.id)
    .eq('status', order.status).eq('payment_status', order.payment_status)
    .is('stock_settled_at', null).is('payment_provider_ref', null).is('payment_creation_claimed_at', null)
    .select('id').maybeSingle();
  if (claimError || !claimed) return pending();

  try {
    const intent = await createRazorpayOrder({
      amountInPaise, internalOrderId: order.id, orderNumber: order.order_number,
    });
    if (intent.amount !== amountInPaise || intent.currency !== 'INR') return pending();
    const { data: linked, error: linkError } = await service.from('orders')
      .update({ payment_provider_ref: intent.razorpayOrderId })
      .eq('id', order.id).is('payment_provider_ref', null)
      .select('status, cancelled_by, payment_status').maybeSingle();
    if (linkError || !linked || linked.status === 'cancelled' ||
        ['paid', 'partially_refunded', 'refunded'].includes(linked.payment_status)) return pending();
    await service.from('order_status_history').insert({
      order_id: order.id, event_type: 'razorpay_order_created',
      actor_type: 'customer', actor_id: user.id,
    });
    return NextResponse.json({
      razorpayOrderId: intent.razorpayOrderId, amount: intent.amount,
      currency: intent.currency, orderNumber: order.order_number,
    });
  } catch {
    console.error('[create-order] Payment preparation requires reconciliation.');
    return pending();
  }
}
