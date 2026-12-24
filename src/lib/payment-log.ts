/* ============================================
   EIFA COUTURE — Privacy-Safe Payment Logger
   ============================================
   Emits single-line structured JSON logs for payment, webhook, refund,
   and dispute events while redacting secrets, signatures, emails, phone
   numbers, addresses, and raw payloads.
   ============================================ */

export type PaymentLogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_KEY_PATTERN =
  /(secret|signature|token|password|authorization|cookie|email|phone|mobile|address|card|pan|cvv|vpa|upi_id|rawbody|raw_body|payload|notes)/i;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PATTERN = /\b(?:\+?\d[\d\s-]{8,14}\d)\b/g;

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;

  if (typeof value === 'string') {
    const redacted = value
      .replace(EMAIL_PATTERN, '[redacted-email]')
      .replace(PHONE_PATTERN, '[redacted-phone]');
    return redacted.length > 240 ? `${redacted.slice(0, 240)}…` : redacted;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => sanitizeLogValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = sanitizeLogValue(entry, depth + 1);
      }
    }
    return out;
  }

  return '[unserializable]';
}

export function shortRef(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function logPaymentEvent(
  level: PaymentLogLevel,
  event: string,
  fields: Record<string, unknown> = {}
): void {
  const entry = {
    ts: new Date().toISOString(),
    scope: 'payment',
    level,
    event,
    ...(sanitizeLogValue(fields) as Record<string, unknown>),
  };

  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}
