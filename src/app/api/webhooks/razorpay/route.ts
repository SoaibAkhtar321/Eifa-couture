import { readBoundedText } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Razorpay Webhook Handler
   ============================================
   The AUTHORITATIVE settlement path. Unlike /api/payments/razorpay/verify
   (which depends on the customer's browser successfully calling back),
   this route is called directly by Razorpay's servers and is the
   source of truth for payment outcomes — it's what catches a paid
   order whose browser tab closed before the client-side verify call
   could fire, and what releases stock for payments that genuinely
   failed.

   Security: verified via HMAC over the RAW request body using
   RAZORPAY_WEBHOOK_SECRET (configured separately from the API
   key/secret, in the Razorpay dashboard's Webhooks section — see
   lib/razorpay.ts for why these are two different secrets). This is
   the ONLY auth on this route — there is no user session, since
   Razorpay's servers aren't a logged-in user. Do not add
   session/cookie-based checks here; they'd never pass.

   Idempotency: both `mark_order_paid` and `release_order_reservation`
   are idempotent RPCs, and Razorpay explicitly redelivers webhooks on
   timeout/non-2xx, so every branch below is safe to run more than
   once for the same event.

   Configure in Razorpay dashboard → Settings → Webhooks:
     URL: https://<your-domain>/api/webhooks/razorpay
     Events: payment.authorized, payment.captured, payment.failed,
             refund.processed, refund.failed

   Refund reconciliation (added alongside migration
   0017_refund_management.sql): the admin refund route
   (/api/admin/orders/[id]/refund) already calls `finalize_refund`
   synchronously right after Razorpay's refund API responds, so in
   the normal case these two events are no-ops here (finalize_refund
   is idempotent — see the migration). They exist to close the one
   gap that route's own comment calls out: if the server process dies
   between Razorpay confirming the refund and our finalize_refund
   call running, the `refunds` row is stuck 'processing' forever with
   no other signal that the money actually moved. These branches
   reuse the exact same `finalize_refund` RPC that route uses, so
   there is no duplicated settlement logic — just an additional,
   independent trigger for it.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';

import { refundPaymentOnCancelledOrder } from '@/lib/refund-cancelled-payment';
import { verifyWebhookSignature } from '@/lib/razorpay';
import { createServiceClient } from '@/lib/supabase/service';

interface RazorpayWebhookPayload {
  event: string;
  payload: {
    payment?: {
      entity?: {
        id: string;
        order_id: string;
        status: string;
        amount: number;
        currency: string;
        notes?: { internal_order_id?: string };
        // Already present on every payment.captured delivery — no
        // extra Razorpay API call needed to read these. `method` is
        // Razorpay's own classification (card / upi / netbanking /
        // wallet / emi / other); `card.type` is only present when
        // method === 'card' and distinguishes credit vs. debit.
        method?: string;
        card?: { type?: string } | null;
      };
    };
    refund?: {
      entity?: {
        id: string;
        payment_id: string;
        amount: number;
        notes?: { refund_id?: string };
        status: string;
      };
    };
  };
}

export async function POST(request: NextRequest) {
  // MUST read as raw text for signature verification — parsing to
  // JSON and re-stringifying would change whitespace/key order and
  // break the HMAC comparison against Razorpay's signature.
  const rawBody = await readBoundedText(request, 256 * 1024);
  if (rawBody === null) return NextResponse.json({ error: { message: 'Invalid body.' } }, { status: 400 });
  const signatureHeader = request.headers.get('x-razorpay-signature');

  if (!signatureHeader) {
    return NextResponse.json({ error: { message: 'Missing signature.' } }, { status: 400 });
  }

  let signatureValid: boolean;
  try {
    signatureValid = verifyWebhookSignature(rawBody, signatureHeader);
  } catch {
    // Misconfigured RAZORPAY_WEBHOOK_SECRET — fail closed.
    return NextResponse.json({ error: { message: 'Webhook not configured.' } }, { status: 500 });
  }

  if (!signatureValid) {
    return NextResponse.json({ error: { message: 'Invalid signature.' } }, { status: 400 });
  }

  let event: RazorpayWebhookPayload;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: { message: 'Invalid JSON.' } }, { status: 400 });
  }

  if (event.event === 'refund.processed' || event.event === 'refund.failed') {
    return handleRefundEvent(event);
  }

  const paymentEntity = event.payload?.payment?.entity;

  if (!paymentEntity) {
    // Event type we don't act on. Acknowledge with 200 so Razorpay
    // doesn't retry it forever.
    return NextResponse.json({ received: true });
  }

  const razorpayOrderId = paymentEntity.order_id;
  const razorpayPaymentId = paymentEntity.id;

  const serviceClient = createServiceClient();

  // Look up our internal order by the Razorpay order id we stamped
  // onto payment_provider_ref in the create-order route — this is the
  // join key between "their" order and "ours".
  const { data: order, error: fetchError } = await serviceClient
    .from('orders')
    .select('id, payment_status, total, payment_provider')
    .eq('payment_provider_ref', razorpayOrderId)
    .maybeSingle<{ id: string; payment_status: string; total: number; payment_provider: string }>();

  if (fetchError) return NextResponse.json({ error: { message: 'Order lookup failed.' } }, { status: 503 });
  if (!order) return NextResponse.json({ error: { message: 'Order mapping not available.' } }, { status: 503 });

  if (order.payment_provider !== 'razorpay' || paymentEntity.currency !== 'INR' ||
      Number(paymentEntity.amount) !== Math.round(Number(order.total) * 100)) {
    return NextResponse.json({ error: { message: 'Payment does not match the order.' } }, { status: 400 });
  }

  if (event.event === 'payment.authorized') {
    // Manual-capture flow: the payment is held/authorized but not yet
    // captured, so order/payment status don't change here — only
    // `payment.captured` (via mark_order_paid) settles the order. This
    // is a pure audit entry so an authorized-but-never-captured payment
    // still shows up in the timeline. Best-effort: a logging failure
    // must not turn into a 500, since Razorpay would just redeliver
    // forever for an event that doesn't require any state change.
    const { error: historyError } = await serviceClient.from('order_status_history').insert({
      order_id: order.id,
      event_type: 'payment_authorized',
      actor_type: 'webhook',
      notes: razorpayPaymentId,
    });

    if (historyError) {
      console.error('Failed to record payment_authorized history:', historyError.message);
    }

    return NextResponse.json({ received: true });
  }

  if (event.event === 'payment.captured') {
    if (paymentEntity.status !== 'captured') return NextResponse.json({ error: { message: 'Invalid capture.' } }, { status: 400 });
    const { data: settled, error: rpcError } = await serviceClient.rpc('mark_order_paid', {
      p_order_id: order.id,
      p_razorpay_payment_id: razorpayPaymentId,
      p_razorpay_signature: signatureHeader,
      p_payment_method: derivePaymentMethod(paymentEntity),
      p_actor_type: 'webhook',
    });

    if (rpcError) {
      // Real failure (e.g. DB hiccup) — return 500 so Razorpay
      // retries this delivery later rather than silently losing it.
      return NextResponse.json({ error: { message: 'Failed to settle order.' } }, { status: 500 });
    }

    if (settled?.cancelled_order_paid) {
      // Paid after cancellation: refund automatically. Still 200 -
      // a retry would not re-trigger the refund (already processed).
      await refundPaymentOnCancelledOrder({
        orderId: order.id,
        orderNumber: settled.order_number,
      });
    }

    return NextResponse.json({ received: true });
  }

  if (event.event === 'payment.failed') {
    const { error: rpcError } = await serviceClient.rpc('release_order_reservation', {
      p_order_id: order.id,
      p_reason: 'payment_failed',
      p_actor_type: 'webhook',
    });

    if (rpcError) {
      return NextResponse.json({ error: { message: 'Failed to release order.' } }, { status: 500 });
    }

    return NextResponse.json({ received: true });
  }

  // Any other event type (refund.created, order.paid, etc.) — not
  // handled yet. Acknowledge so Razorpay stops retrying it.
  return NextResponse.json({ received: true });
}

/**
 * Maps Razorpay's payment.entity method/card fields to the bucket
 * names used by the Financial Dashboard's Payment Method Analytics
 * (see migration 0019). Pure/no side effects — does not call
 * Razorpay or the database, just reads fields already present on the
 * webhook payload.
 */
function derivePaymentMethod(entity: {
  method?: string;
  card?: { type?: string } | null;
}): string | null {
  const method = entity.method?.toLowerCase();

  if (!method) return null;

  if (method === 'card') {
    const cardType = entity.card?.type?.toLowerCase();
    if (cardType === 'credit') return 'credit_card';
    if (cardType === 'debit') return 'debit_card';
    return 'card';
  }

  if (['upi', 'netbanking', 'wallet', 'emi'].includes(method)) {
    return method;
  }

  return 'other';
}

async function handleRefundEvent(event: RazorpayWebhookPayload): Promise<NextResponse> {
  const refundEntity = event.payload?.refund?.entity;

  if (!refundEntity) {
    return NextResponse.json({ received: true });
  }

  const serviceClient = createServiceClient();

  type RefundMatch = { id: string; status: string; razorpay_payment_id: string; amount: number; razorpay_refund_id: string | null };
  const byRef = await serviceClient.from('refunds')
    .select('id,status,razorpay_payment_id,amount,razorpay_refund_id')
    .eq('razorpay_refund_id', refundEntity.id).maybeSingle<RefundMatch>();
  if (byRef.error) return NextResponse.json({ error: { message: 'Refund lookup failed.' } }, { status: 503 });
  let refundRow = byRef.data;
  const internalId = refundEntity.notes?.refund_id;
  if (!refundRow && typeof internalId === 'string' && /^[0-9a-f-]{36}$/i.test(internalId)) {
    const byId = await serviceClient.from('refunds')
      .select('id,status,razorpay_payment_id,amount,razorpay_refund_id')
      .eq('id', internalId).maybeSingle<RefundMatch>();
    if (byId.error) return NextResponse.json({ error: { message: 'Refund lookup failed.' } }, { status: 503 });
    refundRow = byId.data;
  }
  if (!refundRow) return NextResponse.json({ error: { message: 'Refund mapping unavailable.' } }, { status: 503 });
  if (refundRow.razorpay_payment_id !== refundEntity.payment_id ||
      Math.round(Number(refundRow.amount) * 100) !== Number(refundEntity.amount) ||
      (refundRow.razorpay_refund_id && refundRow.razorpay_refund_id !== refundEntity.id) ||
      refundEntity.status !== (event.event === 'refund.processed' ? 'processed' : 'failed')) {
    return NextResponse.json({ error: { message: 'Refund does not match.' } }, { status: 400 });
  }

  const { error: rpcError } = await serviceClient.rpc('finalize_refund', {
    p_refund_id: refundRow.id,
    p_status: event.event === 'refund.processed' ? 'processed' : 'failed',
    p_razorpay_refund_id: refundEntity.id,
    p_error_message: event.event === 'refund.failed' ? 'Reported failed by Razorpay webhook.' : null,
  });

  if (rpcError) {
    return NextResponse.json({ error: { message: 'Failed to reconcile refund.' } }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}