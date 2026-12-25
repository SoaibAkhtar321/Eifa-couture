'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Without `refundId`: full Razorpay check. With it: release that stuck refund. */
export default function PaymentSyncButton({ refundId }: { refundId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/reconciliation/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(refundId ? { releaseRefundId: refundId } : {}),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) setMessage(json?.error?.message ?? 'Check failed. Try again.');
      else if (json?.summary) {
        const s = json.summary;
        setMessage(
          `Checked ${s.ordersChecked} orders and ${s.refundsChecked} refunds. ` +
            `Recovered ${s.paymentsRecovered}, settled ${s.refundsSettled}, errors ${s.errors}.`
        );
      } else if (json?.outcome === 'released') setMessage('Released. A new refund can be issued.');
      else if (json?.outcome === 'exists_at_provider')
        setMessage('Razorpay has this refund. Run "Check with Razorpay".');
      else setMessage('Can be released only 60 minutes after it was started.');
      router.refresh();
    } catch {
      setMessage('Could not reach the server.');
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={run}
        disabled={busy}
        className="rounded-md border border-maroon px-3 py-1.5 text-xs font-medium text-maroon transition-colors hover:bg-maroon hover:text-ivory disabled:opacity-60"
      >
        {busy ? 'Checking…' : refundId ? 'Release' : 'Check with Razorpay'}
      </button>
      {message && <p role="status" className="max-w-xs text-xs text-ink-muted">{message}</p>}
    </div>
  );
}
