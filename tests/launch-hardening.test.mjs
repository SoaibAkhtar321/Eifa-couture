import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { readBoundedText, readBoundedJson } from '../src/lib/request-body.ts';
import { getPublicSupabaseHostname } from '../src/lib/supabase/public-host.ts';

const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const orderSql = source('supabase/migrations/20261224190000_order_integrity.sql');
const paymentSql = source('supabase/migrations/20261224191000_payment_integrity.sql');
const abuseSql = source('supabase/migrations/20261224192000_abuse_storage_and_address_integrity.sql');

test('bounded body counts UTF-8 bytes, not characters', async () => {
  assert.equal(await readBoundedText(new Request('https://example.invalid',{method:'POST',body:'éé'}),4), 'éé');
  assert.equal(await readBoundedText(new Request('https://example.invalid',{method:'POST',body:'éé'}),3), null);
  assert.equal(await readBoundedText(new Request('https://example.invalid',{method:'POST',body:'x',headers:{'content-length':'100'}}),3), null);
});
test('bounded JSON rejects malformed and oversized data', async () => {
  assert.deepEqual(await readBoundedJson(new Request('https://example.invalid',{method:'POST',body:'{"ok":true}'})), {ok:true});
  assert.equal(await readBoundedJson(new Request('https://example.invalid',{method:'POST',body:'{' })), null);
  assert.equal(await readBoundedJson(new Request('https://example.invalid',{method:'POST',body:'{"ok":true}'}),6), null);
});
test('media host follows staging URL and rejects username, ports and non-HTTPS', () => {
  assert.equal(getPublicSupabaseHostname('https://stage.example.test'), 'stage.example.test');
  for (const value of ['http://stage.example.test','https://user@stage.example.test','https://stage.example.test:1234','not a url']) {
    assert.notEqual(getPublicSupabaseHostname(value),'stage.example.test');
  }
});
test('SQL source regression guards: order and inventory changes stay transactional', () => {
  assert.match(orderSql,/duplicate_variant/);
  assert.match(orderSql,/pg_advisory_xact_lock/);
  assert.match(orderSql,/where id = p_shipping_address_id and user_id = v_user_id/);
  assert.match(orderSql,/v_variant\.product_deleted_at is not null/);
  assert.match(orderSql,/revoke insert, update, delete on orders from anon, authenticated/);
  assert.match(orderSql,/admin_transition_order[\s\S]+for update/);
  assert.doesNotMatch(orderSql,/delete from cart_items/i);
});
test('payment source regression guards: claim before provider and capture before settlement', () => {
  const creation = source('src/app/api/payments/razorpay/create-order/route.ts');
  assert.ok(creation.indexOf(".is('payment_creation_claimed_at', null)") < creation.indexOf('await createRazorpayOrder('));
  assert.match(creation,/if \(claimError \|\| !claimed\) return pending\(\)/);
  const verify = source('src/app/api/payments/razorpay/verify/route.ts');
  assert.ok(verify.indexOf("payment.status !== 'captured'") < verify.indexOf("rpc('mark_order_paid'"));
  assert.match(paymentSql,/payment_id_conflict/);
  assert.match(paymentSql,/refund_already_processing/);
  const webhook = source('src/app/api/webhooks/razorpay/route.ts');
  assert.match(webhook,/if \(fetchError\) return NextResponse.json/);
  assert.match(webhook,/refundRow.razorpay_payment_id !== refundEntity.payment_id/);
});
test('sensitive endpoints use a shared production counter; migrations protect counter and uploads', () => {
  const rate = source('src/lib/rate-limit.ts');
  assert.match(rate,/rpc\('consume_api_rate_limit'/);
  assert.match(rate,/process.env.NODE_ENV !== 'production'/);
  assert.match(abuseSql,/revoke all on api_rate_windows from public, anon, authenticated/);
  assert.match(abuseSql,/product-images','product-images',true,5242880/);
});
