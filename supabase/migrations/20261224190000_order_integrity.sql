-- Additive launch hardening; no historical migration changed.
begin;
create or replace function release_stale_reservations()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_item record;
begin
  for v_order in
    select id, status
    from orders
    where payment_status = 'pending'
      and payment_provider = 'razorpay'
      and stock_settled_at is null
      and placed_at < now() - interval '30 minutes'
    for update skip locked
  loop
    for v_item in
      select variant_id, quantity
      from order_items
      where order_id = v_order.id and variant_id is not null
    loop
      update inventory
        set reserved = greatest(reserved - v_item.quantity, 0)
        where variant_id = v_item.variant_id;
    end loop;

    update orders
      set status = 'cancelled', cancelled_by = 'system',
          payment_status = 'failed',
          stock_settled_at = now()
      where id = v_order.id;

    insert into order_status_history (
      order_id, event_type, previous_status, new_status, actor_type, notes
    ) values (
      v_order.id, 'status_change', v_order.status, 'cancelled', 'system',
      'Payment reservation expired after 30 minutes without settlement.'
    );
  end loop;
end;
$$;
revoke all on function release_stale_reservations() from public, anon, authenticated;
grant execute on function release_stale_reservations() to service_role;

create or replace function create_order(
  p_shipping_address jsonb,
  p_shipping_address_id uuid,
  p_shipping_fee numeric,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_order_id uuid;
  v_order_number text;
  v_subtotal numeric(10,2) := 0;
  v_shipping_fee numeric(10,2) := 0;
  v_total numeric(10,2);
  v_settings record;
  v_item jsonb;
  v_key text;
  v_email text := trim(p_shipping_address->>'email');
  v_phone text;
  v_existing record;
  v_variant_id uuid;
  v_quantity int;
  v_variant record;
  v_inv record;
  v_available int;
  v_unit_price numeric(10,2);
begin
  if v_user_id is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if not exists (select 1 from profiles where id = v_user_id and is_active and deleted_at is null) then
    raise exception 'account_inactive' using errcode = '42501';
  end if;
  if p_shipping_address is null or jsonb_typeof(p_shipping_address) <> 'object'
      or octet_length(p_shipping_address::text) > 4096 then
    raise exception 'invalid_shipping_address' using errcode = '22023';
  end if;
  if p_shipping_address_id is not null then
    select jsonb_build_object('full_name', full_name, 'phone', phone,
      'address_line1', address_line1, 'address_line2', address_line2,
      'city', city, 'state', state, 'pincode', pincode)
    into p_shipping_address from addresses
    where id = p_shipping_address_id and user_id = v_user_id;
    if not found then
      raise exception 'address_not_found' using errcode = '22023';
    end if;
  end if;
  if coalesce(length(v_email),0) not between 3 and 254
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'invalid_contact_email' using errcode = '22023';
  end if;
  p_shipping_address := p_shipping_address || jsonb_build_object('email',v_email);
  foreach v_key in array array['full_name','phone','address_line1','city','state','pincode'] loop
    if jsonb_typeof(p_shipping_address->v_key) is distinct from 'string'
       or length(trim(p_shipping_address->>v_key)) not between 1 and 250 then
      raise exception 'invalid_shipping_address' using errcode = '22023';
    end if;
  end loop;
  v_phone := regexp_replace(p_shipping_address->>'phone', '[[:space:]().+-]', '', 'g');
  if v_phone ~ '^91[0-9]{10}$' then v_phone := substring(v_phone from 3); end if;
  if (p_shipping_address->>'pincode') !~ '^[1-9][0-9]{5}$'
     or v_phone !~ '^[6-9][0-9]{9}$'
     or v_phone = repeat(left(v_phone,1),10) then
    raise exception 'invalid_shipping_address' using errcode = '22023';
  end if;
  p_shipping_address := jsonb_set(p_shipping_address,'{phone}',to_jsonb(v_phone));
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'empty_cart' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 50
     or octet_length(p_items::text) > 16384 then
    raise exception 'invalid_cart_size' using errcode = '22023';
  end if;
  -- Normalize IDs and quantities before deduplication; reject duplicate lines.
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item->>'variant_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(v_item->>'quantity','') !~ '^[1-9][0-9]?$' then
      raise exception 'invalid_item' using errcode = '22023';
    end if;
    if (v_item->>'quantity')::int > 20 then
      raise exception 'invalid_item' using errcode = '22023';
    end if;
  end loop;
  if (select count(distinct (value->>'variant_id')::uuid) from jsonb_array_elements(p_items))
       <> jsonb_array_length(p_items) then
    raise exception 'duplicate_variant' using errcode = '22023';
  end if;
  -- Same user's simultaneous checkouts serialize, including page reloads.
  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 48231));
  select o.id, o.order_number, o.subtotal, o.shipping_fee, o.total into v_existing
  from orders o where o.user_id = v_user_id and o.status = 'pending'
    and o.payment_status = 'pending' and o.stock_settled_at is null
    and o.placed_at > now() - interval '30 minutes'
    and o.shipping_address = p_shipping_address
    and o.shipping_address_id is not distinct from p_shipping_address_id
    and (select jsonb_agg(jsonb_build_object('variant_id', oi.variant_id, 'quantity', oi.quantity) order by oi.variant_id)
         from order_items oi where oi.order_id = o.id)
        = (select jsonb_agg(jsonb_build_object('variant_id', (value->>'variant_id')::uuid,
                   'quantity', (value->>'quantity')::int) order by (value->>'variant_id')::uuid)
           from jsonb_array_elements(p_items))
  order by o.placed_at desc limit 1 for update;
  if found then
    return to_jsonb(v_existing);
  end if;
  if (select count(*) from orders where user_id = v_user_id
         and placed_at > now() - interval '10 minutes') >= 5 then
    raise exception 'order_rate_limited' using errcode = '22023';
  end if;
  perform release_stale_reservations();

  v_order_number := 'EC-' || to_char(now(), 'YYYY') || '-' ||
    lpad(nextval('order_number_seq')::text, 6, '0');

  for v_item in
    select value from jsonb_array_elements(p_items) as value
    order by (value->>'variant_id')::uuid
  loop
    v_variant_id := (v_item->>'variant_id')::uuid;
    v_quantity := (v_item->>'quantity')::int;

    if v_variant_id is null or v_quantity is null or v_quantity <= 0 then
      raise exception 'invalid_item' using errcode = '22023';
    end if;

    select quantity, reserved
    into v_inv
    from inventory
    where variant_id = v_variant_id
    for update;

    select
      pv.id, pv.product_id, pv.size, pv.color_name, pv.is_active,
      coalesce(pv.price_override, p.price) as unit_price,
      p.name as product_name, p.is_active as product_is_active, p.deleted_at as product_deleted_at,
      p.allow_backorders as allow_backorders,
      pi.url as image_url
    into v_variant
    from product_variants pv
    join products p on p.id = pv.product_id
    left join lateral (
      select url from product_images
      where product_id = pv.product_id
      order by is_primary desc, sort_order asc
      limit 1
    ) pi on true
    where pv.id = v_variant_id
    for share of pv, p;

    if v_variant.id is null then
      raise exception 'variant_not_found' using errcode = 'P0002';
    end if;

    if not v_variant.is_active or not v_variant.product_is_active or v_variant.product_deleted_at is not null then
      raise exception 'variant_inactive: %', v_variant.product_name using errcode = '22023';
    end if;

    if v_inv.quantity is null then
      raise exception 'insufficient_stock: %', v_variant.product_name using errcode = '22023';
    end if;
    v_available := coalesce(v_inv.quantity, 0) - coalesce(v_inv.reserved, 0);

    if v_available < v_quantity then
      raise exception 'insufficient_stock: %', v_variant.product_name using errcode = '22023';
    end if;
  end loop;

  insert into orders (
    order_number, user_id, status, payment_status, payment_provider,
    subtotal, discount, shipping_fee, total,
    shipping_address_id, shipping_address
  ) values (
    v_order_number, v_user_id, 'pending', 'pending', 'razorpay',
    0, 0, v_shipping_fee, v_shipping_fee,
    p_shipping_address_id, p_shipping_address
  )
  returning id into v_order_id;

  for v_item in select value from jsonb_array_elements(p_items) order by (value->>'variant_id')::uuid
  loop
    v_variant_id := (v_item->>'variant_id')::uuid;
    v_quantity := (v_item->>'quantity')::int;

    select
      pv.id, pv.product_id, pv.size, pv.color_name,
      coalesce(pv.price_override, p.price) as unit_price,
      p.name as product_name,
      pi.url as image_url
    into v_variant
    from product_variants pv
    join products p on p.id = pv.product_id
    left join lateral (
      select url from product_images
      where product_id = pv.product_id
      order by is_primary desc, sort_order asc
      limit 1
    ) pi on true
    where pv.id = v_variant_id;

    v_unit_price := v_variant.unit_price;
    v_subtotal := v_subtotal + (v_unit_price * v_quantity);

    insert into order_items (
      order_id, product_id, variant_id, name, image_url,
      size, color_name, quantity, unit_price
    ) values (
      v_order_id, v_variant.product_id, v_variant_id, v_variant.product_name, v_variant.image_url,
      v_variant.size, v_variant.color_name, v_quantity, v_unit_price
    );

    update inventory
      set reserved = reserved + v_quantity
      where variant_id = v_variant_id;
  end loop;

  -- Shipping comes only from server configuration; no settings means zero.
  select shipping_flat_rate, shipping_free_threshold
    into v_settings
    from store_settings
    where singleton
    limit 1;

  if found then
    v_shipping_fee := case
      when v_settings.shipping_free_threshold is not null
        and v_subtotal >= v_settings.shipping_free_threshold then 0
      else v_settings.shipping_flat_rate
    end;
    update orders set shipping_fee = v_shipping_fee where id = v_order_id;
  end if;

  v_total := v_subtotal + v_shipping_fee;

  update orders
    set subtotal = v_subtotal, total = v_total
    where id = v_order_id;

  insert into order_status_history (
    order_id, event_type, previous_status, new_status, actor_type, actor_id
  ) values (
    v_order_id, 'order_created', null, 'pending', 'customer', v_user_id
  );

  return jsonb_build_object(
    'id', v_order_id,
    'order_number', v_order_number,
    'subtotal', v_subtotal,
    'shipping_fee', v_shipping_fee,
    'total', v_total
  );
end;
$$;

revoke all on function create_order(jsonb, uuid, numeric, jsonb) from public, anon;
grant execute on function create_order(jsonb, uuid, numeric, jsonb) to authenticated;


-- Browser admin may edit only tracking fields. Other state changes go through
-- the role-checked transaction below or existing service-role settlement RPCs.
revoke insert, update, delete on orders from anon, authenticated;
grant update (shipping_provider, tracking_number, tracking_url, estimated_delivery_date)
  on orders to authenticated;
revoke insert, update, delete on order_items from anon, authenticated;
drop policy if exists "order_items_admin_write" on order_items;
create or replace function validate_order_tracking_url() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.tracking_url is distinct from old.tracking_url and new.tracking_url is not null
     and (length(new.tracking_url) > 2048 or new.tracking_url !~* '^https://[^[:space:]]+$') then
    raise exception 'invalid_tracking_url' using errcode='22023';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_validate_order_tracking_url on orders;
create trigger trg_validate_order_tracking_url before update of tracking_url on orders
for each row execute function validate_order_tracking_url();
revoke insert, update, delete on order_status_history from anon, authenticated;

create or replace function admin_transition_order(
  p_order_id uuid, p_expected_status order_status, p_new_status order_status, p_notes text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype;
  item record;
  allowed boolean;
begin
  if not coalesce(is_admin(), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into o from orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  if o.status is distinct from p_expected_status then
    raise exception 'order_changed_refresh' using errcode = '22023';
  end if;
  allowed := case o.status
    when 'pending' then p_new_status in ('confirmed','cancelled')
    when 'confirmed' then p_new_status in ('processing','shipped','cancelled')
    when 'processing' then p_new_status in ('shipped','cancelled')
    when 'shipped' then p_new_status in ('out_for_delivery','delivered')
    when 'out_for_delivery' then p_new_status = 'delivered'
    when 'delivered' then p_new_status in ('returned','refunded')
    when 'cancelled' then p_new_status = 'refunded'
    when 'returned' then p_new_status = 'refunded'
    else false end;
  if not coalesce(allowed,false) then raise exception 'invalid_status_transition' using errcode = '22023'; end if;
  if p_new_status = 'refunded' and o.payment_status <> 'refunded' then
    raise exception 'complete_refund_first' using errcode = '22023';
  end if;
  if p_new_status in ('confirmed','processing','shipped','out_for_delivery','delivered')
     and o.payment_status not in ('paid','partially_refunded') then
    raise exception 'payment_not_confirmed' using errcode = '22023';
  end if;
  if p_new_status = 'shipped' and o.needs_stock_review then
    raise exception 'stock_review_required' using errcode = '22023';
  end if;
  if p_new_status = 'cancelled' then
    if o.shipped_at is not null then raise exception 'order_already_shipped' using errcode = '22023'; end if;
    if o.payment_status in ('paid','partially_refunded','refunded') then
      -- To avoid falsely promising an automatic refund for an admin action,
      -- require refund completion before cancelling a paid order.
      if o.payment_status <> 'refunded' then raise exception 'complete_refund_first' using errcode = '22023'; end if;
      if o.stock_settled_at is not null and not o.needs_stock_review then
        for item in select variant_id, sum(quantity)::int as quantity from order_items
             where order_id = o.id and variant_id is not null group by variant_id order by variant_id loop
          update inventory set quantity = quantity + item.quantity where variant_id = item.variant_id;
        end loop;
      end if;
    elsif o.stock_settled_at is null then
      for item in select variant_id, sum(quantity)::int as quantity from order_items
           where order_id = o.id and variant_id is not null group by variant_id order by variant_id loop
        update inventory set reserved = greatest(reserved - item.quantity, 0) where variant_id = item.variant_id;
      end loop;
    end if;
  end if;
  update orders set status = p_new_status,
    payment_status = case when p_new_status = 'cancelled' and payment_status = 'pending' then 'failed'::payment_status else payment_status end,
    stock_settled_at = case when p_new_status = 'cancelled' then coalesce(stock_settled_at, now()) else stock_settled_at end,
    cancelled_by = case when p_new_status = 'cancelled' then 'admin' else cancelled_by end
  where id = o.id;
  insert into order_status_history(order_id,event_type,previous_status,new_status,actor_type,actor_id,notes)
  values (o.id,'status_change',o.status,p_new_status,'admin',auth.uid(),nullif(left(trim(p_notes),500),''));
end;
$$;
revoke all on function admin_transition_order(uuid, order_status, order_status, text) from public, anon;
grant execute on function admin_transition_order(uuid, order_status, order_status, text) to authenticated;

-- Hide unpublished catalog children; admin policy continues to grant access.
drop policy if exists "product_variants_public_read" on product_variants;
create policy "product_variants_public_read" on product_variants for select using (
  is_active and exists (select 1 from products p where p.id = product_id and p.is_active and p.deleted_at is null));
drop policy if exists "product_images_public_read" on product_images;
create policy "product_images_public_read" on product_images for select using (
  exists (select 1 from products p where p.id = product_id and p.is_active and p.deleted_at is null));
drop policy if exists "inventory_public_read" on inventory;
create policy "inventory_public_read" on inventory for select using (
  exists (select 1 from product_variants v join products p on p.id = v.product_id
    where v.id = variant_id and v.is_active and p.is_active and p.deleted_at is null));
drop policy if exists "product_collections_public_read" on product_collections;
create policy "product_collections_public_read" on product_collections for select using (
  exists (select 1 from products p where p.id = product_id and p.is_active and p.deleted_at is null));
alter view product_variant_availability set (security_invoker = true);
drop policy if exists "coupons_read_active" on coupons;
commit;
