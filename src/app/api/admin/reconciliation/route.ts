/* ============================================
   EIFA COUTURE — Admin Payment Reconciliation API (Read-only)
   ============================================
   GET /api/admin/reconciliation?staleMinutes=30
   Returns privacy-safe diagnostic counts and bounded issue lists for
   admin review. Never mutates financial records or calls Razorpay.
   ============================================ */

import { NextResponse, type NextRequest } from 'next/server';

import { getPaymentReconciliationReport } from '@/lib/payment-reconciliation';
import { createClient } from '@/lib/supabase/server';
import type { UserRole } from '@/types/database';

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: { message: 'Not authenticated.' } }, { status: 401 });
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .eq('is_active', true)
    .is('deleted_at', null)
    .single();

  const role = (profile as { role: UserRole } | null)?.role;
  if (profileError || !profile || (role !== 'admin' && role !== 'superadmin')) {
    return NextResponse.json({ error: { message: 'Admin access required.' } }, { status: 403 });
  }

  const rawMinutes = Number(request.nextUrl.searchParams.get('staleMinutes') ?? '30');
  const staleMinutes = Number.isFinite(rawMinutes) ? rawMinutes : 30;

  const { data, error } = await getPaymentReconciliationReport(staleMinutes);
  if (error || !data) {
    return NextResponse.json(
      { error: { message: error ?? 'Could not load reconciliation report.' } },
      { status: 500 }
    );
  }

  return NextResponse.json(data);
}
