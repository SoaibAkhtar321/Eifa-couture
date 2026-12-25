import Link from 'next/link';

import PaymentSyncButton from '@/components/admin/orders/PaymentSyncButton';
import { requireAdmin } from '@/lib/admin/auth';
import { getPaymentReconciliationReport } from '@/lib/payment-reconciliation';
import { formatDate, formatPrice } from '@/lib/utils';

export const metadata = { title: 'Payments & Disputes' };

export default async function AdminPaymentsPage() {
  await requireAdmin();
  const { data: report, error } = await getPaymentReconciliationReport(30);

  if (error || !report) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="font-heading text-3xl text-maroon">Payments &amp; Disputes</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Read-only reconciliation diagnostics for orders, refunds, webhooks, and disputes.
          </p>
        </div>
        <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-700">
          {error ?? 'Could not load payment diagnostics.'}
        </div>
      </div>
    );
  }

  const cards = [
    { label: 'Open Disputes', value: report.summary.openDisputes, tone: report.summary.openDisputes > 0 },
    { label: 'Unresolved Refunds', value: report.summary.unresolvedRefunds, tone: report.summary.unresolvedRefunds > 0 },
    { label: 'Failed / Stuck Webhooks', value: report.summary.failedOrStuckWebhooks, tone: report.summary.failedOrStuckWebhooks > 0 },
    { label: 'Discrepancies', value: report.summary.paymentDiscrepancies, tone: report.summary.paymentDiscrepancies > 0 },
    { label: 'Stuck Preparations', value: report.summary.stuckPendingPreparations, tone: report.summary.stuckPendingPreparations > 0 },
    { label: 'Stuck Pending Orders', value: report.summary.stuckPendingOrders, tone: report.summary.stuckPendingOrders > 0 },
    { label: 'Expired Reservations', value: report.summary.expiredReservations, tone: report.summary.expiredReservations > 0 },
    { label: 'Duplicate Captures', value: report.summary.duplicatePaymentAttempts, tone: report.summary.duplicatePaymentAttempts > 0 },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl text-maroon">Payments &amp; Disputes</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Read-only diagnostics (threshold: {report.staleThresholdMinutes} min). Updated{' '}
            {formatDate(report.generatedAt, 'long')}.
          </p>
        </div>
        <Link
          href="/admin/orders"
          className="rounded-md border border-maroon px-4 py-2 text-xs font-medium text-maroon hover:bg-maroon hover:text-ivory transition-colors"
        >
          View All Orders
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.label}
            className={`rounded-lg border p-4 ${
              card.tone
                ? 'border-amber-300 bg-amber-50'
                : 'border-charcoal/10 bg-ivory'
            }`}
          >
            <p className="text-[11px] uppercase tracking-[0.14em] text-ink-muted">{card.label}</p>
            <p
              className={`mt-2 font-heading text-3xl ${
                card.tone ? 'text-amber-900' : 'text-charcoal'
              }`}
            >
              {card.value}
            </p>
          </div>
        ))}
      </div>

      {/* Disputes (Read-only) */}
      <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
        <div className="mb-3">
          <h2 className="font-heading text-xl text-maroon">Open &amp; Flagged Disputes</h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Disputes are recorded for review only. Evidence submissions and merchant responses must
            be completed directly in the Razorpay Dashboard.
          </p>
        </div>
        {report.openDisputes.length === 0 ? (
          <p className="text-sm text-ink-muted">No open or mismatched disputes.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-charcoal/10 text-[11px] uppercase tracking-[0.12em] text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Dispute</th>
                  <th className="py-2 pr-3">Order</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Respond By</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-charcoal/5">
                {report.openDisputes.map((d) => (
                  <tr key={d.id}>
                    <td className="py-3 pr-3 font-medium text-charcoal">{d.razorpay_dispute_id}</td>
                    <td className="py-3 pr-3">
                      {d.order_id ? (
                        <Link href={`/admin/orders/${d.order_id}`} className="text-maroon underline">
                          {d.order_number ?? 'Order'}
                        </Link>
                      ) : (
                        <span className="text-ink-muted">Unmatched</span>
                      )}
                    </td>
                    <td className="py-3 pr-3 capitalize">{d.status.replace(/_/g, ' ')}</td>
                    <td className="py-3 pr-3">
                      {formatPrice(d.amount_paise / 100)} {d.currency}
                    </td>
                    <td className="py-3 pr-3 text-red-700">
                      {d.respond_by ? formatDate(d.respond_by, 'long') : '—'}
                    </td>
                    <td className="py-3 text-xs text-ink-muted">
                      {d.discrepancy_note ?? d.reason_code ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <PaymentSyncButton />

      {/* Unresolved & External Refunds */}
      <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
        <h2 className="font-heading text-xl text-maroon mb-3">Unresolved &amp; External Refunds</h2>
        {report.unresolvedRefunds.length === 0 ? (
          <p className="text-sm text-ink-muted">No unresolved or external refund discrepancies.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-charcoal/10 text-[11px] uppercase tracking-[0.12em] text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Order</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 pr-3">Flag</th>
                  <th className="py-2">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-charcoal/5">
                {report.unresolvedRefunds.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-3">
                      <Link href={`/admin/orders/${r.order_id}`} className="text-maroon underline">
                        {r.order_number}
                      </Link>
                    </td>
                    <td className="py-3 pr-3">{formatPrice(r.amount)}</td>
                    <td className="py-3 pr-3 capitalize">{r.status}</td>
                    <td className="py-3 pr-3 capitalize">{r.source}</td>
                    <td className="py-3 pr-3 text-amber-900">
                      {r.reconciliation_status.replace(/_/g, ' ')}
                    </td>
                    <td className="py-3 text-xs text-ink-muted">
                      {r.error_message ?? '—'}
                      {r.status === 'processing' && !r.razorpay_refund_id && (
                        <PaymentSyncButton refundId={r.id} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Financial Discrepancies */}
      <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
        <h2 className="font-heading text-xl text-maroon mb-3">Financial &amp; Stock Discrepancies</h2>
        {report.paymentDiscrepancies.length === 0 && report.duplicatePaymentAttempts.length === 0 ? (
          <p className="text-sm text-ink-muted">No financial discrepancies or duplicate captures found.</p>
        ) : (
          <div className="space-y-3 text-sm">
            {report.paymentDiscrepancies.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/60 p-3"
              >
                <div>
                  <Link href={`/admin/orders/${d.id}`} className="font-medium text-maroon underline">
                    {d.order_number}
                  </Link>
                  <p className="text-xs text-ink-muted">
                    Total {formatPrice(d.total)} · Refunded {formatPrice(d.refunded_total)} · Status{' '}
                    {d.status} / {d.payment_status}
                  </p>
                </div>
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] uppercase tracking-[0.1em] text-amber-900">
                  {(d.discrepancy_type ?? 'review').replace(/_/g, ' ')}
                </span>
              </div>
            ))}
            {report.duplicatePaymentAttempts.map((dup) => (
              <div
                key={dup.order_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3"
              >
                <Link href={`/admin/orders/${dup.order_id}`} className="font-medium text-red-900 underline">
                  {dup.order_number}
                </Link>
                <span className="text-xs text-red-800">
                  {dup.captured_attempt_count} captured payment attempts recorded
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Failed / Stuck Webhooks */}
      <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
        <h2 className="font-heading text-xl text-maroon mb-3">Failed or Stuck Webhooks</h2>
        {report.failedOrStuckWebhooks.length === 0 ? (
          <p className="text-sm text-ink-muted">All tracked webhook events completed cleanly.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-charcoal/10 text-[11px] uppercase tracking-[0.12em] text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Event</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Received</th>
                  <th className="py-2">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-charcoal/5">
                {report.failedOrStuckWebhooks.map((w) => (
                  <tr key={w.id}>
                    <td className="py-3 pr-3 font-medium text-charcoal">{w.event_type}</td>
                    <td className="py-3 pr-3 capitalize">{w.status}</td>
                    <td className="py-3 pr-3">{w.attempt_count}</td>
                    <td className="py-3 pr-3 text-xs text-ink-muted">
                      {formatDate(w.received_at, 'long')}
                    </td>
                    <td className="py-3 text-xs text-red-700">{w.last_error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Stuck Preparations, Pending Orders & Expired Reservations */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
          <h2 className="font-heading text-xl text-maroon mb-3">Stuck Payment Preparations</h2>
          {report.stuckPendingPreparations.length === 0 ? (
            <p className="text-sm text-ink-muted">No stuck payment preparation claims.</p>
          ) : (
            <div className="space-y-2 text-sm">
              {report.stuckPendingPreparations.map((o) => (
                <div key={o.id} className="flex justify-between gap-2 border-b border-charcoal/5 pb-2">
                  <Link href={`/admin/orders/${o.id}`} className="text-maroon underline">
                    {o.order_number}
                  </Link>
                  <span className="text-xs text-ink-muted">
                    {formatPrice(o.total)} · {formatDate(o.payment_creation_claimed_at, 'long')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
          <h2 className="font-heading text-xl text-maroon mb-3">Expired Reservations</h2>
          {report.expiredReservations.length === 0 ? (
            <p className="text-sm text-ink-muted">No expired unsettled reservations.</p>
          ) : (
            <div className="space-y-2 text-sm">
              {report.expiredReservations.map((o) => (
                <div key={o.id} className="flex justify-between gap-2 border-b border-charcoal/5 pb-2">
                  <Link href={`/admin/orders/${o.id}`} className="text-maroon underline">
                    {o.order_number}
                  </Link>
                  <span className="text-xs text-ink-muted">
                    {o.reserved_units} units · {formatDate(o.placed_at, 'long')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
