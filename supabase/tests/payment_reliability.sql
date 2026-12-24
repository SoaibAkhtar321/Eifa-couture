-- ============================================================
-- EIFA COUTURE — Payment Reliability, Webhook & Dispute SQL Tests
-- Isolated in-memory PGlite fixture tests only (zero live data).
-- ============================================================

do $$
declare
  v_admin_id uuid := gen_random_uuid();
  v_cust_id uuid := gen_random_uuid();
  v_other_id uuid := gen_random_uuid();
  v_order_id uuid;
  v_order2_id uuid;
  v_order3_id uuid;
  v_res jsonb;
  v_dispute_id uuid;
  v_refund_id uuid;
  v_report jsonb;
  v_cnt integer;
  v_denied boolean;
begin
  -- Seed minimal users/profiles
  insert into auth.users(id, email) values
    (v_admin_id, 'admin-paytest@example.invalid'),
    (v_cust_id, 'cust-paytest@example.invalid'),
    (v_other_id, 'other-paytest@example.invalid');

  insert into profiles(id, display_name, role, is_active) values
    (v_admin_id, 'Pay Test Admin', 'admin', true),
    (v_cust_id, 'Pay Test Customer', 'customer', true),
    (v_other_id, 'Other Customer', 'customer', true)
  on conflict (id) do update set role = excluded.role, is_active = excluded.is_active;

  -- Seed orders for payment/refund/dispute/reconciliation fixtures
  insert into orders(
    order_number, user_id, status, payment_status, payment_provider,
    payment_provider_ref, razorpay_payment_id, subtotal, discount, shipping_fee, total,
    shipping_address, placed_at
  ) values (
    'EIFA-PAYTEST-1', v_cust_id, 'confirmed', 'paid', 'razorpay',
    'order_test_1', 'pay_test_1', 2500.00, 0, 0, 2500.00,
    '{"full_name":"Test","phone":"9999999999","address_line1":"1 St","city":"Lucknow","state":"UP","pincode":"226001"}'::jsonb,
    now() - interval '2 hours'
  ) returning id into v_order_id;

  insert into orders(
    order_number, user_id, status, payment_status, payment_provider,
    payment_creation_claimed_at, subtotal, discount, shipping_fee, total,
    shipping_address, placed_at
  ) values (
    'EIFA-PAYTEST-2', v_cust_id, 'pending', 'pending', 'razorpay',
    now() - interval '2 hours', 1500.00, 0, 0, 1500.00,
    '{"full_name":"Test","phone":"9999999999","address_line1":"1 St","city":"Lucknow","state":"UP","pincode":"226001"}'::jsonb,
    now() - interval '2 hours'
  ) returning id into v_order2_id;

  insert into orders(
    order_number, user_id, status, payment_status, payment_provider,
    payment_provider_ref, razorpay_payment_id, subtotal, discount, shipping_fee, total,
    shipping_address, placed_at
  ) values (
    'EIFA-PAYTEST-3', v_cust_id, 'cancelled', 'paid', 'razorpay',
    'order_test_3', 'pay_test_3', 1800.00, 0, 0, 1800.00,
    '{"full_name":"Test","phone":"9999999999","address_line1":"1 St","city":"Lucknow","state":"UP","pincode":"226001"}'::jsonb,
    now() - interval '2 hours'
  ) returning id into v_order3_id;

  -- 1. Webhook deduplication, conflict detection, failure retry, crash recovery
  v_res := claim_webhook_event('razorpay', 'evt_test_1', 'payment.captured', 'hash_aaa', 300);
  if v_res->>'action' <> 'process' or (v_res->>'attempt_count')::int <> 1 then
    raise exception 'expected fresh claim process, got %', v_res;
  end if;

  -- Active in-progress event should return in_progress
  v_res := claim_webhook_event('razorpay', 'evt_test_1', 'payment.captured', 'hash_aaa', 300);
  if v_res->>'action' <> 'in_progress' then
    raise exception 'expected in_progress, got %', v_res;
  end if;

  -- Different payload hash for same event_id must conflict
  v_res := claim_webhook_event('razorpay', 'evt_test_1', 'payment.captured', 'hash_tampered', 300);
  if v_res->>'action' <> 'conflict' then
    raise exception 'expected conflict, got %', v_res;
  end if;

  -- Mark processed -> duplicate delivery must skip
  perform complete_webhook_event('evt_test_1', 'razorpay', 'processed', null, v_order_id, 'pay_test_1', null, null);
  v_res := claim_webhook_event('razorpay', 'evt_test_1', 'payment.captured', 'hash_aaa', 300);
  if v_res->>'action' <> 'skip' then
    raise exception 'expected skip after processed, got %', v_res;
  end if;

  -- Failed event must allow retry
  perform claim_webhook_event('razorpay', 'evt_test_fail', 'payment.captured', 'hash_bbb', 300);
  perform complete_webhook_event('evt_test_fail', 'razorpay', 'failed', 'transient_db_err', v_order_id, null, null, null);
  v_res := claim_webhook_event('razorpay', 'evt_test_fail', 'payment.captured', 'hash_bbb', 300);
  if v_res->>'action' <> 'process' or (v_res->>'attempt_count')::int <> 2 then
    raise exception 'expected retry process with attempt_count=2, got %', v_res;
  end if;
  perform complete_webhook_event('evt_test_fail', 'razorpay', 'failed', 'still_failing', v_order_id, null, null, null);

  -- Stale processing event (simulated worker crash) must be recovered
  perform claim_webhook_event('razorpay', 'evt_test_stale', 'payment.captured', 'hash_ccc', 300);
  update payment_webhook_events set processing_started_at = now() - interval '10 minutes' where event_id = 'evt_test_stale';
  v_res := claim_webhook_event('razorpay', 'evt_test_stale', 'payment.captured', 'hash_ccc', 300);
  if v_res->>'action' <> 'process' or (v_res->>'recovered')::boolean is not true then
    raise exception 'expected stale recovery, got %', v_res;
  end if;

  -- 2. Monotonic payment_attempts tracking
  v_res := record_payment_attempt(v_order_id, 'order_test_1', 'pay_attempt_a', 'failed', 250000, 'INR', 'card', 'BAD_REQUEST', 'card_declined', 'Declined', 'webhook');
  if v_res->>'status' <> 'failed' then
    raise exception 'expected failed attempt, got %', v_res;
  end if;

  v_res := record_payment_attempt(v_order_id, 'order_test_1', 'pay_attempt_b', 'captured', 250000, 'INR', 'upi', null, null, null, 'verify');
  if v_res->>'status' <> 'captured' then
    raise exception 'expected captured attempt, got %', v_res;
  end if;

  -- Out-of-order failure must NOT regress captured attempt
  v_res := record_payment_attempt(v_order_id, 'order_test_1', 'pay_attempt_b', 'failed', 250000, 'INR', 'upi', 'ERR', 'late_fail', 'Late fail', 'webhook');
  if v_res->>'status' <> 'captured' then
    raise exception 'captured attempt must not regress, got %', v_res;
  end if;

  -- Add a second captured attempt to verify duplicate capture detection
  perform record_payment_attempt(v_order_id, 'order_test_1', 'pay_attempt_dup', 'captured', 250000, 'INR', 'upi', null, null, null, 'webhook');

  -- 3. External refund detection & over-refund discrepancy
  v_res := record_external_refund('pay_test_1', 'rfnd_ext_1', 300000, 'processed', 'refund.processed');
  if (v_res->>'matched')::boolean is not true or (v_res->>'over_refunded')::boolean is not true then
    raise exception 'expected matched over-refunded external refund, got %', v_res;
  end if;
  v_refund_id := (v_res->>'refund_id')::uuid;

  -- Out-of-order refund.failed after processed must NOT regress status
  v_res := record_external_refund('pay_test_1', 'rfnd_ext_1', 300000, 'failed', 'refund.failed');
  if v_res->>'status' <> 'processed' or v_res->>'reconciliation_status' <> 'needs_reconciliation' then
    raise exception 'expected processed refund flagged needs_reconciliation, got %', v_res;
  end if;

  -- 4. Dispute lifecycle, terminal monotonicity, mismatch flags, append-only events
  v_res := upsert_payment_dispute('disp_test_1', 'pay_test_1', 'payment.dispute.created', 'evt_d1', 250000, 'INR', 'chargeback', 'fraud', now() + interval '7 days');
  if v_res->>'status' <> 'open' or (v_res->>'amount_mismatch')::boolean is not false then
    raise exception 'expected open matched dispute, got %', v_res;
  end if;
  v_dispute_id := (v_res->>'dispute_id')::uuid;

  perform upsert_payment_dispute('disp_test_1', 'pay_test_1', 'payment.dispute.action_required', 'evt_d2', 250000, 'INR', 'chargeback', 'fraud', now() + interval '5 days');
  perform upsert_payment_dispute('disp_test_1', 'pay_test_1', 'payment.dispute.won', 'evt_d3', 250000, 'INR', 'chargeback', 'fraud', null);

  -- Out-of-order under_review after won must NOT regress
  v_res := upsert_payment_dispute('disp_test_1', 'pay_test_1', 'payment.dispute.under_review', 'evt_d4', 250000, 'INR', 'chargeback', 'fraud', null);
  if v_res->>'status' <> 'won' then
    raise exception 'won dispute must not regress, got %', v_res;
  end if;

  -- Conflicting lost after won must flag discrepancy
  v_res := upsert_payment_dispute('disp_test_1', 'pay_test_1', 'payment.dispute.lost', 'evt_d5', 250000, 'INR', 'chargeback', 'fraud', null);
  if v_res->>'status' <> 'won' or (v_res->>'amount_mismatch')::boolean is not true then
    raise exception 'conflicting lost after won must keep won and flag discrepancy, got %', v_res;
  end if;

  -- Amount mismatch on unmatched payment
  v_res := upsert_payment_dispute('disp_test_unmatched', 'pay_nonexistent', 'payment.dispute.created', 'evt_d6', 9900, 'USD', 'retrieval', 'unrecognized', now() + interval '3 days');
  if (v_res->>'amount_mismatch')::boolean is not true then
    raise exception 'unmatched/USD dispute must flag mismatch, got %', v_res;
  end if;

  -- Append-only trigger must block UPDATE on payment_dispute_events
  v_denied := false;
  begin
    update payment_dispute_events set summary = 'tampered' where dispute_id = v_dispute_id;
  exception when others then
    v_denied := true;
  end;
  if not v_denied then
    raise exception 'payment_dispute_events must block UPDATE';
  end if;

  -- 5. Reconciliation report counts
  v_report := get_payment_reconciliation_report(30);
  if ((v_report->'summary'->>'stuckPendingPreparations')::int < 1)
     or ((v_report->'summary'->>'unresolvedRefunds')::int < 1)
     or ((v_report->'summary'->>'failedOrStuckWebhooks')::int < 1)
     or ((v_report->'summary'->>'paymentDiscrepancies')::int < 1)
     or ((v_report->'summary'->>'duplicatePaymentAttempts')::int < 1)
     or ((v_report->'summary'->>'openDisputes')::int < 1) then
    raise exception 'reconciliation report missing expected diagnostics: %', v_report->'summary';
  end if;

  -- 6. Verify admin CAN read disputes, customer/other CANNOT
  perform set_config('request.jwt.claim.sub', v_admin_id::text, true);
  set local role authenticated;
  select count(*) into v_cnt from payment_disputes;
  if v_cnt < 2 then
    raise exception 'admin should read disputes, saw %', v_cnt;
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub', v_cust_id::text, true);
  set local role authenticated;
  select count(*) into v_cnt from payment_disputes;
  if v_cnt <> 0 then
    raise exception 'customer must NOT read disputes, saw %', v_cnt;
  end if;
  select count(*) into v_cnt from payment_dispute_events;
  if v_cnt <> 0 then
    raise exception 'customer must NOT read dispute events, saw %', v_cnt;
  end if;

  -- Customer must NOT read payment_webhook_events
  v_denied := false;
  begin
    perform 1 from payment_webhook_events limit 1;
  exception when insufficient_privilege then
    v_denied := true;
  end;
  if not v_denied then
    raise exception 'customer must be denied select on payment_webhook_events';
  end if;

  -- Customer must NOT execute service_role RPCs
  v_denied := false;
  begin
    perform claim_webhook_event('razorpay', 'evt_x', 'payment.captured', 'hash_x', 300);
  exception when insufficient_privilege then
    v_denied := true;
  end;
  if not v_denied then
    raise exception 'customer must be denied claim_webhook_event';
  end if;

  v_denied := false;
  begin
    perform upsert_payment_dispute('disp_x', 'pay_x', 'payment.dispute.created', 'evt_dx', 100, 'INR');
  exception when insufficient_privilege then
    v_denied := true;
  end;
  if not v_denied then
    raise exception 'customer must be denied upsert_payment_dispute';
  end if;

  v_denied := false;
  begin
    perform get_payment_reconciliation_report(30);
  exception when insufficient_privilege then
    v_denied := true;
  end;
  if not v_denied then
    raise exception 'customer must be denied get_payment_reconciliation_report';
  end if;

  -- Other customer must NOT see v_cust_id's payment_attempts
  reset role;
  perform set_config('request.jwt.claim.sub', v_other_id::text, true);
  set local role authenticated;
  select count(*) into v_cnt from payment_attempts where order_id = v_order_id;
  if v_cnt <> 0 then
    raise exception 'unrelated customer must NOT read another customer payment_attempts, saw %', v_cnt;
  end if;

  -- Owner CAN read their own payment_attempts
  reset role;
  perform set_config('request.jwt.claim.sub', v_cust_id::text, true);
  set local role authenticated;
  select count(*) into v_cnt from payment_attempts where order_id = v_order_id;
  if v_cnt < 1 then
    raise exception 'order owner should read own payment_attempts, saw %', v_cnt;
  end if;
  reset role;

  raise exception 'ROLLBACK_AFTER_PASS';
exception when others then
  if sqlerrm <> 'ROLLBACK_AFTER_PASS' then
    raise;
  end if;
end;
$$;
