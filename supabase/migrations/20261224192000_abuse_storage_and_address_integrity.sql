begin;
create table if not exists api_rate_windows (
  bucket text primary key,
  count integer not null,
  reset_at timestamptz not null
);
alter table api_rate_windows enable row level security;
revoke all on api_rate_windows from public, anon, authenticated;
grant select,insert,update,delete on api_rate_windows to service_role;
create index if not exists api_rate_windows_expiry on api_rate_windows(reset_at);
create or replace function consume_api_rate_limit(p_bucket text, p_limit int, p_window_ms int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_count int; v_reset timestamptz; v_now timestamptz := clock_timestamp();
begin
  if p_bucket !~ '^[0-9a-f]{64}$' or p_limit not between 1 and 1000 or p_window_ms not between 1000 and 86400000 then
    raise exception 'invalid_rate_limit' using errcode = '22023';
  end if;
  insert into api_rate_windows as w(bucket,count,reset_at)
  values(p_bucket,1,v_now + p_window_ms * interval '1 millisecond')
  on conflict(bucket) do update set
    count = case when w.reset_at <= v_now then 1 else least(w.count+1,1000000) end,
    reset_at = case when w.reset_at <= v_now then excluded.reset_at else w.reset_at end
  returning count,reset_at into v_count,v_reset;
  -- Bounded opportunistic cleanup; no expiry job required.
  if random() < 0.01 then
    delete from api_rate_windows where bucket in (
      select bucket from api_rate_windows where reset_at < v_now - interval '1 day'
      limit 100 for update skip locked);
  end if;
  return jsonb_build_object('success',v_count <= p_limit,'remaining',greatest(0,p_limit-v_count),
    'retryAfterSeconds',greatest(1,ceil(extract(epoch from v_reset-v_now))::int));
end;
$$;
revoke all on function consume_api_rate_limit(text,int,int) from public,anon,authenticated;
grant execute on function consume_api_rate_limit(text,int,int) to service_role;

-- Ensure fresh projects have exactly the supported product-image bucket.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('product-images','product-images',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
-- New active SVG uploads are not permitted; existing stored assets are untouched.
update storage.buckets set allowed_mime_types = array['image/jpeg','image/png','image/webp','image/x-icon','image/vnd.microsoft.icon']
where id='store-assets';

-- Address default and save are a single transaction, restricted to current owner.
create or replace function save_my_address(p_id uuid,p_input jsonb)
returns addresses language plpgsql security invoker set search_path = public as $$
declare u uuid := auth.uid(); a addresses%rowtype; make_default boolean := coalesce((p_input->>'is_default')::boolean,false);
begin
  if u is null then raise exception 'not_authenticated' using errcode='28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,48232));
  if p_id is not null and not exists(select 1 from addresses where id=p_id and user_id=u) then
    raise exception 'address_not_found' using errcode='P0002';
  end if;
  if make_default then update addresses set is_default=false where user_id=u and id is distinct from p_id and is_default; end if;
  if p_id is null then
    insert into addresses(user_id,full_name,phone,address_line1,address_line2,city,state,pincode,type,is_default)
    values(u,p_input->>'full_name',p_input->>'phone',p_input->>'address_line1',p_input->>'address_line2',
      p_input->>'city',p_input->>'state',p_input->>'pincode',(p_input->>'type')::address_type,make_default)
    returning * into a;
  else
    update addresses set full_name=p_input->>'full_name',phone=p_input->>'phone',
      address_line1=p_input->>'address_line1',address_line2=p_input->>'address_line2',
      city=p_input->>'city',state=p_input->>'state',pincode=p_input->>'pincode',
      type=(p_input->>'type')::address_type,is_default=make_default
    where id=p_id and user_id=u returning * into a;
  end if;
  return a;
end;
$$;
create or replace function set_my_default_address(p_id uuid)
returns addresses language plpgsql security invoker set search_path=public as $$
declare u uuid := auth.uid(); a addresses%rowtype;
begin
  if u is null then raise exception 'not_authenticated' using errcode='28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text,48232));
  if not exists(select 1 from addresses where id=p_id and user_id=u) then
    raise exception 'address_not_found' using errcode='P0002';
  end if;
  update addresses set is_default=false where user_id=u and id<>p_id and is_default;
  update addresses set is_default=true where id=p_id and user_id=u returning * into a;
  return a;
end;
$$;
revoke all on function save_my_address(uuid,jsonb),set_my_default_address(uuid) from public,anon;
grant execute on function save_my_address(uuid,jsonb),set_my_default_address(uuid) to authenticated;
create or replace function admin_create_variant(p_product_id uuid,p_input jsonb,p_quantity int,p_low_stock int)
returns product_variants language plpgsql security invoker set search_path=public as $$
declare v product_variants%rowtype;
begin
  if not coalesce(is_admin(),false) then raise exception 'forbidden' using errcode='42501'; end if;
  if p_quantity < 0 or p_low_stock < 0 then raise exception 'invalid_inventory' using errcode='22023'; end if;
  insert into product_variants(product_id,size,color_name,color_hex,sku,price_override,is_active)
  values(p_product_id,p_input->>'size',p_input->>'color_name',p_input->>'color_hex',
    p_input->>'sku',(p_input->>'price_override')::numeric,coalesce((p_input->>'is_active')::boolean,true))
  returning * into v;
  insert into inventory(variant_id,quantity,reserved,low_stock_at) values(v.id,p_quantity,0,p_low_stock);
  return v;
end;
$$;
revoke all on function admin_create_variant(uuid,jsonb,int,int) from public,anon;
grant execute on function admin_create_variant(uuid,jsonb,int,int) to authenticated;
commit;
