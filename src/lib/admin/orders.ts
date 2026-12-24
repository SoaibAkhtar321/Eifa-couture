/* ============================================
   EIFA COUTURE — Admin Order Data Access (server reads)
   ============================================
   Server-only: imports the server Supabase client (next/headers), so
   this file must only be imported from Server Components.
   ============================================ */

import { createClient as createServerClient } from '@/lib/supabase/server';
import type {
  DbOrder,
  DbOrderItem,
  DbOrderStatusHistory,
  DbPaymentAttempt,
  DbPaymentDispute,
  DbPaymentDisputeEvent,
  DbRefund,
} from '@/types/database';
import type {
  OrderDetail,
  OrderHistoryEntry,
  OrderListFilters,
  OrderListResult,
  OrderListRow,
  PaymentAttemptRecord,
  PaymentDisputeRecord,
  RefundRecord,
} from './orders-types';

export * from './orders-types';

const SORT_COLUMNS: Record<
  NonNullable<OrderListFilters['sort']>,
  { column: string; ascending: boolean }
> = {
  newest: { column: 'placed_at', ascending: false },
  oldest: { column: 'placed_at', ascending: true },
  total_desc: { column: 'total', ascending: false },
  total_asc: { column: 'total', ascending: true },
};

export async function listOrders(filters: OrderListFilters = {}): Promise<{
  data: OrderListResult | null;
  error: string | null;
}> {
  const supabase = await createServerClient();

  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? 20;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const sort = SORT_COLUMNS[filters.sort ?? 'newest'];

  let query = supabase
    .from('orders')
    .select(
      'id, order_number, status, payment_status, payment_provider, total, placed_at, shipping_address, order_items ( quantity )',
      { count: 'exact' }
    );

  if (filters.search) {
    const term = filters.search.trim();
    query = query.or(
      `order_number.ilike.%${term}%,shipping_address->>full_name.ilike.%${term}%,shipping_address->>email.ilike.%${term}%,shipping_address->>phone.ilike.%${term}%`
    );
  }
  if (filters.status) {
    query = query.eq('status', filters.status);
  }
  if (filters.paymentStatus) {
    query = query.eq('payment_status', filters.paymentStatus);
  }
  if (filters.dateFrom) {
    query = query.gte('placed_at', filters.dateFrom);
  }
  if (filters.dateTo) {
    query = query.lt('placed_at', `${filters.dateTo}T23:59:59.999`);
  }

  query = query.order(sort.column, { ascending: sort.ascending }).range(from, to);

  const { data, error, count } = await query;

  if (error) {
    return { data: null, error: error.message };
  }

  type RawRow = Pick<
    DbOrder,
    | 'id'
    | 'order_number'
    | 'status'
    | 'payment_status'
    | 'payment_provider'
    | 'total'
    | 'placed_at'
    | 'shipping_address'
  > & {
    order_items: { quantity: number }[];
  };

  const rows: OrderListRow[] = ((data ?? []) as unknown as RawRow[]).map((row) => {
    const address = row.shipping_address as {
      full_name?: string;
      phone?: string;
      email?: string;
    } | null;

    return {
      id: row.id,
      orderNumber: row.order_number,
      status: row.status,
      paymentStatus: row.payment_status,
      paymentMethod: row.payment_provider,
      total: Number(row.total),
      placedAt: row.placed_at,
      customerName: address?.full_name ?? '—',
      customerEmail: address?.email ?? '—',
      customerPhone: address?.phone ?? '—',
      itemCount: row.order_items.reduce((sum, item) => sum + item.quantity, 0),
    };
  });

  return {
    data: { rows, totalCount: count ?? 0, page, pageSize },
    error: null,
  };
}

export async function getOrderById(orderId: string): Promise<{
  data: OrderDetail | null;
  error: string | null;
}> {
  const supabase = await createServerClient();

  const { data, error } = await supabase
    .from('orders')
    .select(
      `
      id, order_number, status, payment_status, payment_provider, payment_provider_ref,
      razorpay_payment_id, needs_stock_review, payment_creation_claimed_at,
      subtotal, discount, shipping_fee, total, tracking_number,
      shipping_provider, invoice_url, shipping_address, placed_at, updated_at,
      order_items ( id, name, image_url, size, color_name, quantity, unit_price )
    `
    )
    .eq('id', orderId)
    .maybeSingle();

  if (error) {
    return { data: null, error: error.message };
  }
  if (!data) {
    return { data: null, error: null };
  }

  type Row = DbOrder & {
    order_items: DbOrderItem[];
    payment_creation_claimed_at?: string | null;
  };
  const row = data as unknown as Row;
  const address = row.shipping_address as Record<string, unknown>;

  const [{ data: refundRows }, { data: attemptRows }, { data: disputeRows }] = await Promise.all([
    supabase
      .from('refunds')
      .select(
        'id, amount, status, reason, razorpay_refund_id, error_message, reconciliation_status, source, provider_status, created_at, processed_at'
      )
      .eq('order_id', orderId)
      .order('created_at', { ascending: false }),
    supabase
      .from('payment_attempts')
      .select(
        'id, razorpay_payment_id, razorpay_order_id, status, amount_paise, currency, payment_method, error_code, error_reason, source, last_event_at'
      )
      .eq('order_id', orderId)
      .order('last_event_at', { ascending: false }),
    supabase
      .from('payment_disputes')
      .select(
        'id, razorpay_dispute_id, razorpay_payment_id, status, phase, reason_code, amount_paise, currency, respond_by, amount_mismatch, discrepancy_note, last_provider_event, updated_at'
      )
      .eq('order_id', orderId)
      .order('updated_at', { ascending: false }),
  ]);

  const refunds: RefundRecord[] = ((refundRows ?? []) as unknown as DbRefund[]).map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    status: r.status,
    reason: r.reason,
    razorpayRefundId: r.razorpay_refund_id,
    errorMessage: r.error_message,
    reconciliationStatus: r.reconciliation_status ?? 'none',
    source: r.source ?? 'app',
    providerStatus: r.provider_status ?? null,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  }));

  const paymentAttempts: PaymentAttemptRecord[] = (
    (attemptRows ?? []) as unknown as DbPaymentAttempt[]
  ).map((a) => ({
    id: a.id,
    razorpayPaymentId: a.razorpay_payment_id,
    razorpayOrderId: a.razorpay_order_id,
    status: a.status,
    amountPaise: Number(a.amount_paise),
    currency: a.currency,
    paymentMethod: a.payment_method,
    errorCode: a.error_code,
    errorReason: a.error_reason,
    source: a.source,
    lastEventAt: a.last_event_at,
  }));

  const disputeIds = ((disputeRows ?? []) as unknown as DbPaymentDispute[]).map((d) => d.id);
  const eventsByDispute = new Map<string, PaymentDisputeRecord['events']>();
  if (disputeIds.length > 0) {
    const { data: disputeEventRows } = await supabase
      .from('payment_dispute_events')
      .select('id, dispute_id, event_type, previous_status, new_status, summary, created_at')
      .in('dispute_id', disputeIds)
      .order('created_at', { ascending: false });

    for (const ev of (disputeEventRows ?? []) as unknown as DbPaymentDisputeEvent[]) {
      const list = eventsByDispute.get(ev.dispute_id) ?? [];
      list.push({
        id: ev.id,
        eventType: ev.event_type,
        previousStatus: ev.previous_status,
        newStatus: ev.new_status,
        summary: ev.summary,
        createdAt: ev.created_at,
      });
      eventsByDispute.set(ev.dispute_id, list);
    }
  }

  const disputes: PaymentDisputeRecord[] = (
    (disputeRows ?? []) as unknown as DbPaymentDispute[]
  ).map((d) => ({
    id: d.id,
    razorpayDisputeId: d.razorpay_dispute_id,
    razorpayPaymentId: d.razorpay_payment_id,
    status: d.status,
    phase: d.phase,
    reasonCode: d.reason_code,
    amountPaise: Number(d.amount_paise),
    currency: d.currency,
    respondBy: d.respond_by,
    amountMismatch: Boolean(d.amount_mismatch),
    discrepancyNote: d.discrepancy_note,
    lastProviderEvent: d.last_provider_event,
    updatedAt: d.updated_at,
    events: eventsByDispute.get(d.id) ?? [],
  }));

  const committedRefundTotal = refunds
    .filter((r) => r.status === 'processing' || r.status === 'processed')
    .reduce((sum, r) => sum + r.amount, 0);

  const refundableAmount =
    row.payment_status === 'paid' || row.payment_status === 'partially_refunded'
      ? Math.max(Number(row.total) - committedRefundTotal, 0)
      : 0;

  return {
    data: {
      id: row.id,
      orderNumber: row.order_number,
      status: row.status,
      paymentStatus: row.payment_status,
      paymentProvider: row.payment_provider,
      paymentProviderRef: row.payment_provider_ref,
      razorpayPaymentId: row.razorpay_payment_id,
      needsStockReview: Boolean(row.needs_stock_review),
      paymentCreationClaimedAt: row.payment_creation_claimed_at ?? null,
      subtotal: Number(row.subtotal),
      discount: Number(row.discount),
      shippingFee: Number(row.shipping_fee),
      total: Number(row.total),
      trackingNumber: row.tracking_number,
      shippingProvider: row.shipping_provider,
      invoiceUrl: row.invoice_url,
      placedAt: row.placed_at,
      updatedAt: row.updated_at,
      shippingAddress: {
        fullName: (address.full_name as string) ?? '',
        phone: (address.phone as string) ?? '',
        email: (address.email as string | undefined) ?? null,
        addressLine1: (address.address_line1 as string) ?? '',
        addressLine2: (address.address_line2 as string | null) ?? null,
        city: (address.city as string) ?? '',
        state: (address.state as string) ?? '',
        pincode: (address.pincode as string) ?? '',
      },
      items: row.order_items.map((item) => ({
        id: item.id,
        name: item.name,
        imageUrl: item.image_url,
        size: item.size,
        colorName: item.color_name,
        quantity: item.quantity,
        unitPrice: Number(item.unit_price),
      })),
      refunds,
      paymentAttempts,
      disputes,
      refundableAmount,
    },
    error: null,
  };
}

export async function getOrderStatusHistory(orderId: string): Promise<{
  data: OrderHistoryEntry[];
  error: string | null;
}> {
  const supabase = await createServerClient();

  const { data, error } = await supabase
    .from('order_status_history')
    .select(
      'id, event_type, previous_status, new_status, actor_type, actor_id, notes, created_at, profiles ( display_name )'
    )
    .eq('order_id', orderId)
    .order('created_at', { ascending: true });

  if (error || !data) {
    return { data: [], error: error?.message ?? null };
  }

  type Row = Pick<
    DbOrderStatusHistory,
    | 'id'
    | 'event_type'
    | 'previous_status'
    | 'new_status'
    | 'actor_type'
    | 'actor_id'
    | 'notes'
    | 'created_at'
  > & {
    profiles: { display_name: string } | { display_name: string }[] | null;
  };

  const entries: OrderHistoryEntry[] = (data as unknown as Row[]).map((row) => {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;

    return {
      id: row.id,
      eventType: row.event_type,
      previousStatus: row.previous_status,
      newStatus: row.new_status,
      actorType: row.actor_type,
      actorName: profile?.display_name ?? null,
      notes: row.notes,
      createdAt: row.created_at,
    };
  });

  return { data: entries, error: null };
}