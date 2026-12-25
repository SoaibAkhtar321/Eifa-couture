import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createHarness } from './helpers/harness.mjs';

test('payment behaviour against real handlers', async (t) => {
  const h = await createHarness();
  const webhook = await h.load('src/app/api/webhooks/razorpay/route.ts');
  const createOrder = await h.load('src/app/api/payments/razorpay/create-order/route.ts');
  const sync = await h.load('src/lib/payment-sync.ts');
  const cron = await h.load('src/app/api/internal/reconcile/route.ts');
  console.log = console.info = console.warn = console.error = () => {};

  let events = 0;
  const send = async (event, payload, { eventId = `evt_${++events}`, signature } = {}) => {
    const raw = JSON.stringify({ event, payload });
    const res = await webhook.POST(new Request('http://test', {
      method: 'POST', body: raw,
      headers: {
        'x-razorpay-event-id': eventId,
        'x-razorpay-signature':
          signature ?? crypto.createHmac('sha256', 'mock_webhook_secret').update(raw).digest('hex'),
      },
    }));
    return { status: res.status, body: await res.json() };
  };
  const payment = (order, id, extra = {}) => ({
    payment: { entity: { id, order_id: order.payment_provider_ref, status: 'captured', amount: 100000, currency: 'INR', method: 'upi', notes: [], ...extra } },
  });
  const refund = (id, paymentId, status, amount = 40000, notes = []) => ({
    refund: { entity: { id, payment_id: paymentId, status, amount, notes } },
  });
  const paidOrder = (pid) => h.addOrder({ status: 'confirmed', payment_status: 'paid', razorpay_payment_id: pid });
  const get = async (table, id) => (await h.rows(`select * from ${table} where id=$1`, [id]))[0];
  const start = async (order, amount, key) =>
    (await h.db.rpc('initiate_refund', { p_order_id: order.id, p_amount: amount, p_reason: 't', p_idempotency_key: key, p_initiated_by: null }));

  await t.test('captured webhook with empty notes array settles the order', async () => {
    const order = await h.addOrder();
    assert.equal((await send('payment.captured', payment(order, 'pay_n'))).status, 200);
    assert.equal((await get('orders', order.id)).payment_status, 'paid');
  });

  await t.test('bad signature is rejected and changes nothing', async () => {
    const order = await h.addOrder();
    const res = await send('payment.captured', payment(order, 'pay_bad'), { signature: 'a'.repeat(64) });
    assert.equal(res.status, 400);
    assert.equal((await get('orders', order.id)).payment_status, 'pending');
  });

  await t.test('wrong amount never settles', async () => {
    const order = await h.addOrder();
    assert.equal((await send('payment.captured', payment(order, 'pay_low', { amount: 100 }))).status, 400);
    assert.equal((await get('orders', order.id)).payment_status, 'pending');
  });

  await t.test('failed-then-processed refund counts against the balance and is flagged', async () => {
    const order = await paidOrder('pay_r');
    const id = (await start(order, 400, 'key-reversal-1')).data.refund_id;
    await send('refund.failed', refund('rfnd_r', 'pay_r', 'failed', 40000, { refund_id: id }));
    await send('refund.processed', refund('rfnd_r', 'pay_r', 'processed', 40000, { refund_id: id }));
    const row = await get('refunds', id);
    assert.equal(row.status, 'processed');
    assert.equal(row.reconciliation_status, 'needs_reconciliation');
    assert.equal((await get('orders', order.id)).payment_status, 'partially_refunded');
    assert.match((await start(order, 1000, 'key-reversal-2')).error.message, /exceeds/);
  });

  await t.test('second capture and its refund are acknowledged and reported', async () => {
    const order = await h.addOrder();
    await send('payment.captured', payment(order, 'pay_d1'));
    assert.equal((await send('payment.captured', payment(order, 'pay_d2'))).status, 200);
    assert.equal((await send('refund.processed', refund('rfnd_d2', 'pay_d2', 'processed', 100000))).status, 200);
    const after = await get('orders', order.id);
    assert.equal(after.razorpay_payment_id, 'pay_d1');
    assert.equal(after.payment_status, 'paid');
    const [attempt] = await h.rows(`select status from payment_attempts where razorpay_payment_id='pay_d2'`);
    assert.equal(attempt.status, 'refunded');
    const [note] = await h.rows(`select count(*)::int n from notifications where order_id=$1 and title='Duplicate payment captured'`, [order.id]);
    assert.equal(note.n, 1);
  });

  await t.test('external refund warning survives refund.processed', async () => {
    await paidOrder('pay_x');
    await send('refund.created', refund('rfnd_x', 'pay_x', 'pending', 10000));
    await send('refund.processed', refund('rfnd_x', 'pay_x', 'processed', 10000));
    const [row] = await h.rows(`select status, reconciliation_status from refunds where razorpay_refund_id='rfnd_x'`);
    assert.deepEqual(row, { status: 'processed', reconciliation_status: 'external_mismatch' });
  });

  await t.test('unmapped payment is retried, then acknowledged with an alert', async () => {
    const payload = payment({ payment_provider_ref: 'order_unknown' }, 'pay_unknown');
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await send('payment.captured', payload, { eventId: 'evt_unmapped' })).status);
    assert.deepEqual(codes, [503, 503, 503, 503, 200]);
    const [note] = await h.rows(`select count(*)::int n from notifications where title='Unmatched Razorpay payment'`);
    assert.equal(note.n, 1);
    const [event] = await h.rows(`select status from payment_webhook_events where event_id='evt_unmapped'`);
    assert.equal(event.status, 'failed');
  });

  await t.test('disputes do not move backwards', async () => {
    await paidOrder('pay_s');
    const dispute = (id) => ({ dispute: { entity: { id, payment_id: 'pay_s', amount: 100000, currency: 'INR' } } });
    await send('payment.dispute.lost', dispute('disp_1'));
    await send('payment.dispute.closed', dispute('disp_1'));
    await send('payment.dispute.action_required', dispute('disp_2'));
    await send('payment.dispute.created', dispute('disp_2'));
    const list = await h.rows('select status from payment_disputes order by razorpay_dispute_id');
    assert.deepEqual(list.map((d) => d.status), ['lost', 'action_required']);
  });

  await t.test('payment on a cancelled order replies first and refunds afterwards', async () => {
    const order = await h.addOrder({ status: 'cancelled', payment_status: 'failed', stock_settled_at: new Date().toISOString() });
    h.state.after.length = 0;
    assert.equal((await send('payment.captured', payment(order, 'pay_c'))).status, 200);
    assert.equal(h.state.after.length, 1);
    assert.equal((await h.rows('select 1 from refunds where order_id=$1', [order.id])).length, 0);
  });

  await t.test('a stale preparation claim can be retried', async () => {
    const order = await h.addOrder({ payment_provider_ref: null, payment_creation_claimed_at: new Date(Date.now() - 3 * 60_000).toISOString() });
    h.state.razorpay.orders = { create: async (o) => ({ id: 'order_retry', amount: o.amount, currency: 'INR' }) };
    const res = await createOrder.POST(new Request('http://test', { method: 'POST', body: JSON.stringify({ orderId: order.id }) }));
    assert.equal(res.status, 200);
    assert.equal((await get('orders', order.id)).payment_provider_ref, 'order_retry');
  });

  await t.test('sync recovers a missed webhook and settles a stuck refund', async () => {
    await h.pg.exec(`update orders set payment_status='failed' where payment_status='pending'; update refunds set status='failed' where status='processing'`);
    await h.pg.exec(`update orders set placed_at = now() - interval '30 days'`);
    const missed = await h.addOrder();
    const stuck = await paidOrder('pay_q');
    const id = (await start(stuck, 1000, 'key-sync-0001')).data.refund_id;
    await h.pg.query(`update refunds set created_at = now() - interval '10 minutes' where id=$1`, [id]);
    h.state.razorpay.orders = { fetchPayments: async (ref) => ({ items: [{ id: 'pay_missed', order_id: ref, status: 'captured', currency: 'INR', amount: 100000, method: 'upi' }] }) };
    h.state.razorpay.payments = { fetchMultipleRefund: async () => ({ items: [{ id: 'rfnd_q', status: 'processed', amount: 100000, notes: { refund_id: id } }] }) };
    const summary = await sync.runPaymentSync();
    assert.equal(summary.errors, 0);
    assert.equal(summary.paymentsRecovered, 1);
    assert.equal(summary.refundsSettled, 1);
    assert.equal((await get('orders', missed.id)).payment_status, 'paid');
    assert.equal((await get('orders', stuck.id)).payment_status, 'refunded');
  });

  await t.test('stuck refund is released only when old and unknown to Razorpay', async () => {
    const order = await paidOrder('pay_z');
    const id = (await start(order, 1000, 'key-release-01')).data.refund_id;
    h.state.razorpay.payments = { fetchMultipleRefund: async () => ({ items: [] }) };
    assert.equal((await sync.releaseUnsentRefund(id)).outcome, 'not_eligible');
    await h.pg.query(`update refunds set created_at = now() - interval '2 hours' where id=$1`, [id]);
    h.state.razorpay.payments = { fetchMultipleRefund: async () => { throw new Error('gateway down'); } };
    await assert.rejects(sync.releaseUnsentRefund(id));
    assert.equal((await get('refunds', id)).status, 'processing');
    h.state.razorpay.payments = { fetchMultipleRefund: async () => ({ items: [] }) };
    assert.equal((await sync.releaseUnsentRefund(id)).outcome, 'released');
    assert.equal((await start(order, 1000, 'key-release-02')).error, null);
  });

  await t.test('sync retries an interrupted automatic refund', async () => {
    const order = await h.addOrder({ status: 'cancelled', payment_status: 'paid', razorpay_payment_id: 'pay_int' });
    await h.pg.exec('alter table orders disable trigger user');
    await h.pg.query(`update orders set updated_at = now() - interval '10 minutes' where id=$1`, [order.id]);
    await h.pg.exec('alter table orders enable trigger user');
    h.state.razorpay.orders = { fetchPayments: async () => ({ items: [] }) };
    h.state.razorpay.payments = { fetchMultipleRefund: async () => ({ items: [] }) };
    // The refund call is blocked in tests, so the outcome is recorded as uncertain.
    await sync.runPaymentSync();
    await sync.runPaymentSync();
    const list = await h.rows('select status, reconciliation_status from refunds where order_id=$1', [order.id]);
    assert.deepEqual(list, [{ status: 'processing', reconciliation_status: 'needs_reconciliation' }]);
  });

  await t.test('sync records a partial refund made while webhooks were missed', async () => {
    const order = await h.addOrder();
    h.state.razorpay.orders = { fetchPayments: async (ref) => ({ items: ref === order.payment_provider_ref
      ? [{ id: 'pay_part', order_id: ref, status: 'captured', currency: 'INR', amount: 100000, amount_refunded: 25000 }] : [] }) };
    h.state.razorpay.payments = { fetchMultipleRefund: async (id) => ({ items: id === 'pay_part'
      ? [{ id: 'rfnd_part', status: 'processed', amount: 25000 }] : [] }) };
    await h.pg.query('update orders set payment_synced_at = now() where id <> $1', [order.id]);
    await sync.runPaymentSync();
    assert.equal((await get('orders', order.id)).payment_status, 'partially_refunded');
  });

  await t.test('old failed orders do not block releasing expired reservations', async () => {
    for (let i = 0; i < 6; i += 1) await h.addOrder({ payment_status: 'failed', status: 'cancelled' });
    const expired = await h.addOrder({ placed_at: new Date(Date.now() - 45 * 60_000).toISOString() });
    await h.pg.query(`update orders set payment_synced_at = now() - interval '1 day' where id<>$1`, [expired.id]);
    h.state.razorpay.orders = { fetchPayments: async () => ({ items: [] }) };
    h.state.razorpay.payments = { fetchMultipleRefund: async () => ({ items: [] }) };
    await h.pg.query('update orders set payment_synced_at = null where id=$1', [expired.id]);
    await sync.runPaymentSync();
    assert.equal((await get('orders', expired.id)).status, 'cancelled');
  });

  await t.test('scheduler endpoint is closed without the secret', async () => {
    const call = (auth) => cron.POST(new Request('http://test', { method: 'POST', headers: auth ? { authorization: auth } : {} }));
    delete process.env.CRON_SECRET;
    assert.equal((await call()).status, 503);
    process.env.CRON_SECRET = 'x'.repeat(40);
    assert.equal((await call('Bearer wrong')).status, 401);
  });
});
