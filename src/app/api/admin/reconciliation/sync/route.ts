import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { logAdminAction } from '@/lib/admin/audit-log';
import { releaseUnsentRefund, runPaymentSync } from '@/lib/payment-sync';
import { rateLimit, rateLimitResponseHeaders, RATE_LIMITS } from '@/lib/rate-limit';
import { readBoundedJson } from '@/lib/request-body';
import { createClient } from '@/lib/supabase/server';
import type { UserRole } from '@/types/database';

const bodySchema = z.object({ releaseRefundId: z.string().uuid().optional() });
const fail = (status: number, message: string) => NextResponse.json({ error: { message } }, { status });

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return fail(401, 'Not authenticated.');

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .eq('is_active', true)
    .is('deleted_at', null)
    .single();
  const role = (profile as { role: UserRole } | null)?.role;
  if (role !== 'admin' && role !== 'superadmin') return fail(403, 'Admin access required.');

  const limit = await rateLimit(`admin-refund:${user.id}`, RATE_LIMITS.adminRefund);
  if (!limit.success) {
    return NextResponse.json(
      { error: { message: 'Too many requests. Please slow down.' } },
      { status: 429, headers: rateLimitResponseHeaders(limit.retryAfterSeconds!) }
    );
  }

  const parsed = bodySchema.safeParse(await readBoundedJson(request));
  if (!parsed.success) return fail(400, 'Invalid request body.');

  try {
    const { releaseRefundId } = parsed.data;
    if (!releaseRefundId) return NextResponse.json({ summary: await runPaymentSync() });

    const result = await releaseUnsentRefund(releaseRefundId);
    if (result.outcome === 'released') {
      await logAdminAction({
        action: 'refund',
        entityType: 'order',
        entityId: result.orderId,
        entityLabel: 'Stuck refund',
        detail: 'Released a refund that Razorpay has no record of',
        metadata: { refund_id: releaseRefundId },
      });
    }
    return NextResponse.json({ outcome: result.outcome });
  } catch {
    return fail(503, 'Could not check with Razorpay. Nothing was released. Try again shortly.');
  }
}
