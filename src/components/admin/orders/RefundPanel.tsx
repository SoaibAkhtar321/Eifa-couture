'use client';

/* ============================================
   EIFA COUTURE — Admin Refund Panel
   ============================================
   Clearly distinguishes processed, processing, failed, external, and
   needs-reconciliation refund records. Uses an inline confirmation
   step (no native alert/confirm dialogs) so it works cleanly everywhere.
   ============================================ */

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { TextField, TextareaField } from '@/components/admin/FormField';
import type { RefundRecord } from '@/lib/admin/orders-types';
import { formatDate, formatPrice } from '@/lib/utils';
import type { PaymentProvider, PaymentStatus } from '@/types/database';

function getRefundDisplay(refund: RefundRecord): { label: string; className: string } {
  if (refund.reconciliationStatus === 'external_mismatch') {
    return {
      label: 'External mismatch',
      className: 'bg-amber-100 text-amber-900 border border-amber-300',
    };
  }
  if (refund.reconciliationStatus === 'needs_reconciliation') {
    return {
      label: 'Needs review',
      className: 'bg-amber-100 text-amber-900 border border-amber-300',
    };
  }
  if (refund.status === 'processed') {
    return { label: 'Processed', className: 'bg-green-100 text-green-800' };
  }
  if (refund.status === 'failed') {
    return { label: 'Failed', className: 'bg-red-100 text-red-800' };
  }
  return { label: 'Processing', className: 'bg-gold/15 text-maroon-dark' };
}

interface RefundPanelProps {
  orderId: string;
  orderTotal: number;
  paymentStatus: PaymentStatus;
  paymentProvider: PaymentProvider;
  razorpayPaymentId: string | null;
  refundableAmount: number;
  refunds: RefundRecord[];
}

export default function RefundPanel({
  orderId,
  orderTotal,
  paymentStatus,
  paymentProvider,
  razorpayPaymentId,
  refundableAmount,
  refunds,
}: RefundPanelProps) {
  const router = useRouter();

  const requestId = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refundType, setRefundType] = useState<'full' | 'partial'>('full');
  const [amountInput, setAmountInput] = useState(refundableAmount.toFixed(2));
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const hasProcessing = refunds.some((r) => r.status === 'processing');
  const hasUnresolved = refunds.some(
    (r) =>
      r.reconciliationStatus === 'needs_reconciliation' ||
      r.reconciliationStatus === 'external_mismatch'
  );

  const canRefund =
    paymentProvider === 'razorpay' &&
    Boolean(razorpayPaymentId) &&
    (paymentStatus === 'paid' || paymentStatus === 'partially_refunded') &&
    refundableAmount > 0 &&
    !hasProcessing;

  const selectedAmount = refundType === 'full' ? refundableAmount : Number(amountInput);

  function openForm() {
    requestId.current = crypto.randomUUID();
    setRefundType('full');
    setAmountInput(refundableAmount.toFixed(2));
    setReason('');
    setFormError(null);
    setConfirming(false);
    setIsFormOpen(true);
  }

  function handlePrepareConfirm(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!Number.isFinite(selectedAmount) || selectedAmount <= 0) {
      setFormError('Enter a valid refund amount.');
      return;
    }
    if (selectedAmount > refundableAmount) {
      setFormError(
        `Amount cannot exceed the refundable balance of ${formatPrice(refundableAmount)}.`
      );
      return;
    }
    setConfirming(true);
  }

  async function executeRefund() {
    if (inFlight.current) return;
    setFormError(null);
    inFlight.current = true;
    setIsSubmitting(true);

    try {
      const response = await fetch(`/api/admin/orders/${orderId}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: selectedAmount,
          requestId: requestId.current,
          reason: reason.trim() || undefined,
        }),
      });

      const json = await response.json().catch(() => null);

      if (!response.ok) {
        setFormError(json?.error?.message ?? 'Could not process the refund. Please try again.');
        setConfirming(false);
        setIsSubmitting(false);
        router.refresh();
        return;
      }

      if (json?.status === 'failed') {
        setFormError(
          'The payment provider declined the refund. Refresh the order before starting another attempt.'
        );
        setConfirming(false);
        setIsSubmitting(false);
        router.refresh();
        return;
      }

      setIsFormOpen(false);
      setConfirming(false);
      setIsSubmitting(false);
      router.refresh();
    } catch {
      setFormError(
        'Could not reach the server. Do not start a new refund — refresh to check the current status.'
      );
      setConfirming(false);
      setIsSubmitting(false);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-lg text-maroon">Refunds</h2>

        {!isFormOpen && (
          <button
            type="button"
            onClick={openForm}
            disabled={!canRefund}
            className="rounded-md border border-maroon px-3 py-1.5 text-xs font-medium text-maroon transition-colors hover:bg-maroon hover:text-ivory disabled:cursor-not-allowed disabled:border-charcoal/20 disabled:text-ink-muted disabled:hover:bg-transparent"
          >
            Issue Refund
          </button>
        )}
      </div>

      {hasUnresolved && (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
          One or more refunds require reconciliation in the Razorpay dashboard (uncertain outcome,
          out-of-order event, or externally initiated refund). Avoid starting duplicate refunds
          until verified.
        </div>
      )}

      {!canRefund && !isFormOpen && (
        <p className="mt-2 text-xs text-ink-muted">
          {paymentProvider !== 'razorpay'
            ? 'This order was not paid via Razorpay.'
            : hasProcessing
              ? 'A refund is currently processing. Wait for confirmation before issuing another.'
              : paymentStatus !== 'paid' && paymentStatus !== 'partially_refunded'
                ? 'Only paid orders can be refunded.'
                : 'This order has already been fully refunded.'}
        </p>
      )}

      {isFormOpen && (
        <form
          onSubmit={handlePrepareConfirm}
          className="mt-4 space-y-4 border-t border-charcoal/10 pt-4"
        >
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="refund-type"
                checked={refundType === 'full'}
                disabled={confirming || isSubmitting}
                onChange={() => setRefundType('full')}
              />
              Full refund ({formatPrice(refundableAmount)})
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="refund-type"
                checked={refundType === 'partial'}
                disabled={confirming || isSubmitting}
                onChange={() => setRefundType('partial')}
              />
              Partial refund
            </label>
          </div>

          {refundType === 'partial' && (
            <TextField
              label="Amount"
              type="number"
              min="0.01"
              max={refundableAmount}
              step="0.01"
              disabled={confirming || isSubmitting}
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              hint={`Up to ${formatPrice(refundableAmount)} available to refund (order total ${formatPrice(orderTotal)}).`}
            />
          )}

          <TextareaField
            label="Reason (optional)"
            value={reason}
            disabled={confirming || isSubmitting}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer requested cancellation, damaged item…"
          />

          {formError && <p className="text-xs text-red-700">{formError}</p>}

          {confirming ? (
            <div className="space-y-3 rounded-md border border-maroon/30 bg-cream/60 p-3">
              <p className="text-xs leading-5 text-charcoal">
                Confirm refund of <strong>{formatPrice(selectedAmount)}</strong> via Razorpay? This
                action cannot be undone.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={executeRefund}
                  disabled={isSubmitting}
                  className="rounded-md bg-maroon px-4 py-2 text-xs font-medium text-ivory transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isSubmitting ? 'Processing…' : 'Yes, Issue Refund'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  disabled={isSubmitting}
                  className="rounded-md border border-charcoal/15 px-4 py-2 text-xs font-medium text-ink-soft transition-colors hover:bg-charcoal/5"
                >
                  Back
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={isSubmitting}
                className="rounded-md bg-maroon px-4 py-2 text-xs font-medium text-ivory transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Review Refund
              </button>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                disabled={isSubmitting}
                className="rounded-md border border-charcoal/15 px-4 py-2 text-xs font-medium text-ink-soft transition-colors hover:bg-charcoal/5"
              >
                Cancel
              </button>
            </div>
          )}
        </form>
      )}

      {refunds.length > 0 && (
        <div className="mt-4 space-y-3 border-t border-charcoal/10 pt-4">
          {refunds.map((refund) => {
            const badge = getRefundDisplay(refund);
            return (
              <div
                key={refund.id}
                className="flex flex-wrap items-start justify-between gap-2 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-charcoal">
                    {formatPrice(refund.amount)}
                    {refund.source === 'external' && (
                      <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-amber-900">
                        External
                      </span>
                    )}
                    {refund.reason && <span className="text-ink-muted"> — {refund.reason}</span>}
                  </p>
                  <p className="mt-0.5 break-all text-xs text-ink-muted">
                    {formatDate(refund.processedAt ?? refund.createdAt, 'long')}
                    {refund.razorpayRefundId && <> · {refund.razorpayRefundId}</>}
                    {refund.providerStatus && <> · Provider: {refund.providerStatus}</>}
                  </p>
                  {refund.errorMessage &&
                    (refund.status === 'failed' ||
                      refund.reconciliationStatus === 'needs_reconciliation' ||
                      refund.reconciliationStatus === 'external_mismatch') && (
                      <p className="mt-0.5 text-xs text-red-700">{refund.errorMessage}</p>
                    )}
                </div>

                <span
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.1em] ${badge.className}`}
                >
                  {badge.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
