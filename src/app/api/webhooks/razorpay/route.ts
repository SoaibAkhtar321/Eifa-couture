import { readBoundedText } from '@/lib/request-body';
/* ============================================
   EIFA COUTURE — Razorpay Webhook Handler
   ============================================
   The AUTHORITATIVE settlement path. Verifies HMAC-SHA256 over the raw
   request body with RAZORPAY_WEBHOOK_SECRET, persists delivery state
   in `payment_webhook_events` for deduplication and crash recovery,
   records per-attempt payment history, safely processes refunds (plus
   external refund detection), and logs payment disputes for read-only
   merchant review.
   ============================================ */

import crypto from 'crypto';
import { after, NextResponse, type NextRequest } from 'next/server';

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import {
  DISPUTE_WEBHOOK_EVENTS,
  normalizeRazorpayMethod,
  RazorpayWebhookSchema,
  verifyWebhookSignature,
  WEBHOOK_MAX_BODY_BYTES,
  type RazorpayWebhookPayload,
} from '@/lib/razorpay';
import { refundPaymentOnCancelledOrder } from '@/lib/refund-cancelled-payment';
import { createServiceClient } from '@/lib/supabase/service';

interface ClaimResult {
  action: 'process' | 'skip' | 'conflict' | 'in_progress';
  id?: string;
  status?: string;
  attempt_count?: number;
  recovered?: boolean;
}

// After this many deliveries, stop asking Razorpay to retry something we cannot map
// (endless non-2xx replies get the whole webhook disabled) and alert admins instead.
const MAX_UNMATCHED_ATTEMPTS = 5;

const DISPUTE_EVENT_SET = new Set<string>(DISPUTE_WEBHOOK_EVENTS);

function deriveEventId(headerId: string | null, payloadHash: string): string {
  const cleaned = headerId?.trim();
  if (cleaned && /^[A-Za-z0-9._:-]{1,128}$/.test(cleaned)) {
    return cleaned;
  }
  return `sha256:${payloadHash}`;
}

function parseRespondBy(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === 'string') {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return new Date(asNumber * 1000).toISOString();
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return null;
}

export async function POST(request: NextRequest) {
  const rawBody = await readBoundedText(request, WEBHOOK_MAX_BODY_BYTES);
  if (rawBody === null) {
    return NextResponse.json({ error: { message: 'Invalid body.' } }, { status: 400 });
  }

  const signatureHeader = request.headers.get('x-razorpay-signature');
  if (!signatureHeader) {
    return NextResponse.json({ error: { message: 'Missing signature.' } }, { status: 400 });
  }

  let signatureValid = false;
  try {
    signatureValid = verifyWebhookSignature(rawBody, signatureHeader);
  } catch {
    logPaymentEvent('error', 'webhook_secret_missing');
    return NextResponse.json({ error: { message: 'Webhook not configured.' } }, { status: 500 });
  }

  if (!signatureValid) {
    logPaymentEvent('warn', 'webhook_signature_invalid');
    return NextResponse.json({ error: { message: 'Invalid signature.' } }, { status: 400 });
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: { message: 'Invalid JSON.' } }, { status: 400 });
  }

  const parsed = RazorpayWebhookSchema.safeParse(rawJson);
  if (!parsed.success) {
    logPaymentEvent('warn', 'webhook_payload_invalid');
    return NextResponse.json({ error: { message: 'Invalid webhook payload.' } }, { status: 400 });
  }

  const event = parsed.data;
  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
  const eventId = deriveEventId(request.headers.get('x-razorpay-event-id'), payloadHash);
  const serviceClient = createServiceClient();

  const { data: claimData, error: claimError } = await serviceClient.rpc('claim_webhook_event', {
    p_provider: 'razorpay',
    p_event_id: eventId,
    p_event_type: event.event,
    p_payload_hash: payloadHash,
    p_stale_seconds: 300,
  });

  if (claimError || !claimData) {
    logPaymentEvent('error', 'webhook_claim_failed', {
      eventType: event.event,
      eventRef: shortRef(eventId),
      code: claimError?.code ?? null,
    });
    return NextResponse.json({ error: { message: 'Webhook tracking unavailable.' } }, { status: 503 });
  }

  const claim = claimData as ClaimResult;
  if (claim.action === 'skip') {
    return NextResponse.json({ received: true, duplicate: true });
  }
  if (claim.action === 'conflict') {
    logPaymentEvent('warn', 'webhook_event_id_conflict', {
      eventType: event.event,
      eventRef: shortRef(eventId),
    });
    return NextResponse.json({ error: { message: 'Event conflict.' } }, { status: 409 });
  }
  if (claim.action === 'in_progress') {
    return NextResponse.json({ error: { message: 'Event already processing.' } }, { status: 503 });
  }

  let finished = false;
  const finish = async (
    status: 'processed' | 'ignored' | 'failed',
    meta?: {
      lastError?: string | null;
      orderId?: string | null;
      paymentId?: string | null;
      refundId?: string | null;
      disputeId?: string | null;
    }
  ) => {
    finished = true;
    await serviceClient.rpc('complete_webhook_event', {
      p_event_id: eventId,
      p_provider: 'razorpay',
      p_status: status,
      p_last_error: meta?.lastError ?? null,
      p_related_order_id: meta?.orderId ?? null,
      p_related_payment_id: meta?.paymentId ?? null,
      p_related_refund_id: meta?.refundId ?? null,
      p_related_dispute_id: meta?.disputeId ?? null,
    });
  };

  try {
    let response: NextResponse;
    if (event.event === 'refund.created' || event.event === 'refund.processed' || event.event === 'refund.failed') {
      response = await handleRefundEvent(serviceClient, event, finish, claim.attempt_count ?? 1);
    } else if (DISPUTE_EVENT_SET.has(event.event)) {
      response = await handleDisputeEvent(serviceClient, event, eventId, finish);
    } else if (
      event.event === 'payment.authorized' ||
      event.event === 'payment.captured' ||
      event.event === 'order.paid' ||
      event.event === 'payment.failed'
    ) {
      response = await handlePaymentEvent(serviceClient, event, signatureHeader, finish, claim.attempt_count ?? 1);
    } else {
      await finish('ignored');
      return NextResponse.json({ received: true, ignored: true });
    }

    if (!finished && response.status >= 400) {
      await finish('failed', { lastError: 'order_lookup_error' });
    }
    return response;
  } catch (err) {
    const code = err instanceof Error ? err.name : 'unexpected_error';
    logPaymentEvent('error', 'webhook_unhandled_error', {
      eventType: event.event,
      eventRef: shortRef(eventId),
      errorName: code,
    });
    await finish('failed', { lastError: 'unhandled_processing_error' });
    return NextResponse.json({ error: { message: 'Webhook processing failed.' } }, { status: 500 });
  }
}

type FinishFn = (
  status: 'processed' | 'ignored' | 'failed',
  meta?: {
    lastError?: string | null;
    orderId?: string | null;
    paymentId?: string | null;
    refundId?: string | null;
    disputeId?: string | null;
  }
) => Promise<void>;

async function alertAdmins(
  serviceClient: ReturnType<typeof createServiceClient>,
  title: string,
  message: string,
  dedupeKey: string
) {
  const { error } = await serviceClient.rpc('notify_admins', {
    p_title: title,
    p_message: message,
    p_link: '/admin/payments',
    p_order_id: null,
    p_dedupe_key: dedupeKey,
  });
  if (error) throw new Error('admin_alert_failed');
}

async function handlePaymentEvent(
  serviceClient: ReturnType<typeof createServiceClient>,
  event: RazorpayWebhookPayload,
  signatureHeader: string,
  finish: FinishFn,
  attempt: number
): Promise<NextResponse> {
  const paymentEntity = event.payload.payment?.entity;
  const orderEntity = event.payload.order?.entity;

  if (!paymentEntity?.order_id) {
    // Payments without a Razorpay order were not created by this store.
    await finish('ignored', { lastError: 'missing_payment_entity' });
    return NextResponse.json({ received: true });
  }

  const razorpayOrderId: string = orderEntity?.id ?? paymentEntity.order_id;
  const razorpayPaymentId = paymentEntity.id;

  if (orderEntity && orderEntity.id !== paymentEntity.order_id) {
    logPaymentEvent('warn', 'webhook_order_payment_id_mismatch', {
      eventType: event.event,
      providerOrderRef: shortRef(orderEntity.id),
    });
    await finish('failed', { lastError: 'order_payment_mismatch', paymentId: razorpayPaymentId });
    return NextResponse.json({ error: { message: 'Order does not match payment.' } }, { status: 400 });
  }

  const { data: order, error: fetchError } = await serviceClient
    .from('orders')
    .select('id, payment_status, total, payment_provider')
    .eq('payment_provider_ref', razorpayOrderId)
    .maybeSingle<{ id: string; payment_status: string; total: number; payment_provider: string }>();

  if (fetchError) return NextResponse.json({ error: { message: 'Order lookup failed.' } }, { status: 503 });

  if (!order) {
    logPaymentEvent('warn', 'webhook_order_not_found', {
      eventType: event.event,
      providerOrderRef: shortRef(razorpayOrderId),
    });
    if (attempt >= MAX_UNMATCHED_ATTEMPTS) {
      await alertAdmins(serviceClient, 'Unmatched Razorpay payment',
        `Payment ${razorpayPaymentId} has no matching order. Check the Razorpay dashboard.`,
        `unmatched-payment:${razorpayPaymentId}`);
      // Stays 'failed' so it remains on the admin report and can be replayed.
      await finish('failed', { lastError: 'unmatched', paymentId: razorpayPaymentId });
      return NextResponse.json({ received: true, unmatched: true });
    }
    await finish('failed', { lastError: 'order_mapping_missing', paymentId: razorpayPaymentId });
    return NextResponse.json({ error: { message: 'Order mapping not available.' } }, { status: 503 });
  }

  const expectedPaise = Math.round(Number(order.total) * 100);
  if (
    order.payment_provider !== 'razorpay' ||
    paymentEntity.currency !== 'INR' ||
    Number(paymentEntity.amount) !== expectedPaise ||
    (orderEntity && (orderEntity.currency !== 'INR' || Number(orderEntity.amount) !== expectedPaise))
  ) {
    logPaymentEvent('warn', 'webhook_amount_currency_mismatch', {
      orderId: order.id,
      eventType: event.event,
      paymentRef: shortRef(razorpayPaymentId),
    });
    await finish('failed', {
      lastError: 'payment_order_mismatch',
      orderId: order.id,
      paymentId: razorpayPaymentId,
    });
    return NextResponse.json({ error: { message: 'Payment does not match the order.' } }, { status: 400 });
  }

  const paymentMethod = normalizeRazorpayMethod(paymentEntity);

  if (event.event === 'payment.authorized') {
    await serviceClient.rpc('record_payment_attempt', {
      p_order_id: order.id,
      p_razorpay_order_id: razorpayOrderId,
      p_razorpay_payment_id: razorpayPaymentId,
      p_status: 'authorized',
      p_amount_paise: Number(paymentEntity.amount),
      p_currency: paymentEntity.currency,
      p_payment_method: paymentMethod,
      p_source: 'webhook',
    });

    const { error: historyError } = await serviceClient.from('order_status_history').insert({
      order_id: order.id,
      event_type: 'payment_authorized',
      actor_type: 'webhook',
      notes: `Payment attempt ${razorpayPaymentId} authorized.`,
    });

    if (historyError) {
      logPaymentEvent('warn', 'webhook_authorized_history_failed', { orderId: order.id });
    }

    await finish('processed', { orderId: order.id, paymentId: razorpayPaymentId });
    return NextResponse.json({ received: true });
  }

  if (event.event === 'payment.captured' || event.event === 'order.paid') {
    if (paymentEntity.status !== 'captured') {
      await finish('failed', {
        lastError: 'invalid_capture_status',
        orderId: order.id,
        paymentId: razorpayPaymentId,
      });
      return NextResponse.json({ error: { message: 'Invalid capture.' } }, { status: 400 });
    }

    await serviceClient.rpc('record_payment_attempt', {
      p_order_id: order.id,
      p_razorpay_order_id: razorpayOrderId,
      p_razorpay_payment_id: razorpayPaymentId,
      p_status: 'captured',
      p_amount_paise: Number(paymentEntity.amount),
      p_currency: paymentEntity.currency,
      p_payment_method: paymentMethod,
      p_source: 'webhook',
    });

    const { data: settled, error: rpcError } = await serviceClient.rpc('mark_order_paid', {
      p_order_id: order.id,
      p_razorpay_payment_id: razorpayPaymentId,
      p_razorpay_signature: signatureHeader,
      p_payment_method: paymentMethod,
      p_actor_type: 'webhook',
    });

    if (rpcError) {
      const isConflict = rpcError.message?.includes('payment_id_conflict');
      if (isConflict) {
        const { error: duplicateError } = await serviceClient.rpc('record_duplicate_capture', {
          p_order_id: order.id,
          p_razorpay_payment_id: razorpayPaymentId,
        });
        if (!duplicateError) {
          await finish('processed', { orderId: order.id, paymentId: razorpayPaymentId });
          return NextResponse.json({ received: true, duplicatePayment: true });
        }
      }
      logPaymentEvent(isConflict ? 'warn' : 'error', 'webhook_mark_order_paid_failed', {
        orderId: order.id,
        eventType: event.event,
        paymentRef: shortRef(razorpayPaymentId),
        conflict: isConflict,
        code: rpcError.code ?? null,
      });
      await finish('failed', {
        lastError: isConflict ? 'payment_id_conflict' : 'mark_order_paid_failed',
        orderId: order.id,
        paymentId: razorpayPaymentId,
      });
      return NextResponse.json(
        { error: { message: 'Failed to settle order.' } },
        { status: isConflict ? 409 : 500 }
      );
    }

    if (settled?.cancelled_order_paid) {
      // Refund after replying: Razorpay expects a response within 5 seconds.
      const orderNumber: string = settled.order_number;
      after(async () => {
        await refundPaymentOnCancelledOrder({ orderId: order.id, orderNumber });
      });
    }

    await finish('processed', { orderId: order.id, paymentId: razorpayPaymentId });
    return NextResponse.json({ received: true });
  }

  // payment.failed: record the failed attempt without cancelling the whole
  // order or wiping its reservation, because another payment attempt on the
  // same order may already be authorized/captured or attempted next.
  await serviceClient.rpc('record_payment_attempt', {
    p_order_id: order.id,
    p_razorpay_order_id: razorpayOrderId,
    p_razorpay_payment_id: razorpayPaymentId,
    p_status: 'failed',
    p_amount_paise: Number(paymentEntity.amount),
    p_currency: paymentEntity.currency,
    p_payment_method: paymentMethod,
    p_error_code: paymentEntity.error_code ?? null,
    p_error_reason: paymentEntity.error_reason ?? null,
    p_error_description: paymentEntity.error_description ?? null,
    p_source: 'webhook',
  });

  if (!['paid', 'partially_refunded', 'refunded'].includes(order.payment_status)) {
    const reasonText = paymentEntity.error_reason
      ? ` (${paymentEntity.error_reason.replace(/_/g, ' ')})`
      : '';
    await serviceClient.from('order_status_history').insert({
      order_id: order.id,
      event_type: 'payment_failed',
      actor_type: 'webhook',
      notes: `Payment attempt ${razorpayPaymentId} failed${reasonText}. Order remains open for retry until reservation expires.`,
    });
  }

  logPaymentEvent('info', 'webhook_payment_attempt_failed_recorded', {
    orderId: order.id,
    paymentRef: shortRef(razorpayPaymentId),
    orderAlreadyPaid: ['paid', 'partially_refunded', 'refunded'].includes(order.payment_status),
    errorCode: paymentEntity.error_code ?? null,
  });

  await finish('processed', { orderId: order.id, paymentId: razorpayPaymentId });
  return NextResponse.json({ received: true });
}

async function handleRefundEvent(
  serviceClient: ReturnType<typeof createServiceClient>,
  event: RazorpayWebhookPayload,
  finish: FinishFn,
  attempt: number
): Promise<NextResponse> {
  const refundEntity = event.payload.refund?.entity;

  if (!refundEntity) {
    await finish('ignored', { lastError: 'missing_refund_entity' });
    return NextResponse.json({ received: true });
  }

  type RefundMatch = {
    id: string;
    order_id: string;
    status: string;
    razorpay_payment_id: string;
    amount: number;
    razorpay_refund_id: string | null;
  };

  const byRef = await serviceClient
    .from('refunds')
    .select('id,order_id,status,razorpay_payment_id,amount,razorpay_refund_id')
    .eq('razorpay_refund_id', refundEntity.id)
    .maybeSingle<RefundMatch>();

  if (byRef.error) {
    await finish('failed', { lastError: 'refund_lookup_error', refundId: refundEntity.id });
    return NextResponse.json({ error: { message: 'Refund lookup failed.' } }, { status: 503 });
  }

  let refundRow = byRef.data;
  const internalId = refundEntity.notes?.refund_id;
  if (!refundRow && typeof internalId === 'string' && /^[0-9a-f-]{36}$/i.test(internalId)) {
    const byId = await serviceClient
      .from('refunds')
      .select('id,order_id,status,razorpay_payment_id,amount,razorpay_refund_id')
      .eq('id', internalId)
      .maybeSingle<RefundMatch>();

    if (byId.error) {
      await finish('failed', { lastError: 'refund_lookup_error', refundId: refundEntity.id });
      return NextResponse.json({ error: { message: 'Refund lookup failed.' } }, { status: 503 });
    }
    refundRow = byId.data;
  }

  // External refund initiated outside the app (e.g. Razorpay dashboard).
  // Record and flag it for admin verification instead of failing forever.
  if (!refundRow) {
    const { data: extResult, error: extError } = await serviceClient.rpc('record_external_refund', {
      p_razorpay_payment_id: refundEntity.payment_id,
      p_razorpay_refund_id: refundEntity.id,
      p_amount_paise: Number(refundEntity.amount),
      p_provider_status: refundEntity.status,
      p_event_type: event.event,
    });

    if (extError) {
      logPaymentEvent('error', 'webhook_external_refund_record_failed', {
        refundRef: shortRef(refundEntity.id),
        eventType: event.event,
      });
      await finish('failed', { lastError: 'external_refund_record_failed', refundId: refundEntity.id });
      return NextResponse.json({ error: { message: 'Refund mapping unavailable.' } }, { status: 503 });
    }

    if (!extResult?.matched) {
      const { data: duplicate, error: duplicateError } = await serviceClient.rpc('record_duplicate_refund', {
        p_razorpay_payment_id: refundEntity.payment_id,
        p_razorpay_refund_id: refundEntity.id,
        p_amount_paise: Number(refundEntity.amount),
        p_status: refundEntity.status,
      });
      if (!duplicateError && duplicate?.matched) {
        await finish('processed', {
          orderId: duplicate.order_id,
          paymentId: refundEntity.payment_id,
          refundId: refundEntity.id,
        });
        return NextResponse.json({ received: true, duplicatePayment: true });
      }
      if (!duplicateError && attempt >= MAX_UNMATCHED_ATTEMPTS) {
        await alertAdmins(serviceClient, 'Unmatched Razorpay refund',
          `Refund ${refundEntity.id} has no matching order. Check the Razorpay dashboard.`,
          `unmatched-refund:${refundEntity.id}`);
        await finish('failed', {
          lastError: 'unmatched',
          paymentId: refundEntity.payment_id,
          refundId: refundEntity.id,
        });
        return NextResponse.json({ received: true, unmatched: true });
      }
      logPaymentEvent('warn', 'webhook_external_refund_unmatched_order', {
        refundRef: shortRef(refundEntity.id),
        paymentRef: shortRef(refundEntity.payment_id),
      });
      await finish('failed', { lastError: 'refund_order_unmatched', refundId: refundEntity.id });
      return NextResponse.json({ error: { message: 'Refund mapping unavailable.' } }, { status: 503 });
    }

    await finish('processed', {
      orderId: extResult.order_id,
      paymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
    });
    return NextResponse.json({ received: true, external: true });
  }

  // Validate invariant match before mutating the refund row.
  const expectedFinalStatus = event.event === 'refund.processed' ? 'processed' : event.event === 'refund.failed' ? 'failed' : null;
  if (
    refundRow.razorpay_payment_id !== refundEntity.payment_id ||
    Math.round(Number(refundRow.amount) * 100) !== Number(refundEntity.amount) ||
    (refundRow.razorpay_refund_id && refundRow.razorpay_refund_id !== refundEntity.id) ||
    (expectedFinalStatus && refundEntity.status !== expectedFinalStatus)
  ) {
    await serviceClient.rpc('flag_refund_reconciliation', {
      p_refund_id: refundRow.id,
      p_reconciliation_status: 'needs_reconciliation',
      p_reason: 'Webhook refund payload did not match local refund record.',
      p_provider_status: refundEntity.status,
      p_razorpay_refund_id: refundEntity.id,
    });
    await finish('failed', {
      lastError: 'refund_payload_mismatch',
      orderId: refundRow.order_id,
      paymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
    });
    return NextResponse.json({ error: { message: 'Refund does not match.' } }, { status: 400 });
  }

  if (event.event === 'refund.created') {
    await serviceClient
      .from('refunds')
      .update({
        razorpay_refund_id: refundRow.razorpay_refund_id ?? refundEntity.id,
        provider_status: refundEntity.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', refundRow.id);

    await finish('processed', {
      orderId: refundRow.order_id,
      paymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
    });
    return NextResponse.json({ received: true });
  }

  // Out-of-order conflict guard: never regress a processed refund.
  if (refundRow.status === 'processed' && expectedFinalStatus === 'failed') {
    await serviceClient.rpc('flag_refund_reconciliation', {
      p_refund_id: refundRow.id,
      p_reconciliation_status: 'needs_reconciliation',
      p_reason: 'Conflicting refund.failed webhook received after refund was processed.',
      p_provider_status: refundEntity.status,
      p_razorpay_refund_id: refundEntity.id,
    });
    await finish('processed', {
      orderId: refundRow.order_id,
      paymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
    });
    return NextResponse.json({ received: true, flagged: true });
  }

  const { data: finalized, error: rpcError } = await serviceClient.rpc('finalize_refund', {
    p_refund_id: refundRow.id,
    p_status: expectedFinalStatus,
    p_razorpay_refund_id: refundEntity.id,
    p_error_message: expectedFinalStatus === 'failed' ? 'Reported failed by Razorpay webhook.' : null,
  });

  if (rpcError) {
    await finish('failed', {
      lastError: 'finalize_refund_failed',
      orderId: refundRow.order_id,
      paymentId: refundEntity.payment_id,
      refundId: refundEntity.id,
    });
    return NextResponse.json({ error: { message: 'Failed to reconcile refund.' } }, { status: 500 });
  }

  // Clear only an "uncertain outcome" flag, and only when this event settled the refund.
  // External-refund and reversal warnings stay until an admin has looked.
  if (finalized && !finalized.already_processed && !finalized.reversed) {
    await serviceClient
      .from('refunds')
      .update({
        provider_status: refundEntity.status,
        reconciliation_status: 'resolved',
        last_reconciled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', refundRow.id)
      .eq('reconciliation_status', 'needs_reconciliation');
  }

  await finish('processed', {
    orderId: refundRow.order_id,
    paymentId: refundEntity.payment_id,
    refundId: refundEntity.id,
  });
  return NextResponse.json({ received: true });
}

async function handleDisputeEvent(
  serviceClient: ReturnType<typeof createServiceClient>,
  event: RazorpayWebhookPayload,
  eventId: string,
  finish: FinishFn
): Promise<NextResponse> {
  const disputeEntity = event.payload.dispute?.entity;
  if (!disputeEntity) {
    await finish('ignored', { lastError: 'missing_dispute_entity' });
    return NextResponse.json({ received: true });
  }

  const { data: result, error: rpcError } = await serviceClient.rpc('upsert_payment_dispute', {
    p_razorpay_dispute_id: disputeEntity.id,
    p_razorpay_payment_id: disputeEntity.payment_id,
    p_event_type: event.event,
    p_provider_event_id: eventId,
    p_amount_paise: Number(disputeEntity.amount),
    p_currency: disputeEntity.currency ?? 'INR',
    p_phase: disputeEntity.phase ?? null,
    p_reason_code: disputeEntity.reason_code ?? null,
    p_respond_by: parseRespondBy(disputeEntity.respond_by),
  });

  if (rpcError) {
    logPaymentEvent('error', 'webhook_dispute_upsert_failed', {
      eventType: event.event,
      disputeRef: shortRef(disputeEntity.id),
      code: rpcError.code ?? null,
    });
    await finish('failed', {
      lastError: 'dispute_upsert_failed',
      paymentId: disputeEntity.payment_id,
      disputeId: disputeEntity.id,
    });
    return NextResponse.json({ error: { message: 'Failed to record dispute event.' } }, { status: 500 });
  }

  logPaymentEvent('info', 'webhook_dispute_recorded', {
    eventType: event.event,
    disputeRef: shortRef(disputeEntity.id),
    orderId: result?.order_id ?? null,
    status: result?.status ?? null,
    amountMismatch: Boolean(result?.amount_mismatch),
  });

  await finish('processed', {
    orderId: result?.order_id ?? null,
    paymentId: disputeEntity.payment_id,
    disputeId: disputeEntity.id,
  });
  return NextResponse.json({ received: true });
}