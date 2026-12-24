-- Payment intent creation must be claimed before any provider call.
begin;
alter table orders add column if not exists payment_creation_claimed_at timestamptz;
create or replace function mark_order_paid(
  p_order_id uuid,
  p_razorpay_payment_id text,
  p_razorpay_signature text,
  p_payment_method text default null,
  p_actor_type text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_item record;
  v_inv record;
  v_shortfall boolean := false;
  v_actor text := case when p_actor_type in ('customer', 'admin', 'system', 'webhook')
                       then p_actor_type else 'system' end;
begin
  select id, order_number, payment_status, status, cancelled_by, stock_settled_at, payment_method, razorpay_payment_id
  into v_order
  from orders
  where id = p_order_id
  for update;

  if v_order.id is null then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.payment_status in ('paid','partially_refunded','refunded') then
    if v_order.razorpay_payment_id is distinct from p_razorpay_payment_id then
      raise exception 'payment_id_conflict' using errcode = '22023';
    end if;
    -- Already processed by an earlier call (client verify + webhook
    -- racing each other, or a redelivered webhook). No-op on order
    -- state, but opportunistically backfill payment_method if this
    -- call has one and the stored value is still empty.
    if p_payment_method is not null and v_order.payment_method is null then
      update orders set payment_method = p_payment_method where id = p_order_id;
    end if;

    return jsonb_build_object(
      'id', v_order.id, 'order_number', v_order.order_number,
      'status', v_order.status, 'payment_status', v_order.payment_status, 'already_processed', true,
      'needs_stock_review', false, 'cancelled_order_paid', (v_order.status = 'cancelled' and v_order.payment_status = 'paid')
    );
  end if;


  if p_razorpay_payment_id is null or length(trim(p_razorpay_payment_id)) = 0 then
    raise exception 'missing_payment_id' using errcode = '22023';
  end if;

  -- Never resurrect an expired or cancelled order, or fulfill an order
  -- whose stock was released after a failed payment. Record the actual
  -- capture and request reconciliation/refund without deducting stock.
  if v_order.status = 'cancelled' or v_order.stock_settled_at is not null then
    if v_order.stock_settled_at is null then
      for v_item in select variant_id, quantity from order_items
        where order_id = p_order_id and variant_id is not null order by variant_id
      loop
        update inventory set reserved = greatest(reserved - v_item.quantity, 0)
        where variant_id = v_item.variant_id;
      end loop;
    end if;
    update orders
      set payment_status = 'paid',
          status = 'cancelled',
          cancelled_by = coalesce(v_order.cancelled_by,'system'),
          razorpay_payment_id = p_razorpay_payment_id,
          razorpay_signature = p_razorpay_signature,
          payment_verified_at = now(),
          stock_settled_at = coalesce(v_order.stock_settled_at, now()),
          payment_method = coalesce(p_payment_method, v_order.payment_method)
      where id = p_order_id;

    insert into order_status_history (
      order_id, event_type, previous_status, new_status, actor_type, notes
    ) values (
      p_order_id, 'payment_after_cancel', null, null, v_actor,
      'Payment received after the order was cancelled. It is being refunded.'
    );

    return jsonb_build_object(
      'id', v_order.id, 'order_number', v_order.order_number,
      'status', 'cancelled', 'payment_status', 'paid', 'already_processed', false,
      'needs_stock_review', false, 'cancelled_order_paid', true
    );
  end if;

  -- Stock remains reserved. Convert it to a deduction in deterministic
  -- order. If inventory was changed manually, stop fulfilment for review.
  for v_item in select variant_id, quantity from order_items
    where order_id = p_order_id and variant_id is not null order by variant_id
  loop
    select quantity, reserved into v_inv from inventory where variant_id = v_item.variant_id for update;
    if not found or v_inv.quantity < v_item.quantity or v_inv.reserved < v_item.quantity then
      v_shortfall := true;
    end if;
  end loop;
  if v_shortfall then
    for v_item in select variant_id, quantity from order_items
      where order_id = p_order_id and variant_id is not null order by variant_id
    loop
      update inventory set reserved = greatest(reserved - v_item.quantity,0) where variant_id = v_item.variant_id;
    end loop;
    update orders set payment_status='paid',status='cancelled',cancelled_by='system',
      razorpay_payment_id=p_razorpay_payment_id,razorpay_signature=p_razorpay_signature,
      payment_verified_at=now(),stock_settled_at=now(),payment_method=p_payment_method,needs_stock_review=true
      where id=p_order_id;
    insert into order_status_history(order_id,event_type,actor_type,notes)
      values(p_order_id,'payment_after_cancel',v_actor,'Stock no longer available; captured payment requires refund.');
    return jsonb_build_object('id',v_order.id,'order_number',v_order.order_number,
      'status','cancelled','payment_status','paid','already_processed',false,
      'needs_stock_review',true,'cancelled_order_paid',true);
  end if;
  for v_item in select variant_id, quantity from order_items
    where order_id = p_order_id and variant_id is not null order by variant_id
  loop
    update inventory set quantity=quantity-v_item.quantity,reserved=reserved-v_item.quantity
      where variant_id=v_item.variant_id;
  end loop;

  update orders
    set payment_status = 'paid',
        status = 'confirmed',
        razorpay_payment_id = p_razorpay_payment_id,
        razorpay_signature = p_razorpay_signature,
        payment_verified_at = now(),
        stock_settled_at = coalesce(v_order.stock_settled_at, now()),
        needs_stock_review = v_shortfall,
        payment_method = coalesce(p_payment_method, v_order.payment_method)
    where id = p_order_id;

  -- Timeline entries (written by the 0017 version, dropped when 0019
  -- re-based the function on 0016): the payment itself, then the
  -- order moving to Confirmed.
  insert into order_status_history (
    order_id, event_type, previous_status, new_status, actor_type
  ) values (
    p_order_id, 'payment_successful', null, null, v_actor
  );

  if v_order.status is distinct from 'confirmed' then
    insert into order_status_history (
      order_id, event_type, previous_status, new_status, actor_type
    ) values (
      p_order_id, 'status_change', v_order.status, 'confirmed', v_actor
    );
  end if;

  return jsonb_build_object(
    'id', v_order.id, 'order_number', v_order.order_number,
    'status', 'confirmed', 'payment_status', 'paid', 'already_processed', false,
    'needs_stock_review', v_shortfall
  );
end;
$$;

revoke all on function mark_order_paid(uuid, text, text, text, text) from public;
revoke all on function mark_order_paid(uuid, text, text, text, text) from anon, authenticated;
grant execute on function mark_order_paid(uuid, text, text, text, text) to service_role;

create or replace function release_order_reservation(
  p_order_id uuid,
  p_reason text default 'payment_failed',
  p_actor_type text default 'system'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_item record;
  v_actor_type text := case when p_actor_type in ('customer', 'admin', 'system', 'webhook') then p_actor_type else 'system' end;
begin
  select id, order_number, payment_status, status, stock_settled_at
  into v_order
  from orders
  where id = p_order_id
  for update;

  if v_order.id is null then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.payment_status in ('paid','partially_refunded','refunded') then
    return jsonb_build_object('id',v_order.id,'payment_status',v_order.payment_status,'already_processed',true);
  end if;

  if v_order.stock_settled_at is not null then
    return jsonb_build_object(
      'id', v_order.id, 'order_number', v_order.order_number,
      'payment_status', 'failed', 'already_processed', true
    );
  end if;

  for v_item in
    select variant_id, quantity
    from order_items
    where order_id = p_order_id and variant_id is not null
    order by variant_id
  loop
    update inventory
      set reserved = greatest(reserved - v_item.quantity, 0)
      where variant_id = v_item.variant_id;
  end loop;

  update orders
    set payment_status = 'failed',
        status = 'cancelled',
        cancelled_by = coalesce(cancelled_by, 'system'),
        stock_settled_at = now()
    where id = p_order_id;

  insert into order_status_history (
    order_id, event_type, previous_status, new_status, actor_type, notes
  ) values (
    p_order_id, 'payment_failed', null, null, v_actor_type,
    case when p_reason is not null and p_reason <> 'payment_failed' then p_reason else null end
  );

  if v_order.status is distinct from 'cancelled' then
    insert into order_status_history (
      order_id, event_type, previous_status, new_status, actor_type
    ) values (
      p_order_id, 'status_change', v_order.status, 'cancelled', v_actor_type
    );
  end if;

  return jsonb_build_object(
    'id', v_order.id, 'order_number', v_order.order_number,
    'payment_status', 'failed', 'already_processed', false
  );
end;
$$;
revoke all on function release_order_reservation(uuid,text,text) from public, anon, authenticated;
grant execute on function release_order_reservation(uuid,text,text) to service_role;

create or replace function initiate_refund(
  p_order_id uuid,
  p_amount numeric,
  p_reason text,
  p_idempotency_key text,
  p_initiated_by uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_already_committed numeric(10,2);
  v_refundable numeric(10,2);
  v_refund_id uuid;
  v_existing refunds%rowtype;
begin
  select id, order_number, payment_status, payment_provider,
         razorpay_payment_id, total
  into v_order
  from orders
  where id = p_order_id
  for update;

  if v_order.id is null then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  select * into v_existing from refunds where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.order_id <> p_order_id or v_existing.amount <> p_amount then
      raise exception 'refund_intent_conflict' using errcode = '22023';
    end if;
    return jsonb_build_object('refund_id',v_existing.id,'status',v_existing.status,'duplicate',true);
  end if;

  if v_order.payment_provider <> 'razorpay' then
    raise exception 'unsupported_payment_provider' using errcode = '22023';
  end if;

  if v_order.razorpay_payment_id is null or length(trim(v_order.razorpay_payment_id)) = 0 then
    raise exception 'missing_payment_id' using errcode = '22023';
  end if;

  if v_order.payment_status not in ('paid', 'partially_refunded') then
    raise exception 'order_not_paid' using errcode = '22023';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_refund_amount' using errcode = '22023';
  end if;

  -- Sum both 'processing' and 'processed' refunds: a refund still in
  -- flight with Razorpay must count against the refundable balance
  -- too, otherwise two concurrent full-refund clicks (which each
  -- pass through this lock sequentially) would both be allowed to
  -- reserve the full amount before either one's Razorpay call
  -- returns. This function holds the order row lock for its whole
  -- duration, so this select is race-free against other callers.
  select coalesce(sum(amount), 0)
  into v_already_committed
  from refunds
  where order_id = p_order_id and status in ('processing', 'processed');

  if exists (select 1 from refunds where order_id = p_order_id and status = 'processing') then
    raise exception 'refund_already_processing' using errcode = '22023';
  end if;
  v_refundable := v_order.total - v_already_committed;

  if v_refundable <= 0 then
    raise exception 'order_already_refunded' using errcode = '22023';
  end if;

  if p_amount > v_refundable then
    raise exception 'refund_exceeds_captured_amount' using errcode = '22023';
  end if;

  insert into refunds (
    order_id, razorpay_payment_id, amount, status, reason,
    idempotency_key, initiated_by
  ) values (
    p_order_id, v_order.razorpay_payment_id, p_amount, 'processing', p_reason,
    p_idempotency_key, p_initiated_by
  )
  returning id into v_refund_id;

  return jsonb_build_object(
    'refund_id', v_refund_id,
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'razorpay_payment_id', v_order.razorpay_payment_id,
    'amount', p_amount
  );
end;
$$;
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
begin
  if p_status not in ('processed', 'failed') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  perform 1 from orders where id = (select order_id from refunds where id = p_refund_id) for update;
  select id, order_id, status, amount
  into v_refund
  from refunds
  where id = p_refund_id
  for update;

  if v_refund.id is null then
    raise exception 'refund_not_found' using errcode = 'P0002';
  end if;

  if v_refund.status <> 'processing' then
    -- Already finalized. Idempotent no-op.
    return jsonb_build_object(
      'refund_id', v_refund.id, 'status', v_refund.status, 'already_processed', true
    );
  end if;

  select id, order_number, total, payment_status
  into v_order
  from orders
  where id = v_refund.order_id
  for update;

  if p_status = 'failed' then
    update refunds
      set status = 'failed',
          razorpay_refund_id = coalesce(p_razorpay_refund_id, razorpay_refund_id),
          error_message = p_error_message,
          processed_at = now()
      where id = p_refund_id;

    return jsonb_build_object(
      'refund_id', v_refund.id, 'status', 'failed', 'already_processed', false
    );
  end if;

  if p_razorpay_refund_id is null or length(trim(p_razorpay_refund_id)) = 0 then
    raise exception 'missing_razorpay_refund_id' using errcode = '22023';
  end if;

  update refunds
    set status = 'processed',
        razorpay_refund_id = p_razorpay_refund_id,
        processed_at = now()
    where id = p_refund_id;

  select coalesce(sum(amount), 0)
  into v_processed_total
  from refunds
  where order_id = v_refund.order_id and status = 'processed';

  v_new_payment_status := case
    when v_processed_total >= v_order.total then 'refunded'
    else 'partially_refunded'
  end;

  update orders
    set payment_status = v_new_payment_status
    where id = v_refund.order_id;

  return jsonb_build_object(
    'refund_id', v_refund.id,
    'status', 'processed',
    'already_processed', false,
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'payment_status', v_new_payment_status,
    'total_refunded', v_processed_total
  );
end;
$$;
revoke all on function initiate_refund(uuid,numeric,text,text,uuid) from public, anon, authenticated;
revoke all on function finalize_refund(uuid,text,text,text) from public, anon, authenticated;
grant execute on function initiate_refund(uuid,numeric,text,text,uuid) to service_role;
grant execute on function finalize_refund(uuid,text,text,text) to service_role;
commit;
