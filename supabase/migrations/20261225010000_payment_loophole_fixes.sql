-- ============================================================
-- EIFA COUTURE — Payment loophole fixes (additive)
-- Run AFTER 20261224200000_payment_reliability_and_disputes.sql
-- ============================================================
begin;

alter table orders add column if not exists payment_synced_at timestamptz;

-- A refund recorded as failed can later be reported processed. Money moved,
-- so it must count against the refundable balance and be flagged.
create or replace function finalize_refund(
  p_refund_id uuid,
  p_status text,
  p_razorpay_refund_id text default null,
  p_error_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund record;
  v_order record;
  v_processed_total numeric(10,2);
  v_new_payment_status payment_status;
  v_reversed boolean;
begin
  if p_status not in ('processed', 'failed') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  perform 1 from orders where id = (select order_id from refunds where id = p_refund_id) for update;
  select id, order_id, status, amount into v_refund from refunds where id = p_refund_id for update;
  if v_refund.id is null then
    raise exception 'refund_not_found' using errcode = 'P0002';
  end if;

  v_reversed := v_refund.status = 'failed' and p_status = 'processed';
  if v_refund.status <> 'processing' and not v_reversed then
    return jsonb_build_object('refund_id', v_refund.id, 'status', v_refund.status, 'already_processed', true);
  end if;

  select id, order_number, total, payment_status into v_order from orders where id = v_refund.order_id;

  if p_status = 'failed' then
    update refunds
      set status = 'failed',
          razorpay_refund_id = coalesce(p_razorpay_refund_id, razorpay_refund_id),
          error_message = p_error_message,
          processed_at = now()
      where id = p_refund_id;
    return jsonb_build_object('refund_id', v_refund.id, 'status', 'failed', 'already_processed', false);
  end if;

  if p_razorpay_refund_id is null or length(trim(p_razorpay_refund_id)) = 0 then
    raise exception 'missing_razorpay_refund_id' using errcode = '22023';
  end if;

  update refunds
    set status = 'processed', razorpay_refund_id = p_razorpay_refund_id, processed_at = now()
    where id = p_refund_id;

  select coalesce(sum(amount), 0) into v_processed_total
  from refunds where order_id = v_refund.order_id and status = 'processed';

  v_new_payment_status := case
    when v_processed_total >= v_order.total then 'refunded' else 'partially_refunded' end;
  update orders set payment_status = v_new_payment_status where id = v_refund.order_id;

  if v_reversed then
    update refunds
      set reconciliation_status = 'needs_reconciliation',
          error_message = case when v_processed_total > v_order.total
            then 'Over-refund: a refund marked failed was later processed. Check Razorpay now.'
            else 'A refund marked failed was later processed. Verify in Razorpay.' end,
          updated_at = now()
      where id = p_refund_id;
    perform notify_admins('Refund processed after being marked failed',
      format('Order %s: verify this refund in Razorpay.', v_order.order_number),
      '/admin/orders/' || v_order.id::text, v_order.id, 'refund-reversed:' || p_refund_id::text);
  end if;

  return jsonb_build_object(
    'refund_id', v_refund.id, 'status', 'processed', 'already_processed', false,
    'reversed', v_reversed, 'order_id', v_order.id, 'order_number', v_order.order_number,
    'payment_status', v_new_payment_status, 'total_refunded', v_processed_total
  );
end;
$$;
revoke all on function finalize_refund(uuid,text,text,text) from public, anon, authenticated;
grant execute on function finalize_refund(uuid,text,text,text) to service_role;

-- A second capture on an already-paid order: record it and alert admins.
create or replace function record_duplicate_capture(p_order_id uuid, p_razorpay_payment_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_number text;
begin
  select order_number into v_number from orders where id = p_order_id for update;
  if v_number is null then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  if exists (select 1 from order_status_history where order_id = p_order_id
             and event_type = 'duplicate_payment' and notes like '%' || p_razorpay_payment_id || '%') then
    return;
  end if;
  insert into order_status_history(order_id, event_type, actor_type, notes)
  values (p_order_id, 'duplicate_payment', 'system',
    format('Duplicate captured payment %s. Refund it in the Razorpay dashboard.', p_razorpay_payment_id));
  perform notify_admins('Duplicate payment captured',
    format('Order %s was charged twice (%s). Refund the extra payment in Razorpay.', v_number, p_razorpay_payment_id),
    '/admin/orders/' || p_order_id::text, p_order_id, 'duplicate-payment:' || p_razorpay_payment_id);
end;
$$;
revoke all on function record_duplicate_capture(uuid,text) from public, anon, authenticated;
grant execute on function record_duplicate_capture(uuid,text) to service_role;

-- Refund of a duplicate payment: it must not change the order's own refund balance.
create or replace function record_duplicate_refund(
  p_razorpay_payment_id text, p_razorpay_refund_id text, p_amount_paise integer, p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare a record;
begin
  select pa.order_id, pa.amount_paise into a
  from payment_attempts pa join orders o on o.id = pa.order_id
  where pa.razorpay_payment_id = p_razorpay_payment_id
    and o.razorpay_payment_id is not null
    and o.razorpay_payment_id <> p_razorpay_payment_id;
  if not found then return jsonb_build_object('matched', false); end if;

  if p_status = 'processed' and p_amount_paise >= a.amount_paise then
    update payment_attempts set status = 'refunded', updated_at = now()
    where razorpay_payment_id = p_razorpay_payment_id;
  end if;
  perform notify_admins('Duplicate payment refund update',
    format('Refund %s of duplicate payment %s is %s.', p_razorpay_refund_id, p_razorpay_payment_id, p_status),
    '/admin/orders/' || a.order_id::text, a.order_id,
    'duplicate-refund:' || p_razorpay_refund_id || ':' || p_status);
  return jsonb_build_object('matched', true, 'order_id', a.order_id);
end;
$$;
revoke all on function record_duplicate_refund(text,text,integer,text) from public, anon, authenticated;
grant execute on function record_duplicate_refund(text,text,integer,text) to service_role;

-- Disputes: link ones raised against a non-primary payment, and never move backwards.
create or replace function guard_payment_dispute() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.order_id is null then
    select order_id into new.order_id from payment_attempts
    where razorpay_payment_id = new.razorpay_payment_id;
  end if;
  if tg_op = 'UPDATE' then
    if (old.status in ('won','lost') and new.status = 'closed')
       or (old.status in ('under_review','action_required') and new.status = 'open') then
      new.status := old.status;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_payment_dispute on payment_disputes;
create trigger trg_guard_payment_dispute before insert or update on payment_disputes
for each row execute function guard_payment_dispute();

-- Free expired reservations on a timer, only where pg_cron is already enabled.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cron$select cron.schedule('release-stale-reservations', '*/10 * * * *',
      'select public.release_stale_reservations()')$cron$;
  end if;
end $$;

commit;
