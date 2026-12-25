import 'server-only';

/* ============================================
   EIFA COUTURE — Razorpay Server Helpers
   ============================================
   Thin wrapper around the `razorpay` npm SDK plus the two signature
   verification schemes Razorpay uses:

     1. Checkout callback signature (order_id|payment_id, HMAC with
        key_secret) — verifies the payload the browser hands back to
        our /verify route after Checkout.js completes.
     2. Webhook signature (raw request body, HMAC with a SEPARATE
        webhook_secret configured in the Razorpay dashboard) — verifies
        server-to-server webhook deliveries.

   Official Razorpay Refund API idempotency uses the header
   `X-Refund-Idempotency` (alphanumeric, `-`, `_`, min 10 chars).
   Retries with the same key and identical body return the original
   refund; mismatched bodies return 400; concurrent same-key requests
   return 409 Conflict.
   ============================================ */

import crypto from 'crypto';
import Razorpay from 'razorpay';
import { z } from 'zod';

const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const REFUND_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_-]{10,255}$/;
const REFUND_REQUEST_TIMEOUT_MS = 15_000;

export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;

export const DISPUTE_WEBHOOK_EVENTS = [
  'payment.dispute.created',
  'payment.dispute.under_review',
  'payment.dispute.action_required',
  'payment.dispute.won',
  'payment.dispute.lost',
  'payment.dispute.closed',
] as const;

export const SUPPORTED_WEBHOOK_EVENTS = [
  'payment.authorized',
  'payment.captured',
  'payment.failed',
  'order.paid',
  'refund.created',
  'refund.processed',
  'refund.failed',
  ...DISPUTE_WEBHOOK_EVENTS,
] as const;

// Razorpay sends `notes: []` when a resource has no notes.
const NotesSchema = z
  .preprocess((v) => (Array.isArray(v) || v === null ? {} : v), z.record(z.string(), z.unknown()))
  .optional();

export const RazorpayWebhookSchema = z.object({
  event: z.string().min(1).max(100),
  created_at: z.number().int().optional(),
  payload: z
    .object({
      payment: z
        .object({
          entity: z
            .object({
              id: z.string().min(1).max(128),
              order_id: z.string().min(1).max(128).nullable(),
              status: z.string().min(1).max(64),
              amount: z.number().int().nonnegative(),
              currency: z.string().min(1).max(10),
              notes: NotesSchema,
              method: z.string().max(40).nullable().optional(),
              card: z.object({ type: z.string().max(40).optional() }).nullable().optional(),
              error_code: z.string().max(80).nullable().optional(),
              error_reason: z.string().max(120).nullable().optional(),
              error_description: z.string().max(2000).nullable().optional(),
            })
            .optional(),
        })
        .optional(),
      order: z
        .object({
          entity: z
            .object({
              id: z.string().min(1).max(128),
              amount: z.number().int().nonnegative(),
              amount_paid: z.number().int().nonnegative().optional(),
              currency: z.string().min(1).max(10),
              status: z.string().min(1).max(64),
            })
            .optional(),
        })
        .optional(),
      refund: z
        .object({
          entity: z
            .object({
              id: z.string().min(1).max(128),
              payment_id: z.string().min(1).max(128),
              amount: z.number().int().positive(),
              currency: z.string().min(1).max(10).optional(),
              notes: NotesSchema,
              status: z.string().min(1).max(64),
            })
            .optional(),
        })
        .optional(),
      dispute: z
        .object({
          entity: z
            .object({
              id: z.string().min(1).max(128),
              payment_id: z.string().min(1).max(128),
              amount: z.number().int().nonnegative(),
              currency: z.string().min(1).max(10).optional(),
              phase: z.string().max(60).nullable().optional(),
              reason_code: z.string().max(120).nullable().optional(),
              status: z.string().max(60).nullable().optional(),
              respond_by: z.union([z.number().int(), z.string()]).nullable().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .default({}),
});

export type RazorpayWebhookPayload = z.infer<typeof RazorpayWebhookSchema>;

function getCredentials() {
  const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  return { keyId, keySecret, webhookSecret };
}

function assertServerCredentials() {
  const { keyId, keySecret } = getCredentials();
  if (!keyId || !keySecret) {
    throw new Error(
      'Missing Razorpay server credentials. Ensure NEXT_PUBLIC_RAZORPAY_KEY_ID ' +
        'and RAZORPAY_KEY_SECRET are set (see .env.example).'
    );
  }
  return { keyId, keySecret };
}

let _instance: Razorpay | null = null;
let _instanceKey: string | null = null;

export function getRazorpayInstance(): Razorpay {
  const { keyId, keySecret } = assertServerCredentials();
  const cacheKey = `${keyId}:${keySecret.length}`;

  if (!_instance || _instanceKey !== cacheKey) {
    _instance = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
    _instanceKey = cacheKey;
  }

  return _instance;
}

export function isValidHexSignature(signature: string): boolean {
  return HEX_SHA256_PATTERN.test(signature);
}

export function isValidRefundIdempotencyKey(key: string): boolean {
  return REFUND_IDEMPOTENCY_PATTERN.test(key);
}

export function normalizeRazorpayMethod(entity: {
  method?: string | null;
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

export interface CreateRazorpayOrderParams {
  /** Amount in the smallest currency unit (paise for INR). */
  amountInPaise: number;
  /** Our internal order id — stored as Razorpay order `receipt` and `notes`. */
  internalOrderId: string;
  /** Our internal order number, for readability in the Razorpay dashboard. */
  orderNumber: string;
}

export interface RazorpayOrderResult {
  razorpayOrderId: string;
  amount: number;
  currency: string;
}

export async function createRazorpayOrder(
  params: CreateRazorpayOrderParams
): Promise<RazorpayOrderResult> {
  const instance = getRazorpayInstance();

  const order = await instance.orders.create({
    amount: Math.round(params.amountInPaise),
    currency: 'INR',
    receipt: params.internalOrderId,
    notes: {
      internal_order_id: params.internalOrderId,
      order_number: params.orderNumber,
    },
  });

  return {
    razorpayOrderId: order.id,
    amount: Number(order.amount),
    currency: order.currency,
  };
}

/**
 * Verifies the signature Razorpay Checkout.js hands back to the browser.
 * Formula per Razorpay docs: HMAC-SHA256(razorpay_order_id|razorpay_payment_id, key_secret).
 */
export function verifyCheckoutSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): boolean {
  const { keySecret } = assertServerCredentials();
  if (!isValidHexSignature(params.razorpaySignature)) return false;

  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${params.razorpayOrderId}|${params.razorpayPaymentId}`)
    .digest('hex');

  return safeCompare(expected, params.razorpaySignature.toLowerCase());
}

/**
 * Verifies the `X-Razorpay-Signature` header on incoming webhook requests
 * against the exact raw request body string.
 */
export function verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const { webhookSecret } = getCredentials();
  if (!webhookSecret) {
    throw new Error(
      'Missing RAZORPAY_WEBHOOK_SECRET. Set it from the same value configured ' +
        'in the Razorpay dashboard under Settings → Webhooks (see .env.example).'
    );
  }

  if (!isValidHexSignature(signatureHeader)) return false;

  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return safeCompare(expected, signatureHeader.toLowerCase());
}

export type RazorpayRefundErrorKind = 'definite_failure' | 'conflict' | 'ambiguous';

export class RazorpayRefundError extends Error {
  readonly kind: RazorpayRefundErrorKind;
  readonly httpStatus: number | null;
  readonly providerCode: string | null;

  constructor(params: {
    message: string;
    kind: RazorpayRefundErrorKind;
    httpStatus?: number | null;
    providerCode?: string | null;
  }) {
    super(params.message);
    this.name = 'RazorpayRefundError';
    this.kind = params.kind;
    this.httpStatus = params.httpStatus ?? null;
    this.providerCode = params.providerCode ?? null;
  }
}

export interface CreateRazorpayRefundParams {
  razorpayPaymentId: string;
  amountInPaise: number;
  /** Sent as official `X-Refund-Idempotency` header (min 10 chars, `[A-Za-z0-9_-]`). */
  idempotencyKey: string;
  notes?: Record<string, string>;
}

export interface RazorpayRefundResult {
  razorpayRefundId: string;
  status: string;
  amount: number;
}

interface RazorpayRefundApiResponse {
  id: string;
  status: string;
  amount: number;
}

interface RazorpayApiErrorBody {
  error?: { description?: string; code?: string };
}

/**
 * Creates a refund for a captured payment via Razorpay REST API using
 * the official `X-Refund-Idempotency` header and a 15-second timeout.
 *
 * Classifies failures into:
 *   - `definite_failure` (400/401/403/404/422): safe to mark refund failed
 *   - `conflict` (409): concurrent duplicate request — flag for reconciliation
 *   - `ambiguous` (timeout/network/429/5xx): outcome unknown — keep processing & flag
 */
export async function createRazorpayRefund(
  params: CreateRazorpayRefundParams
): Promise<RazorpayRefundResult> {
  const { keyId, keySecret } = assertServerCredentials();

  if (!isValidRefundIdempotencyKey(params.idempotencyKey)) {
    throw new RazorpayRefundError({
      message: 'Invalid refund idempotency key format.',
      kind: 'definite_failure',
    });
  }

  const amountInPaise = Math.round(params.amountInPaise);
  if (!Number.isSafeInteger(amountInPaise) || amountInPaise <= 0) {
    throw new RazorpayRefundError({
      message: 'Invalid refund amount.',
      kind: 'definite_failure',
    });
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

  let response: Response;
  try {
    response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.razorpayPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          'X-Refund-Idempotency': params.idempotencyKey,
        },
        body: JSON.stringify({
          amount: amountInPaise,
          speed: 'normal',
          notes: params.notes ?? {},
        }),
        signal: AbortSignal.timeout(REFUND_REQUEST_TIMEOUT_MS),
      }
    );
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    throw new RazorpayRefundError({
      message: isTimeout
        ? 'Refund request timed out waiting for payment provider.'
        : 'Network error communicating with payment provider.',
      kind: 'ambiguous',
    });
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as RazorpayApiErrorBody | null;
    const message =
      body?.error?.description ?? `Razorpay refund request failed (${response.status}).`;
    const providerCode = body?.error?.code ?? null;

    const kind: RazorpayRefundErrorKind =
      response.status === 409
        ? 'conflict'
        : response.status >= 400 && response.status < 500 && response.status !== 429
          ? 'definite_failure'
          : 'ambiguous';

    throw new RazorpayRefundError({
      message,
      kind,
      httpStatus: response.status,
      providerCode,
    });
  }

  let refund: RazorpayRefundApiResponse;
  try {
    refund = (await response.json()) as RazorpayRefundApiResponse;
  } catch {
    throw new RazorpayRefundError({
      message: 'Malformed response from payment provider.',
      kind: 'ambiguous',
      httpStatus: response.status,
    });
  }

  if (!refund?.id || !Number.isFinite(Number(refund.amount))) {
    throw new RazorpayRefundError({
      message: 'Incomplete refund response from payment provider.',
      kind: 'ambiguous',
      httpStatus: response.status,
    });
  }

  return {
    razorpayRefundId: refund.id,
    status: String(refund.status ?? 'pending'),
    amount: Number(refund.amount),
  };
}

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}