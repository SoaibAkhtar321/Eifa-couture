import 'server-only';

/* ============================================
   EIFA COUTURE — Payment Reconciliation Types & Loader
   ============================================
   Read-only diagnostic report over stuck preparations, pending orders,
   unresolved/external refunds, failed webhooks, expired reservations,
   financial discrepancies, duplicate captures, and open disputes.
   Designed for Cloudflare Workers + Supabase without extra services.
   ============================================ */

import { createServiceClient } from '@/lib/supabase/service';

export interface ReconciliationSummary {
  stuckPendingPreparations: number;
  stuckPendingOrders: number;
  unresolvedRefunds: number;
  failedOrStuckWebhooks: number;
  expiredReservations: number;
  paymentDiscrepancies: number;
  duplicatePaymentAttempts: number;
  openDisputes: number;
}

export interface ReconciliationReport {
  generatedAt: string;
  staleThresholdMinutes: number;
  summary: ReconciliationSummary;
  stuckPendingPreparations: {
    id: string;
    order_number: string;
    total: number;
    payment_creation_claimed_at: string;
    placed_at: string;
  }[];
  stuckPendingOrders: {
    id: string;
    order_number: string;
    total: number;
    payment_provider_ref: string;
    placed_at: string;
  }[];
  unresolvedRefunds: {
    id: string;
    order_id: string;
    order_number: string;
    amount: number;
    status: string;
    reconciliation_status: string;
    source: string;
    razorpay_refund_id: string | null;
    error_message: string | null;
    created_at: string;
  }[];
  failedOrStuckWebhooks: {
    id: string;
    event_id: string;
    event_type: string;
    status: string;
    attempt_count: number;
    last_error: string | null;
    related_order_id: string | null;
    received_at: string;
    processing_started_at: string;
  }[];
  expiredReservations: {
    id: string;
    order_number: string;
    total: number;
    placed_at: string;
    reserved_units: number;
  }[];
  paymentDiscrepancies: {
    id: string;
    order_number: string;
    status: string;
    payment_status: string;
    total: number;
    refunded_total: number;
    needs_stock_review: boolean;
    discrepancy_type: string | null;
  }[];
  duplicatePaymentAttempts: {
    order_id: string;
    order_number: string;
    captured_attempt_count: number;
  }[];
  openDisputes: {
    id: string;
    order_id: string | null;
    order_number: string | null;
    razorpay_dispute_id: string;
    razorpay_payment_id: string;
    status: string;
    phase: string | null;
    reason_code: string | null;
    amount_paise: number;
    currency: string;
    respond_by: string | null;
    amount_mismatch: boolean;
    discrepancy_note: string | null;
    updated_at: string;
  }[];
}

export async function getPaymentReconciliationReport(
  staleMinutes = 30
): Promise<{ data: ReconciliationReport | null; error: string | null }> {
  const safeMinutes = Math.min(Math.max(Math.round(staleMinutes), 5), 1440);
  const service = createServiceClient();

  const { data, error } = await service.rpc('get_payment_reconciliation_report', {
    p_stale_minutes: safeMinutes,
  });

  if (error) {
    return { data: null, error: 'Could not load reconciliation report.' };
  }

  return { data: data as ReconciliationReport, error: null };
}
