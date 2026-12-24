-- DISPOSABLE LOCAL/STAGING DATABASE ONLY. Run after all migrations as postgres.
-- All fixture changes roll back. No external network calls. Use psql -v ON_ERROR_STOP=1.
begin;
do $$
declare
  u uuid := gen_random_uuid(); other_u uuid := gen_random_uuid();
  product uuid := gen_random_uuid(); variant uuid := gen_random_uuid();
  address_id uuid; address jsonb := '{"full_name":"Test Buyer","phone":"9876543210","address_line1":"Test Street","city":"Test City","state":"UP","pincode":"274001","email":"buyer@example.invalid"}';
  lines jsonb; first_order jsonb; again jsonb; paid jsonb; refund jsonb; q int; r int;
begin
  insert into auth.users(id,email) values (u,u::text||'@example.invalid'),(other_u,other_u::text||'@example.invalid');
  insert into products(id,name,slug,price,product_type,is_active)
  values(product,'Audit fixture',product::text,999,'variant',false);
  insert into product_images(product_id,url,sort_order) values
    (product,'https://example.invalid/one.webp',0),(product,'https://example.invalid/two.webp',1),(product,'https://example.invalid/three.webp',2);
  update products set is_active=true where id=product;
  insert into product_variants(id,product_id,sku,size,color_name,price_override)
  values(variant,product,variant::text,'M','Test',1299);
  insert into inventory(variant_id,quantity,reserved) values(variant,3,0);
  insert into addresses(user_id,full_name,phone,address_line1,city,state,pincode)
  values(other_u,'Other','9876543210','Other Street','Other','UP','274001') returning id into address_id;
  perform set_config('request.jwt.claim.sub',u::text,true);
  lines := jsonb_build_array(jsonb_build_object('variant_id',variant,'quantity',2,'price',1));
  begin
    perform create_order(address,address_id,0,lines);
    raise exception 'Expected foreign address failure';
  exception when sqlstate '22023' then
    if sqlerrm <> 'address_not_found' then raise; end if;
  end;
  begin
    perform create_order(address,null,0,lines||lines);
    raise exception 'Expected duplicate variant failure';
  exception when sqlstate '22023' then
    if sqlerrm <> 'duplicate_variant' then raise; end if;
  end;
  begin
    perform create_order(address,null,0,jsonb_build_array(jsonb_build_object('variant_id',variant,'quantity',-1)));
    raise exception 'Expected negative quantity failure';
  exception when sqlstate '22023' then
    if sqlerrm <> 'invalid_item' then raise; end if;
  end;
  first_order := create_order(address,null,99999,lines);
  if (first_order->>'subtotal')::numeric <> 2598 then raise exception 'Variant price was not recalculated'; end if;
  again := create_order(address,null,0,lines);
  if first_order->>'id' <> again->>'id' then raise exception 'Duplicate order created'; end if;
  select quantity,reserved into q,r from inventory where variant_id=variant;
  if q <> 3 or r <> 2 then raise exception 'Inventory reservation mismatch'; end if;
  perform set_config('request.jwt.claim.sub',other_u::text,true);
  begin
    perform create_order(address,null,0,lines);
    raise exception 'Expected insufficient stock';
  exception when sqlstate '22023' then
    if sqlerrm not like 'insufficient_stock:%' then raise; end if;
  end;
  begin
    perform admin_transition_order((first_order->>'id')::uuid,'pending','cancelled',null);
    raise exception 'Expected non-admin denial';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub','',true);
  update profiles set role='admin' where id=other_u;
  perform set_config('request.jwt.claim.sub',other_u::text,true);
  perform admin_transition_order((first_order->>'id')::uuid,'pending','cancelled','fixture');
  select quantity,reserved into q,r from inventory where variant_id=variant;
  if q <> 3 or r <> 0 then raise exception 'Admin cancellation restocked unpaid inventory incorrectly'; end if;
  -- Late payment on a cancelled order stays cancelled and cannot consume stock.
  paid := mark_order_paid((first_order->>'id')::uuid,'fixture-payment-1',null);
  if paid->>'status' <> 'cancelled' or paid->>'cancelled_order_paid' <> 'true' then
    raise exception 'Late payment resurrected cancelled order';
  end if;
  select quantity,reserved into q,r from inventory where variant_id=variant;
  if q <> 3 or r <> 0 then raise exception 'Late payment incorrectly changed inventory'; end if;
  begin
    perform mark_order_paid((first_order->>'id')::uuid,'fixture-payment-2',null);
    raise exception 'Expected payment ID conflict';
  exception when sqlstate '22023' then
    if sqlerrm <> 'payment_id_conflict' then raise; end if;
  end;
  refund := initiate_refund((first_order->>'id')::uuid,100,'fixture','fixture-'||product::text,null);
  again := initiate_refund((first_order->>'id')::uuid,100,'fixture','fixture-'||product::text,null);
  if again->>'duplicate' <> 'true' or again->>'refund_id' <> refund->>'refund_id' then
    raise exception 'Refund duplicate was not detected';
  end if;
  perform finalize_refund((refund->>'refund_id')::uuid,'processed','fixture-refund-'||product::text,null);
  paid := mark_order_paid((first_order->>'id')::uuid,'fixture-payment-1',null);
  if paid->>'payment_status' <> 'partially_refunded' then raise exception 'Payment replay overwrote refund state'; end if;
  -- New order with intact reservation settles once.
  perform set_config('request.jwt.claim.sub',u::text,true);
  first_order := create_order(address,null,0,lines);
  paid := mark_order_paid((first_order->>'id')::uuid,'fixture-payment-3',null);
  again := mark_order_paid((first_order->>'id')::uuid,'fixture-payment-3',null);
  if paid->>'status' <> 'confirmed' or again->>'already_processed' <> 'true' then
    raise exception 'Payment settlement not idempotent';
  end if;
  select quantity,reserved into q,r from inventory where variant_id=variant;
  if q <> 1 or r <> 0 then raise exception 'Settlement inventory mismatch'; end if;
  perform release_order_reservation((first_order->>'id')::uuid,'payment_failed','webhook');
  select quantity,reserved into q,r from inventory where variant_id=variant;
  if q <> 1 or r <> 0 then raise exception 'Out-of-order failed event changed paid inventory'; end if;
  if has_column_privilege('authenticated','orders','payment_status','update')
     or has_column_privilege('authenticated','orders','total','update') then
    raise exception 'Authenticated role has writable financial columns';
  end if;
  if has_function_privilege('authenticated','mark_order_paid(uuid,text,text,text,text)','execute')
     or has_function_privilege('anon','create_order(jsonb,uuid,numeric,jsonb)','execute') then
    raise exception 'Sensitive RPC public grant';
  end if;
  -- RLS as an authenticated customer (not as test database superuser).
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub',u::text,true);
  if not exists(select 1 from orders where id=(first_order->>'id')::uuid) then raise exception 'Own order not readable'; end if;
  perform set_config('request.jwt.claim.sub',other_u::text,true);
  -- other_u is presently admin, so disable its elevated profile as postgres.
  execute 'reset role';
  perform set_config('request.jwt.claim.sub','',true);
  update profiles set is_active=false where id=other_u;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub',other_u::text,true);
  if exists(select 1 from orders where id=(first_order->>'id')::uuid) then raise exception 'Inactive admin read another order'; end if;
  begin
    perform admin_transition_order((first_order->>'id')::uuid,'confirmed','processing',null);
    raise exception 'Inactive admin authorized';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';
end $$;
rollback;
