import crypto from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';

import { logPaymentEvent } from '@/lib/payment-log';
import { runPaymentSync } from '@/lib/payment-sync';

/** For a scheduler. Disabled unless CRON_SECRET (32+ characters) is set. */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) {
    return NextResponse.json({ error: { message: 'Not configured.' } }, { status: 503 });
  }
  const digest = (v: string) => crypto.createHash('sha256').update(v).digest();
  const given = request.headers.get('authorization') ?? '';
  if (!crypto.timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: { message: 'Unauthorized.' } }, { status: 401 });
  }
  try {
    return NextResponse.json({ summary: await runPaymentSync() });
  } catch {
    logPaymentEvent('error', 'scheduled_sync_failed');
    return NextResponse.json({ error: { message: 'Sync failed.' } }, { status: 500 });
  }
}
