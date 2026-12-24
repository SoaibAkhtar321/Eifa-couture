import { requireAdmin } from '@/lib/admin/auth';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import OrderStatusUpdate from '@/components/admin/orders/OrderStatusUpdate';
import OrderTimeline from '@/components/admin/orders/OrderTimeline';
import RefundPanel from '@/components/admin/orders/RefundPanel';
import ReturnsPanel from '@/components/admin/orders/ReturnsPanel';
import ShippingPanel from '@/components/admin/orders/ShippingPanel';
import { getOrderById, getOrderStatusHistory } from '@/lib/admin/orders';
import { getOrderReturns } from '@/lib/admin/returns';
import { formatDate, formatPrice } from '@/lib/utils';

export const metadata = { title: 'Order detail' };

interface OrderDetailPageProps {
  params: Promise<{ id: string }>;
}

const ATTEMPT_BADGE: Record<string, string> = {
  captured: 'bg-green-100 text-green-800',
  authorized: 'bg-gold/15 text-maroon-dark',
  created: 'bg-beige text-ink-soft',
  failed: 'bg-red-100 text-red-800',
  refunded: 'bg-charcoal/10 text-charcoal',
};

const DISPUTE_BADGE: Record<string, string> = {
  open: 'bg-amber-100 text-amber-900',
  under_review: 'bg-gold/20 text-maroon-dark',
  action_required: 'bg-red-100 text-red-800',
  won: 'bg-green-100 text-green-800',
  lost: 'bg-red-100 text-red-800',
  closed: 'bg-charcoal/10 text-charcoal',
};

export default async function AdminOrderDetailPage({ params }: OrderDetailPageProps) {
  await requireAdmin();
  const { id } = await params;
  const [{ data: order, error }, { data: history }, { data: returns }] = await Promise.all([
    getOrderById(id),
    getOrderStatusHistory(id),
    getOrderReturns(id),
  ]);

  if (error) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center text-sm text-red-700">
        {error}
      </div>
    );
  }
  if (!order) {
    notFound();
  }

  const hasStuckPreparation =
    order.paymentProvider === 'razorpay' &&
    order.paymentStatus === 'pending' &&
    Boolean(order.paymentCreationClaimedAt) &&
    !order.paymentProviderRef;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/admin/orders" className="text-sm text-ink-muted hover:text-maroon">
            ← Orders
          </Link>
          <h1 className="font-heading text-3xl text-maroon mt-1">{order.orderNumber}</h1>
          <p className="text-ink-muted mt-1">Placed {formatDate(order.placedAt, 'long')}</p>
        </div>
        <OrderStatusUpdate orderId={order.id} currentStatus={order.status} />
      </div>

      {order.needsStockReview && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <strong className="font-medium">Stock review required:</strong> A payment arrived after
          reserved inventory could no longer cover this order. Verify the refund and stock levels
          before taking further action.
        </div>
      )}

      {hasStuckPreparation && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <strong className="font-medium">Payment preparation incomplete:</strong> An order
          preparation attempt started on{' '}
          {formatDate(order.paymentCreationClaimedAt!, 'long')} without storing a gateway order
          reference. Check Razorpay before clearing or replacing it.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-6">
          <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
            <h2 className="font-heading text-lg text-maroon mb-4">Items</h2>
            <div className="divide-y divide-charcoal/5">
              {order.items.map((item) => (
                <div key={item.id} className="flex items-center gap-4 py-3">
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-md bg-beige/60">
                    {item.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.imageUrl} alt={item.name} className="h-full w-full object-cover" />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-charcoal">{item.name}</p>
                    <p className="text-xs text-ink-muted">
                      {item.size} · {item.colorName} · Qty {item.quantity}
                    </p>
                  </div>
                  <p className="shrink-0 text-charcoal">
                    {formatPrice(item.unitPrice * item.quantity)}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-1.5 border-t border-charcoal/10 pt-4 text-sm">
              <div className="flex justify-between text-ink-soft">
                <span>Subtotal</span>
                <span>{formatPrice(order.subtotal)}</span>
              </div>
              {order.discount > 0 && (
                <div className="flex justify-between text-ink-soft">
                  <span>Discount</span>
                  <span>-{formatPrice(order.discount)}</span>
                </div>
              )}
              <div className="flex justify-between text-ink-soft">
                <span>Shipping</span>
                <span>{formatPrice(order.shippingFee)}</span>
              </div>
              <div className="flex justify-between font-medium text-charcoal pt-1.5 border-t border-charcoal/10">
                <span>Total</span>
                <span>{formatPrice(order.total)}</span>
              </div>
            </div>
          </section>

          {order.paymentAttempts.length > 0 && (
            <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
              <h2 className="font-heading text-lg text-maroon mb-4">Payment Attempts</h2>
              <div className="divide-y divide-charcoal/5">
                {order.paymentAttempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-medium text-charcoal">
                        {attempt.razorpayPaymentId}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {formatPrice(attempt.amountPaise / 100)} ·{' '}
                        {attempt.paymentMethod ? attempt.paymentMethod.replace(/_/g, ' ') : 'method unknown'} ·{' '}
                        via {attempt.source} · {formatDate(attempt.lastEventAt, 'long')}
                      </p>
                      {(attempt.errorCode || attempt.errorReason) && (
                        <p className="mt-0.5 text-xs text-red-700">
                          {[attempt.errorCode, attempt.errorReason].filter(Boolean).join(' — ')}
                        </p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.1em] ${
                        ATTEMPT_BADGE[attempt.status] ?? 'bg-beige text-charcoal'
                      }`}
                    >
                      {attempt.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {order.disputes.length > 0 && (
            <section className="rounded-lg border border-amber-300 bg-amber-50/40 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-heading text-lg text-maroon">Disputes (Read-only)</h2>
                <Link href="/admin/payments" className="text-xs text-maroon underline">
                  Open Reconciliation
                </Link>
              </div>
              <p className="mb-4 text-xs text-ink-soft">
                Dispute records are read-only inside Eifa Couture. Respond to disputes and submit
                evidence directly in the Razorpay Dashboard.
              </p>
              <div className="space-y-4">
                {order.disputes.map((dispute) => (
                  <div
                    key={dispute.id}
                    className="rounded-md border border-charcoal/10 bg-ivory p-4 text-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="break-all font-medium text-charcoal">
                          {dispute.razorpayDisputeId}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          Amount: {formatPrice(dispute.amountPaise / 100)} ({dispute.currency})
                          {dispute.phase ? ` · Phase: ${dispute.phase}` : ''}
                          {dispute.reasonCode ? ` · Reason: ${dispute.reasonCode}` : ''}
                        </p>
                        {dispute.respondBy && (
                          <p className="mt-1 text-xs font-medium text-red-700">
                            Respond by: {formatDate(dispute.respondBy, 'long')}
                          </p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.1em] ${
                          DISPUTE_BADGE[dispute.status] ?? 'bg-beige text-charcoal'
                        }`}
                      >
                        {dispute.status.replace(/_/g, ' ')}
                      </span>
                    </div>

                    {dispute.amountMismatch && dispute.discrepancyNote && (
                      <p className="mt-2 rounded bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
                        Discrepancy: {dispute.discrepancyNote}
                      </p>
                    )}

                    {dispute.events.length > 0 && (
                      <div className="mt-3 space-y-1 border-t border-charcoal/10 pt-2.5 text-xs text-ink-muted">
                        {dispute.events.map((ev) => (
                          <p key={ev.id}>
                            <span className="text-charcoal">{ev.eventType}</span> —{' '}
                            {ev.summary ?? ev.newStatus.replace(/_/g, ' ')} (
                            {formatDate(ev.createdAt, 'long')})
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <ShippingPanel orderId={order.id} />

          <ReturnsPanel returns={returns} />

          <OrderTimeline
            status={order.status}
            placedAt={order.placedAt}
            updatedAt={order.updatedAt}
            history={history}
          />
        </div>

        <div className="space-y-6">
          <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
            <h2 className="font-heading text-lg text-maroon mb-3">Customer</h2>
            <p className="text-sm text-charcoal">{order.shippingAddress.fullName}</p>
            <p className="text-sm text-ink-soft">{order.shippingAddress.phone}</p>
            {order.shippingAddress.email && (
              <p className="text-sm text-ink-soft">{order.shippingAddress.email}</p>
            )}
          </section>

          <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
            <h2 className="font-heading text-lg text-maroon mb-3">Shipping address</h2>
            <p className="text-sm text-ink-soft leading-relaxed">
              {order.shippingAddress.addressLine1}
              {order.shippingAddress.addressLine2 ? `, ${order.shippingAddress.addressLine2}` : ''}
              <br />
              {order.shippingAddress.city}, {order.shippingAddress.state}{' '}
              {order.shippingAddress.pincode}
            </p>
          </section>

          <section className="rounded-lg border border-charcoal/10 bg-ivory p-5">
            <h2 className="font-heading text-lg text-maroon mb-3">Payment</h2>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Method</span>
                <span className="capitalize text-charcoal">{order.paymentProvider}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-muted">Status</span>
                <span className="capitalize text-charcoal">
                  {order.paymentStatus.replace(/_/g, ' ')}
                </span>
              </div>
              {order.paymentProviderRef && (
                <div className="flex justify-between gap-2">
                  <span className="text-ink-muted">Order Ref</span>
                  <span className="break-all text-right text-charcoal">
                    {order.paymentProviderRef}
                  </span>
                </div>
              )}
              {order.razorpayPaymentId && (
                <div className="flex justify-between gap-2">
                  <span className="text-ink-muted">Payment ID</span>
                  <span className="break-all text-right text-charcoal">
                    {order.razorpayPaymentId}
                  </span>
                </div>
              )}
            </div>
          </section>

          <RefundPanel
            orderId={order.id}
            orderTotal={order.total}
            paymentStatus={order.paymentStatus}
            paymentProvider={order.paymentProvider}
            razorpayPaymentId={order.razorpayPaymentId}
            refundableAmount={order.refundableAmount}
            refunds={order.refunds}
          />
        </div>
      </div>
    </div>
  );
}