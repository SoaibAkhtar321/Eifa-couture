import 'server-only';

/* Recovery for missed webhooks and unresolved refunds. Reads state from
   Razorpay and applies only what Razorpay confirms. */

import { logPaymentEvent, shortRef } from '@/lib/payment-log';
import { getRazorpayInstance, normalizeRazorpayMethod } from '@/lib/razorpay';
import { refundPaymentOnCancelledOrder } from '@/lib/refund-cancelled-payment';
import { recordRefundResult } from '@/lib/refund-result';
import { createServiceClient } from '@/lib/supabase/service';

const BATCH = 5; // small, because Workers limit subrequests per invocation
const MIN_AGE_MS = 5 * 60 * 1000;
const RELEASE_AGE_MS = 60 * 60 * 1000;
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

interface PendingOrder { id: string; total: number; payment_provider_ref: string }
interface RefundRow {
  id: string;
  amount: number;
  razorpay_payment_id: string;
  razorpay_refund_id: string | null;
  created_at: string;
}
interface ProviderRefund {
  id: string;
  status: string;
  amount?: number;
  notes?: Record<string, unknown> | unknown[];
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function findProviderRefund(row: RefundRow): Promise<ProviderRefund | null> {
  const list = await getRazorpayInstance().payments.fetchMultipleRefund(row.razorpay_payment_id, { count: 100 });
  const items = list.items as unknown as ProviderRefund[];
  return (
    items.find(
      (r) =>
        r.id === row.razorpay_refund_id ||
        (!Array.isArray(r.notes) && r.notes?.refund_id === row.id)
    ) ?? null
  );
}

async function importRefunds(paymentId: string) {
  const list = await getRazorpayInstance().payments.fetchMultipleRefund(paymentId, { count: 100 });
  for (const refund of list.items as unknown as ProviderRefund[]) {
    const { error } = await createServiceClient().rpc('record_external_refund', {
      p_razorpay_payment_id: paymentId,
      p_razorpay_refund_id: refund.id,
      p_amount_paise: Number(refund.amount),
      p_provider_status: refund.status,
      p_event_type: 'reconciliation',
    });
    if (error) throw new Error('refund_import_failed');
  }
}

/** Retries an automatic refund that was interrupted before any refund was recorded. */
async function syncCancelledPaidOrders(summary: SyncSummary) {
  const service = createServiceClient();
  const { data, error } = await service
    .from('orders')
    .select('id, order_number')
    .eq('payment_provider', 'razorpay')
    .eq('status', 'cancelled')
    .eq('payment_status', 'paid')
    .lte('updated_at', ago(MIN_AGE_MS))
    .order('payment_synced_at', { ascending: true, nullsFirst: true })
    .limit(BATCH);
  if (error) throw new Error('order_lookup_failed');

  for (const order of (data ?? []) as { id: string; order_number: string }[]) {
    const existing = await service.from('refunds').select('id').eq('order_id', order.id).limit(1);
    if (existing.error) summary.errors += 1;
    // Any refund row, even a declined one, is left for an admin.
    else if (!existing.data?.length) {
      await refundPaymentOnCancelledOrder({ orderId: order.id, orderNumber: order.order_number });
    }
    await service.from('orders').update({ payment_synced_at: new Date().toISOString() }).eq('id', order.id);
  }
}

async function syncPayments(summary: SyncSummary) {
  const service = createServiceClient();
  const { data, error } = await service
    .from('orders')
    .select('id, total, payment_provider_ref')
    .eq('payment_provider', 'razorpay')
    .in('payment_status', ['pending', 'failed'])
    .not('payment_provider_ref', 'is', null)
    .gte('placed_at', ago(LOOKBACK_MS))
    .lte('placed_at', ago(MIN_AGE_MS))
    .order('payment_synced_at', { ascending: true, nullsFirst: true })
    .limit(BATCH);
  if (error) throw new Error('order_lookup_failed');

  for (const order of (data ?? []) as PendingOrder[]) {
    summary.ordersChecked += 1;
    try {
      const list = await getRazorpayInstance().orders.fetchPayments(order.payment_provider_ref);
      const expected = Math.round(Number(order.total) * 100);
      const captured = list.items.filter(
        (p) =>
          p.status === 'captured' &&
          p.order_id === order.payment_provider_ref &&
          p.currency === 'INR' &&
          Number(p.amount) === expected
      );
      for (const payment of captured) {
        const method = normalizeRazorpayMethod(payment as { method?: string });
        await service.rpc('record_payment_attempt', {
          p_order_id: order.id,
          p_razorpay_order_id: order.payment_provider_ref,
          p_razorpay_payment_id: payment.id,
          p_status: 'captured',
          p_amount_paise: expected,
          p_currency: 'INR',
          p_payment_method: method,
          p_source: 'system',
        });
        const { data: settled, error: settleError } = await service.rpc('mark_order_paid', {
          p_order_id: order.id,
          p_razorpay_payment_id: payment.id,
          p_razorpay_signature: 'reconciliation',
          p_payment_method: method,
          p_actor_type: 'system',
        });
        if (settleError) {
          if (!settleError.message?.includes('payment_id_conflict')) throw new Error('settle_failed');
          await service.rpc('record_duplicate_capture', {
            p_order_id: order.id,
            p_razorpay_payment_id: payment.id,
          });
          continue;
        }
        summary.paymentsRecovered += 1;
        // A partial refund made while the webhooks were missed must be recorded too.
        if (Number((payment as { amount_refunded?: number }).amount_refunded ?? 0) > 0) {
          await importRefunds(payment.id);
        }
        if (settled?.cancelled_order_paid) {
          await refundPaymentOnCancelledOrder({ orderId: order.id, orderNumber: settled.order_number });
        }
      }
    } catch {
      summary.errors += 1;
      logPaymentEvent('warn', 'sync_order_failed', { orderId: order.id });
    }
    await service.from('orders').update({ payment_synced_at: new Date().toISOString() }).eq('id', order.id);
  }
}

async function syncRefunds(summary: SyncSummary) {
  const service = createServiceClient();
  const { data, error } = await service
    .from('refunds')
    .select('id, amount, razorpay_payment_id, razorpay_refund_id, created_at')
    .eq('status', 'processing')
    .lte('created_at', ago(MIN_AGE_MS))
    .order('updated_at', { ascending: true })
    .limit(BATCH);
  if (error) throw new Error('refund_lookup_failed');

  for (const row of (data ?? []) as RefundRow[]) {
    summary.refundsChecked += 1;
    try {
      const found = await findProviderRefund(row);
      if (!found) {
        summary.refundsNotFound += 1;
        await service.from('refunds').update({ updated_at: new Date().toISOString() }).eq('id', row.id);
        continue;
      }
      const result = await recordRefundResult(service, row.id, Math.round(Number(row.amount) * 100), {
        razorpayRefundId: found.id,
        status: found.status,
        amount: Number(found.amount),
      });
      if (result.status !== 'processing') summary.refundsSettled += 1;
      else await service.from('refunds').update({ updated_at: new Date().toISOString() }).eq('id', row.id);
    } catch {
      summary.errors += 1;
      // Move to the back of the queue so one bad row cannot starve the rest.
      await service.from('refunds').update({ updated_at: new Date().toISOString() }).eq('id', row.id);
      logPaymentEvent('warn', 'sync_refund_failed', { refundId: shortRef(row.id) });
    }
  }
}

export interface SyncSummary {
  ordersChecked: number;
  paymentsRecovered: number;
  refundsChecked: number;
  refundsSettled: number;
  refundsNotFound: number;
  errors: number;
}

export async function runPaymentSync(): Promise<SyncSummary> {
  const summary: SyncSummary = {
    ordersChecked: 0, paymentsRecovered: 0, refundsChecked: 0,
    refundsSettled: 0, refundsNotFound: 0, errors: 0,
  };
  const startedAt = new Date().toISOString();
  await syncPayments(summary);
  // Expire reservations only when every due payment was checked successfully.
  const due = await createServiceClient()
    .from('orders')
    .select('id, payment_synced_at')
    .eq('payment_provider', 'razorpay')
    .eq('payment_status', 'pending')
    .not('payment_provider_ref', 'is', null)
    .lte('placed_at', ago(30 * 60 * 1000));
  const allChecked =
    summary.errors === 0 &&
    !due.error &&
    (due.data ?? []).every(
      (o: { payment_synced_at: string | null }) =>
        o.payment_synced_at !== null && new Date(o.payment_synced_at) >= new Date(startedAt)
    );
  await syncCancelledPaidOrders(summary);
  await syncRefunds(summary);
  if (allChecked) {
    const { error } = await createServiceClient().rpc('release_stale_reservations', {});
    if (error) summary.errors += 1;
  }
  return summary;
}

export type ReleaseResult =
  | { outcome: 'released'; orderId: string }
  | { outcome: 'exists_at_provider' | 'not_eligible' };

/** Admin-only: unblock a refund that Razorpay has no record of. */
export async function releaseUnsentRefund(refundId: string): Promise<ReleaseResult> {
  const service = createServiceClient();
  const { data } = await service
    .from('refunds')
    .select('id, amount, razorpay_payment_id, razorpay_refund_id, created_at, status, order_id')
    .eq('id', refundId)
    .maybeSingle();
  const row = data as (RefundRow & { status: string; order_id: string }) | null;
  if (
    !row ||
    row.status !== 'processing' ||
    row.razorpay_refund_id ||
    Date.now() - new Date(row.created_at).getTime() < RELEASE_AGE_MS
  ) {
    return { outcome: 'not_eligible' };
  }
  if (await findProviderRefund(row)) return { outcome: 'exists_at_provider' };

  const { error } = await service.rpc('finalize_refund', {
    p_refund_id: refundId,
    p_status: 'failed',
    p_razorpay_refund_id: null,
    p_error_message: 'Released by admin: Razorpay has no record of this refund.',
  });
  if (error) throw new Error('release_failed');
  return { outcome: 'released', orderId: row.order_id };
}
