import { readBoundedJson } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Admin Refund Route
   ============================================
   Issues a full or partial refund for a paid Razorpay order.
   Flow: admin auth -> initiate_refund (order row lock) ->
   Razorpay REST API (X-Refund-Idempotency) -> recordRefundResult or
   definite failure finalize / ambiguous reconciliation flag.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { logAdminAction } from '@/lib/admin/audit-log';
import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import { createRazorpayRefund, RazorpayRefundError } from '@/lib/razorpay';
import { recordRefundResult } from '@/lib/refund-result';
import { createClient } from '@/lib/supabase/server';
import { createServiceClient } from '@/lib/supabase/service';
import type { UserRole } from '@/types/database';

const bodySchema = z.object({
  amount: z
    .number()
    .positive()
    .max(99999999)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.00001),
  requestId: z.string().uuid(),
  reason: z.string().trim().max(500).optional(),
});

interface PostgresRpcError {
  message?: string;
}

const ERROR_RESPONSES: Record<string, { status: number; message: string }> = {
  order_not_found: { status: 404, message: 'Order not found.' },
  unsupported_payment_provider: { status: 400, message: 'This order was not paid via Razorpay.' },
  missing_payment_id: { status: 400, message: 'This order has no captured payment to refund.' },
  order_not_paid: { status: 409, message: 'Only paid orders can be refunded.' },
  invalid_refund_amount: { status: 400, message: 'Refund amount must be greater than zero.' },
  order_already_refunded: { status: 409, message: 'This order has already been fully refunded.' },
  refund_already_processing: {
    status: 409,
    message: 'Another refund is already in progress for this order. Wait for it to reconcile before issuing a new one.',
  },
  refund_intent_conflict: {
    status: 409,
    message: 'This refund request ID was already used with different details. Refresh the page and try again.',
  },
  refund_exceeds_captured_amount: {
    status: 400,
    message: 'Refund amount exceeds the amount still available to refund on this order.',
  },
};

function mapRpcError(error: PostgresRpcError | null): { status: number; message: string } {
  const message = error?.message ?? '';
  for (const [code, mapped] of Object.entries(ERROR_RESPONSES)) {
    if (message.includes(code)) return mapped;
  }
  return { status: 500, message: 'Could not process the refund. Please try again.' };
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
    return NextResponse.json({ error: { message: 'Not authenticated.' } }, { status: 401 });
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role, display_name')
    .eq('id', user.id)
    .eq('is_active', true)
    .is('deleted_at', null)
    .single();

  const role = (profile as { role: UserRole } | null)?.role;
  if (profileError || !profile || (role !== 'admin' && role !== 'superadmin')) {
    return NextResponse.json({ error: { message: 'Admin access required.' } }, { status: 403 });
  }

  const limit = await rateLimit(`admin-refund:${user.id}`, RATE_LIMITS.adminRefund);
  if (!limit.success) {
    return NextResponse.json(
      { error: { message: 'Too many refund requests. Please slow down.' } },
      { status: 429, headers: rateLimitResponseHeaders(limit.retryAfterSeconds!) }
    );
  }

  const json = await readBoundedJson(request);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: { message: 'Invalid request body.' } }, { status: 400 });
  }

  const { reason, amount, requestId: idempotencyKey } = parsed.data;
  const serviceClient = createServiceClient();

  const { data: order, error: fetchError } = await serviceClient
    .from('orders')
    .select('id, order_number, total, payment_status, payment_provider, razorpay_payment_id')
    .eq('id', orderId)
    .maybeSingle<{
      id: string;
      order_number: string;
      total: number;
      payment_status: string;
      payment_provider: string;
      razorpay_payment_id: string | null;
    }>();

  if (fetchError || !order) {
    return NextResponse.json({ error: { message: 'Order not found.' } }, { status: 404 });
  }

  const { data: initiated, error: initiateError } = await serviceClient.rpc('initiate_refund', {
    p_order_id: orderId,
    p_amount: amount,
    p_reason: reason ?? null,
    p_idempotency_key: idempotencyKey,
    p_initiated_by: user.id,
  });

  if (initiateError || !initiated) {
    const mapped = mapRpcError(initiateError);
    return NextResponse.json({ error: { message: mapped.message } }, { status: mapped.status });
  }

  if (initiated.duplicate) {
    return NextResponse.json({ refundId: initiated.refund_id, status: initiated.status, duplicate: true });
  }

  const refundId = (initiated as { refund_id: string }).refund_id;
  const razorpayPaymentId = (initiated as { razorpay_payment_id: string }).razorpay_payment_id;
  const amountInPaise = Math.round(amount * 100);

  let razorpayResult;
  try {
    razorpayResult = await createRazorpayRefund({
      razorpayPaymentId,
      amountInPaise,
      idempotencyKey,
      notes: {
        internal_order_id: order.id,
        order_number: order.order_number,
        refund_id: refundId,
      },
    });
  } catch (err) {
    if (err instanceof RazorpayRefundError && err.kind === 'definite_failure') {
      await serviceClient.rpc('finalize_refund', {
        p_refund_id: refundId,
        p_status: 'failed',
        p_razorpay_refund_id: null,
        p_error_message: err.message.slice(0, 240),
      });
      logPaymentEvent('warn', 'admin_refund_declined', {
        orderId: order.id,
        refundId: shortRef(refundId),
        httpStatus: err.httpStatus,
        providerCode: err.providerCode,
      });
      return NextResponse.json(
        { error: { message: 'The payment provider rejected the refund. Check the amount and payment status before retrying.' } },
        { status: 400 }
      );
    }

    // Conflict (409) or ambiguous timeout/5xx: keep processing and flag for reconciliation.
    await serviceClient.rpc('flag_refund_reconciliation', {
      p_refund_id: refundId,
      p_reconciliation_status: 'needs_reconciliation',
      p_reason:
        err instanceof RazorpayRefundError && err.kind === 'conflict'
          ? 'Concurrent refund conflict reported by payment provider.'
          : 'Refund outcome is unknown after gateway error or timeout.',
    });
    logPaymentEvent('error', 'admin_refund_ambiguous', {
      orderId: order.id,
      refundId: shortRef(refundId),
      errorKind: err instanceof RazorpayRefundError ? err.kind : 'unknown',
    });
    return NextResponse.json(
      { error: { message: 'Refund outcome is unknown. Do not start a new refund — verify in Razorpay before retrying.' } },
      { status: 503 }
    );
  }

  let recorded;
  try {
    recorded = await recordRefundResult(serviceClient, refundId, amountInPaise, razorpayResult);
  } catch {
    return NextResponse.json(
      { error: { message: 'Refund requires reconciliation. Do not retry as a new refund.' } },
      { status: 503 }
    );
  }

  if (recorded.status !== 'processed') {
    return NextResponse.json({
      refundId,
      razorpayRefundId: razorpayResult.razorpayRefundId,
      status: recorded.status,
    });
  }

  const result = recorded.data as {
    order_id: string;
    order_number: string;
    payment_status: string;
    total_refunded: number;
  };

  await logAdminAction({
    action: 'refund',
    entityType: 'order',
    entityId: order.id,
    entityLabel: order.order_number,
    detail: `Refunded ${amount.toFixed(2)}${reason ? ` — ${reason}` : ''}`,
    metadata: {
      refund_id: refundId,
      razorpay_refund_id: razorpayResult.razorpayRefundId,
      amount,
      payment_status: result.payment_status,
    },
  });

  return NextResponse.json({
    refundId,
    razorpayRefundId: razorpayResult.razorpayRefundId,
    orderId: result.order_id,
    orderNumber: result.order_number,
    amount,
    status: 'processed',
    paymentStatus: result.payment_status,
    totalRefunded: result.total_refunded,
  });
}
