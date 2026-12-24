-- ============================================================
-- EIFA COUTURE — Payment Reliability, Webhook Tracking & Disputes
-- Migration: 20261224200000_payment_reliability_and_disputes.sql
-- ============================================================
-- Additive migration only; previously applied migrations remain untouched.
--
-- Adds:
--   1. Reconciliation & source metadata on `refunds`
--   2. `payment_webhook_events` (service_role only, persistent deduplication & crash recovery)
--   3. `payment_attempts` (per-attempt payment history so a single failure never corrupts an order)
--   4. `payment_disputes` & `payment_dispute_events` (admin read-only, append-only audit log)
--   5. service_role-only SECURITY DEFINER RPCs:
--      - claim_webhook_event
--      - complete_webhook_event
--      - record_payment_attempt
--      - record_external_refund
--      - flag_refund_reconciliation
--      - upsert_payment_dispute
--      - get_payment_reconciliation_report
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. Additive reconciliation metadata on refunds
-- ------------------------------------------------------------
alter table refunds
  add column if not exists reconciliation_status text not null default 'none'
    check (reconciliation_status in ('none', 'needs_reconciliation', 'external_mismatch', 'resolved')),
  add column if not exists source text not null default 'app'
    check (source in ('app', 'external')),
  add column if not exists provider_status text,
  add column if not exists last_reconciled_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_refunds_reconciliation_status
  on refunds(reconciliation_status)
  where reconciliation_status in ('needs_reconciliation', 'external_mismatch');

create index if not exists idx_refunds_status_created_at
  on refunds(status, created_at);

-- ------------------------------------------------------------
-- 2. Persistent webhook event tracking & deduplication
-- ------------------------------------------------------------
create table if not exists payment_webhook_events (
  id                     uuid primary key default gen_random_uuid(),
  provider               text not null default 'razorpay',
  event_id               text not null,
  event_type             text not null,
  status                 text not null default 'processing'
                           check (status in ('processing', 'processed', 'ignored', 'failed')),
  payload_hash           text not null,
  related_order_id       uuid references orders(id) on delete set null,
  related_payment_id     text,
  related_refund_id      text,
  related_dispute_id     text,
  attempt_count          integer not null default 1 check (attempt_count >= 1),
  last_error             text,
  received_at            timestamptz not null default now(),
  processing_started_at  timestamptz not null default now(),
  processed_at           timestamptz,
  updated_at             timestamptz not null default now(),
  constraint uq_payment_webhook_events_provider_event unique (provider, event_id)
);

create index if not exists idx_webhook_events_status_started
  on payment_webhook_events(status, processing_started_at);

create index if not exists idx_webhook_events_type_received
  on payment_webhook_events(event_type, received_at desc);

alter table payment_webhook_events enable row level security;
revoke all on table payment_webhook_events from public, anon, authenticated;
grant all on table payment_webhook_events to service_role;

-- ------------------------------------------------------------
-- 3. Per-attempt payment tracking (prevents single-attempt corruption)
-- ------------------------------------------------------------
create table if not exists payment_attempts (
  id                   uuid primary key default gen_random_uuid(),
  order_id             uuid not null references orders(id) on delete cascade,
  razorpay_order_id    text,
  razorpay_payment_id  text not null,
  status               text not null
                         check (status in ('created', 'authorized', 'captured', 'failed', 'refunded')),
  amount_paise         integer not null check (amount_paise >= 0),
  currency             text not null default 'INR',
  payment_method       text,
  error_code           text,
  error_reason         text,
  error_description    text,
  source               text not null default 'webhook'
                         check (source in ('verify', 'webhook', 'system')),
  last_event_at        timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint uq_payment_attempts_razorpay_payment_id unique (razorpay_payment_id)
);

create index if not exists idx_payment_attempts_order_id
  on payment_attempts(order_id, created_at desc);

create index if not exists idx_payment_attempts_status_order
  on payment_attempts(status, order_id);

alter table payment_attempts enable row level security;
revoke all on table payment_attempts from public, anon, authenticated;
grant select on table payment_attempts to authenticated;
grant all on table payment_attempts to service_role;

drop policy if exists "payment_attempts_select_own_or_admin" on payment_attempts;
create policy "payment_attempts_select_own_or_admin" on payment_attempts for select
  using (
    is_admin() or exists (
      select 1 from orders o where o.id = payment_attempts.order_id and o.user_id = auth.uid()
    )
  );

-- ------------------------------------------------------------
-- 4. Dispute recordkeeping (admin read-only, no customer access)
-- ------------------------------------------------------------
create table if not exists payment_disputes (
  id                   uuid primary key default gen_random_uuid(),
  order_id             uuid references orders(id) on delete set null,
  razorpay_dispute_id  text not null,
  razorpay_payment_id  text not null,
  status               text not null
                         check (status in ('open', 'under_review', 'action_required', 'won', 'lost', 'closed')),
  phase                text,
  reason_code          text,
  amount_paise         integer not null check (amount_paise >= 0),
  currency             text not null default 'INR',
  respond_by           timestamptz,
  amount_mismatch      boolean not null default false,
  discrepancy_note     text,
  last_provider_event  text,
  opened_at            timestamptz not null default now(),
  resolved_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint uq_payment_disputes_razorpay_dispute_id unique (razorpay_dispute_id)
);

create index if not exists idx_payment_disputes_order_id
  on payment_disputes(order_id);

create index if not exists idx_payment_disputes_status_respond_by
  on payment_disputes(status, respond_by asc nulls last);

alter table payment_disputes enable row level security;
revoke all on table payment_disputes from public, anon, authenticated;
grant select on table payment_disputes to authenticated;
grant all on table payment_disputes to service_role;

drop policy if exists "payment_disputes_select_admin_only" on payment_disputes;
create policy "payment_disputes_select_admin_only" on payment_disputes for select
  using (is_admin());

-- Append-only dispute audit history
create table if not exists payment_dispute_events (
  id                 uuid primary key default gen_random_uuid(),
  dispute_id         uuid not null references payment_disputes(id) on delete cascade,
  event_type         text not null,
  provider_event_id  text,
  previous_status    text,
  new_status         text not null,
  amount_paise       integer,
  currency           text,
  respond_by         timestamptz,
  summary            text,
  created_at         timestamptz not null default now()
);

create unique index if not exists uq_payment_dispute_events_provider_event
  on payment_dispute_events(dispute_id, provider_event_id)
  where provider_event_id is not null;

create index if not exists idx_payment_dispute_events_dispute_created
  on payment_dispute_events(dispute_id, created_at desc);

alter table payment_dispute_events enable row level security;
revoke all on table payment_dispute_events from public, anon, authenticated;
grant select on table payment_dispute_events to authenticated;
grant all on table payment_dispute_events to service_role;

drop policy if exists "payment_dispute_events_select_admin_only" on payment_dispute_events;
create policy "payment_dispute_events_select_admin_only" on payment_dispute_events for select
  using (is_admin());

create or replace function prevent_dispute_event_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'payment_dispute_events_append_only' using errcode = '22023';
end;
$$;

drop trigger if exists trg_prevent_dispute_event_update on payment_dispute_events;
create trigger trg_prevent_dispute_event_update
  before update on payment_dispute_events
  for each row execute function prevent_dispute_event_mutation();

-- ------------------------------------------------------------
-- 5. Webhook deduplication & crash-recovery RPCs
-- ------------------------------------------------------------
create or replace function claim_webhook_event(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_payload_hash text,
  p_stale_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing payment_webhook_events%rowtype;
  v_inserted payment_webhook_events%rowtype;
  v_stale_interval interval := make_interval(secs => greatest(coalesce(p_stale_seconds, 300), 30));
begin
  if p_event_id is null or length(trim(p_event_id)) = 0 then
    raise exception 'missing_event_id' using errcode = '22023';
  end if;

  if p_payload_hash is null or length(trim(p_payload_hash)) = 0 then
    raise exception 'missing_payload_hash' using errcode = '22023';
  end if;

  insert into payment_webhook_events (
    provider, event_id, event_type, status, payload_hash,
    attempt_count, received_at, processing_started_at, updated_at
  ) values (
    coalesce(nullif(trim(p_provider), ''), 'razorpay'),
    trim(p_event_id),
    coalesce(nullif(trim(p_event_type), ''), 'unknown'),
    'processing',
    trim(p_payload_hash),
    1,
    now(),
    now(),
    now()
  )
  on conflict (provider, event_id) do nothing
  returning * into v_inserted;

  if v_inserted.id is not null then
    return jsonb_build_object(
      'action', 'process',
      'id', v_inserted.id,
      'status', v_inserted.status,
      'attempt_count', v_inserted.attempt_count,
      'recovered', false
    );
  end if;

  select *
  into v_existing
  from payment_webhook_events
  where provider = coalesce(nullif(trim(p_provider), ''), 'razorpay')
    and event_id = trim(p_event_id)
  for update;

  if not found then
    raise exception 'webhook_event_lookup_failed' using errcode = 'P0002';
  end if;

  if v_existing.payload_hash <> trim(p_payload_hash) then
    return jsonb_build_object(
      'action', 'conflict',
      'id', v_existing.id,
      'status', v_existing.status,
      'attempt_count', v_existing.attempt_count
    );
  end if;

  if v_existing.status in ('processed', 'ignored') then
    return jsonb_build_object(
      'action', 'skip',
      'id', v_existing.id,
      'status', v_existing.status,
      'attempt_count', v_existing.attempt_count
    );
  end if;

  if v_existing.status = 'failed'
     or (v_existing.status = 'processing' and v_existing.processing_started_at <= now() - v_stale_interval) then
    update payment_webhook_events
      set status = 'processing',
          attempt_count = v_existing.attempt_count + 1,
          processing_started_at = now(),
          updated_at = now()
      where id = v_existing.id
      returning * into v_existing;

    return jsonb_build_object(
      'action', 'process',
      'id', v_existing.id,
      'status', v_existing.status,
      'attempt_count', v_existing.attempt_count,
      'recovered', true
    );
  end if;

  return jsonb_build_object(
    'action', 'in_progress',
    'id', v_existing.id,
    'status', v_existing.status,
    'attempt_count', v_existing.attempt_count
  );
end;
$$;

revoke all on function claim_webhook_event(text, text, text, text, integer) from public, anon, authenticated;
grant execute on function claim_webhook_event(text, text, text, text, integer) to service_role;

create or replace function complete_webhook_event(
  p_event_id text,
  p_provider text,
  p_status text,
  p_last_error text default null,
  p_related_order_id uuid default null,
  p_related_payment_id text default null,
  p_related_refund_id text default null,
  p_related_dispute_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('processed', 'ignored', 'failed') then
    raise exception 'invalid_webhook_status' using errcode = '22023';
  end if;

  update payment_webhook_events
    set status = p_status,
        last_error = case when p_status = 'failed' then left(coalesce(p_last_error, 'processing_failed'), 300) else null end,
        related_order_id = coalesce(p_related_order_id, related_order_id),
        related_payment_id = coalesce(p_related_payment_id, related_payment_id),
        related_refund_id = coalesce(p_related_refund_id, related_refund_id),
        related_dispute_id = coalesce(p_related_dispute_id, related_dispute_id),
        processed_at = case when p_status in ('processed', 'ignored') then now() else processed_at end,
        updated_at = now()
    where provider = coalesce(nullif(trim(p_provider), ''), 'razorpay')
      and event_id = trim(p_event_id);
end;
$$;

revoke all on function complete_webhook_event(text, text, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function complete_webhook_event(text, text, text, text, uuid, text, text, text) to service_role;

-- ------------------------------------------------------------
-- 6. Monotonic payment attempt recording
-- ------------------------------------------------------------
create or replace function record_payment_attempt(
  p_order_id uuid,
  p_razorpay_order_id text,
  p_razorpay_payment_id text,
  p_status text,
  p_amount_paise integer,
  p_currency text default 'INR',
  p_payment_method text default null,
  p_error_code text default null,
  p_error_reason text default null,
  p_error_description text default null,
  p_source text default 'webhook'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing payment_attempts%rowtype;
  v_next_status text;
  v_rank_old integer;
  v_rank_new integer;
  v_source text := case when p_source in ('verify', 'webhook', 'system') then p_source else 'webhook' end;
  v_id uuid;
begin
  if p_status not in ('created', 'authorized', 'captured', 'failed', 'refunded') then
    raise exception 'invalid_payment_attempt_status' using errcode = '22023';
  end if;

  if p_razorpay_payment_id is null or length(trim(p_razorpay_payment_id)) = 0 then
    raise exception 'missing_payment_id' using errcode = '22023';
  end if;

  select *
  into v_existing
  from payment_attempts
  where razorpay_payment_id = trim(p_razorpay_payment_id)
  for update;

  if not found then
    insert into payment_attempts (
      order_id, razorpay_order_id, razorpay_payment_id, status,
      amount_paise, currency, payment_method, error_code, error_reason,
      error_description, source, last_event_at, created_at, updated_at
    ) values (
      p_order_id, p_razorpay_order_id, trim(p_razorpay_payment_id), p_status,
      greatest(coalesce(p_amount_paise, 0), 0), coalesce(nullif(trim(p_currency), ''), 'INR'),
      p_payment_method, left(p_error_code, 80), left(p_error_reason, 120),
      left(p_error_description, 240), v_source, now(), now(), now()
    )
    on conflict (razorpay_payment_id) do nothing
    returning id into v_id;

    if v_id is not null then
      return jsonb_build_object(
        'id', v_id,
        'status', p_status,
        'previous_status', null,
        'transitioned', true
      );
    end if;

    select *
    into v_existing
    from payment_attempts
    where razorpay_payment_id = trim(p_razorpay_payment_id)
    for update;
  end if;

  -- Monotonic state protection: never allow captured/refunded to regress.
  v_rank_old := case v_existing.status
    when 'created' then 1
    when 'failed' then 2
    when 'authorized' then 3
    when 'captured' then 4
    when 'refunded' then 5
    else 0
  end;

  v_rank_new := case p_status
    when 'created' then 1
    when 'failed' then 2
    when 'authorized' then 3
    when 'captured' then 4
    when 'refunded' then 5
    else 0
  end;

  v_next_status := case
    when v_rank_new > v_rank_old then p_status
    else v_existing.status
  end;

  update payment_attempts
    set status = v_next_status,
        payment_method = coalesce(p_payment_method, payment_method),
        error_code = case when v_next_status = 'failed' then coalesce(left(p_error_code, 80), error_code) else error_code end,
        error_reason = case when v_next_status = 'failed' then coalesce(left(p_error_reason, 120), error_reason) else error_reason end,
        error_description = case when v_next_status = 'failed' then coalesce(left(p_error_description, 240), error_description) else error_description end,
        last_event_at = now(),
        updated_at = now()
    where id = v_existing.id;

  return jsonb_build_object(
    'id', v_existing.id,
    'status', v_next_status,
    'previous_status', v_existing.status,
    'transitioned', (v_next_status is distinct from v_existing.status)
  );
end;
$$;

revoke all on function record_payment_attempt(uuid, text, text, text, integer, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function record_payment_attempt(uuid, text, text, text, integer, text, text, text, text, text, text) to service_role;

-- ------------------------------------------------------------
-- 7. Refund reconciliation & external refund detection RPCs
-- ------------------------------------------------------------
create or replace function flag_refund_reconciliation(
  p_refund_id uuid,
  p_reconciliation_status text,
  p_reason text,
  p_provider_status text default null,
  p_razorpay_refund_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund refunds%rowtype;
  v_order record;
begin
  if p_reconciliation_status not in ('needs_reconciliation', 'external_mismatch', 'resolved') then
    raise exception 'invalid_reconciliation_status' using errcode = '22023';
  end if;

  select * into v_refund from refunds where id = p_refund_id for update;
  if not found then
    raise exception 'refund_not_found' using errcode = 'P0002';
  end if;

  select id, order_number into v_order from orders where id = v_refund.order_id;

  update refunds
    set reconciliation_status = p_reconciliation_status,
        provider_status = coalesce(p_provider_status, provider_status),
        razorpay_refund_id = coalesce(nullif(trim(p_razorpay_refund_id), ''), razorpay_refund_id),
        error_message = case
          when p_reconciliation_status = 'resolved' then error_message
          else left(coalesce(nullif(trim(p_reason), ''), 'Requires manual reconciliation.'), 300)
        end,
        last_reconciled_at = now(),
        updated_at = now()
    where id = p_refund_id
    returning * into v_refund;

  if p_reconciliation_status in ('needs_reconciliation', 'external_mismatch') then
    perform notify_admins(
      'Refund needs reconciliation',
      format('Order %s refund of ₹%s flagged: %s',
        coalesce(v_order.order_number, 'unknown'),
        to_char(v_refund.amount, 'FM999999990.00'),
        left(coalesce(nullif(trim(p_reason), ''), 'Check provider dashboard.'), 160)
      ),
      '/admin/orders/' || v_refund.order_id::text,
      v_refund.order_id,
      'refund-reconcile:' || v_refund.id::text || ':' || p_reconciliation_status
    );
  end if;

  return jsonb_build_object(
    'refund_id', v_refund.id,
    'order_id', v_refund.order_id,
    'status', v_refund.status,
    'reconciliation_status', v_refund.reconciliation_status
  );
end;
$$;

revoke all on function flag_refund_reconciliation(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function flag_refund_reconciliation(uuid, text, text, text, text) to service_role;

create or replace function record_external_refund(
  p_razorpay_payment_id text,
  p_razorpay_refund_id text,
  p_amount_paise integer,
  p_provider_status text,
  p_event_type text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_refund refunds%rowtype;
  v_amount numeric(10,2);
  v_mapped_status text;
  v_processed_total numeric(10,2);
  v_over_refunded boolean := false;
  v_new_payment_status payment_status;
begin
  if p_razorpay_payment_id is null or length(trim(p_razorpay_payment_id)) = 0
     or p_razorpay_refund_id is null or length(trim(p_razorpay_refund_id)) = 0 then
    raise exception 'missing_refund_identifiers' using errcode = '22023';
  end if;

  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'invalid_refund_amount' using errcode = '22023';
  end if;

  v_amount := round((p_amount_paise::numeric) / 100.0, 2);
  v_mapped_status := case
    when p_provider_status = 'processed' or p_event_type = 'refund.processed' then 'processed'
    when p_provider_status = 'failed' or p_event_type = 'refund.failed' then 'failed'
    else 'processing'
  end;

  select id, order_number, total, payment_status
  into v_order
  from orders
  where razorpay_payment_id = trim(p_razorpay_payment_id)
  for update;

  if v_order.id is null then
    return jsonb_build_object('matched', false, 'reason', 'order_not_found');
  end if;

  select *
  into v_refund
  from refunds
  where razorpay_refund_id = trim(p_razorpay_refund_id)
  for update;

  if not found then
    insert into refunds (
      order_id, razorpay_payment_id, razorpay_refund_id, amount, status,
      reason, idempotency_key, error_message, source, reconciliation_status,
      provider_status, processed_at, last_reconciled_at, updated_at
    ) values (
      v_order.id,
      trim(p_razorpay_payment_id),
      trim(p_razorpay_refund_id),
      v_amount,
      v_mapped_status,
      'Detected externally via payment provider webhook',
      'external:' || trim(p_razorpay_refund_id),
      'Externally initiated refund — verify in Razorpay dashboard.',
      'external',
      'external_mismatch',
      p_provider_status,
      case when v_mapped_status in ('processed', 'failed') then now() else null end,
      now(),
      now()
    )
    returning * into v_refund;

    insert into order_status_history (
      order_id, event_type, actor_type, notes
    ) values (
      v_order.id,
      'refund_external_detected',
      'webhook',
      format('External refund %s of ₹%s detected (%s).', trim(p_razorpay_refund_id), to_char(v_amount, 'FM999999990.00'), v_mapped_status)
    );
  else
    -- Do not allow a processed refund to regress to failed/processing.
    if v_refund.status = 'processed' and v_mapped_status <> 'processed' then
      update refunds
        set reconciliation_status = 'needs_reconciliation',
            provider_status = p_provider_status,
            error_message = format('Conflicting event %s received after refund was already processed.', p_event_type),
            last_reconciled_at = now(),
            updated_at = now()
        where id = v_refund.id
        returning * into v_refund;
    elsif v_refund.status = 'processing' and v_mapped_status in ('processed', 'failed') then
      update refunds
        set status = v_mapped_status,
            provider_status = p_provider_status,
            processed_at = now(),
            last_reconciled_at = now(),
            updated_at = now()
        where id = v_refund.id
        returning * into v_refund;
    else
      update refunds
        set provider_status = coalesce(p_provider_status, provider_status),
            last_reconciled_at = now(),
            updated_at = now()
        where id = v_refund.id
        returning * into v_refund;
    end if;
  end if;

  if v_refund.status = 'processed' then
    select coalesce(sum(amount), 0)
    into v_processed_total
    from refunds
    where order_id = v_order.id and status = 'processed';

    if v_processed_total > v_order.total then
      v_over_refunded := true;
      update refunds
        set error_message = format('Over-refund discrepancy: processed refunds (₹%s) exceed order total (₹%s).',
          to_char(v_processed_total, 'FM999999990.00'), to_char(v_order.total, 'FM999999990.00')),
            reconciliation_status = 'external_mismatch',
            updated_at = now()
        where id = v_refund.id;
    end if;

    v_new_payment_status := case
      when v_processed_total >= v_order.total then 'refunded'::payment_status
      else 'partially_refunded'::payment_status
    end;

    update orders
      set payment_status = v_new_payment_status
      where id = v_order.id;
  end if;

  perform notify_admins(
    case when v_over_refunded then 'Over-refund discrepancy detected' else 'External refund detected' end,
    format('Order %s received external refund %s for ₹%s (%s). Verify in provider dashboard.',
      v_order.order_number,
      trim(p_razorpay_refund_id),
      to_char(v_amount, 'FM999999990.00'),
      v_refund.status
    ),
    '/admin/orders/' || v_order.id::text,
    v_order.id,
    'external-refund:' || trim(p_razorpay_refund_id) || ':' || v_refund.status
  );

  return jsonb_build_object(
    'matched', true,
    'order_id', v_order.id,
    'refund_id', v_refund.id,
    'status', v_refund.status,
    'over_refunded', v_over_refunded,
    'reconciliation_status', v_refund.reconciliation_status
  );
end;
$$;

revoke all on function record_external_refund(text, text, integer, text, text) from public, anon, authenticated;
grant execute on function record_external_refund(text, text, integer, text, text) to service_role;

-- ------------------------------------------------------------
-- 8. Dispute lifecycle RPC (recordkeeping only; zero auto-decisions)
-- ------------------------------------------------------------
create or replace function upsert_payment_dispute(
  p_razorpay_dispute_id text,
  p_razorpay_payment_id text,
  p_event_type text,
  p_provider_event_id text,
  p_amount_paise integer,
  p_currency text default 'INR',
  p_phase text default null,
  p_reason_code text default null,
  p_respond_by timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mapped_status text;
  v_order record;
  v_existing payment_disputes%rowtype;
  v_dispute payment_disputes%rowtype;
  v_next_status text;
  v_amount_mismatch boolean := false;
  v_discrepancy_note text := null;
  v_is_terminal_old boolean;
  v_is_terminal_new boolean;
  v_previous_status text := null;
begin
  v_mapped_status := case p_event_type
    when 'payment.dispute.created' then 'open'
    when 'payment.dispute.under_review' then 'under_review'
    when 'payment.dispute.action_required' then 'action_required'
    when 'payment.dispute.won' then 'won'
    when 'payment.dispute.lost' then 'lost'
    when 'payment.dispute.closed' then 'closed'
    else null
  end;

  if v_mapped_status is null then
    raise exception 'unsupported_dispute_event' using errcode = '22023';
  end if;

  if p_razorpay_dispute_id is null or length(trim(p_razorpay_dispute_id)) = 0
     or p_razorpay_payment_id is null or length(trim(p_razorpay_payment_id)) = 0 then
    raise exception 'missing_dispute_identifiers' using errcode = '22023';
  end if;

  select id, order_number, total
  into v_order
  from orders
  where razorpay_payment_id = trim(p_razorpay_payment_id)
  limit 1;

  if v_order.id is null then
    v_amount_mismatch := true;
    v_discrepancy_note := 'No matching order found for this payment ID.';
  elsif upper(coalesce(p_currency, 'INR')) <> 'INR' then
    v_amount_mismatch := true;
    v_discrepancy_note := format('Unexpected dispute currency: %s (expected INR).', upper(coalesce(p_currency, 'unknown')));
  elsif coalesce(p_amount_paise, 0) <> round(v_order.total * 100)::integer then
    v_amount_mismatch := true;
    v_discrepancy_note := format('Disputed amount (₹%s) differs from order total (₹%s).',
      to_char(coalesce(p_amount_paise, 0)::numeric / 100.0, 'FM999999990.00'),
      to_char(v_order.total, 'FM999999990.00'));
  end if;

  select *
  into v_existing
  from payment_disputes
  where razorpay_dispute_id = trim(p_razorpay_dispute_id)
  for update;

  if not found then
    insert into payment_disputes (
      order_id, razorpay_dispute_id, razorpay_payment_id, status,
      phase, reason_code, amount_paise, currency, respond_by,
      amount_mismatch, discrepancy_note, last_provider_event,
      opened_at, resolved_at, created_at, updated_at
    ) values (
      v_order.id,
      trim(p_razorpay_dispute_id),
      trim(p_razorpay_payment_id),
      v_mapped_status,
      left(p_phase, 60),
      left(p_reason_code, 120),
      greatest(coalesce(p_amount_paise, 0), 0),
      upper(coalesce(nullif(trim(p_currency), ''), 'INR')),
      p_respond_by,
      v_amount_mismatch,
      v_discrepancy_note,
      p_event_type,
      now(),
      case when v_mapped_status in ('won', 'lost', 'closed') then now() else null end,
      now(),
      now()
    )
    returning * into v_dispute;
  else
    v_previous_status := v_existing.status;
    v_is_terminal_old := v_existing.status in ('won', 'lost', 'closed');
    v_is_terminal_new := v_mapped_status in ('won', 'lost', 'closed');

    if v_is_terminal_old and not v_is_terminal_new then
      -- Never regress a closed/won/lost dispute back to an open state.
      v_next_status := v_existing.status;
      v_discrepancy_note := coalesce(v_existing.discrepancy_note,
        format('Out-of-order event %s ignored after terminal status %s.', p_event_type, v_existing.status));
    elsif v_existing.status in ('won', 'lost') and v_mapped_status in ('won', 'lost')
          and v_existing.status <> v_mapped_status then
      v_next_status := v_existing.status;
      v_discrepancy_note := format('Conflicting terminal event %s received while dispute is marked %s.', p_event_type, v_existing.status);
      v_amount_mismatch := true;
    elsif v_existing.status = 'closed' and v_mapped_status in ('won', 'lost') then
      v_next_status := v_mapped_status;
    else
      v_next_status := v_mapped_status;
    end if;

    update payment_disputes
      set order_id = coalesce(order_id, v_order.id),
          status = v_next_status,
          phase = coalesce(left(p_phase, 60), phase),
          reason_code = coalesce(left(p_reason_code, 120), reason_code),
          respond_by = coalesce(p_respond_by, respond_by),
          amount_mismatch = (amount_mismatch or v_amount_mismatch),
          discrepancy_note = coalesce(v_discrepancy_note, discrepancy_note),
          last_provider_event = p_event_type,
          resolved_at = case when v_next_status in ('won', 'lost', 'closed') then coalesce(resolved_at, now()) else resolved_at end,
          updated_at = now()
      where id = v_existing.id
      returning * into v_dispute;
  end if;

  insert into payment_dispute_events (
    dispute_id, event_type, provider_event_id, previous_status,
    new_status, amount_paise, currency, respond_by, summary
  ) values (
    v_dispute.id,
    p_event_type,
    nullif(trim(p_provider_event_id), ''),
    v_previous_status,
    v_dispute.status,
    greatest(coalesce(p_amount_paise, 0), 0),
    upper(coalesce(nullif(trim(p_currency), ''), 'INR')),
    p_respond_by,
    coalesce(v_discrepancy_note, format('Status recorded as %s from %s.', v_dispute.status, p_event_type))
  )
  on conflict (dispute_id, provider_event_id) where provider_event_id is not null do nothing;

  if v_order.id is not null and (v_previous_status is distinct from v_dispute.status or v_previous_status is null) then
    insert into order_status_history (
      order_id, event_type, actor_type, notes
    ) values (
      v_order.id,
      'payment_dispute',
      'webhook',
      format('Dispute %s updated to %s (%s). Review in Razorpay dashboard.',
        v_dispute.razorpay_dispute_id,
        replace(v_dispute.status, '_', ' '),
        p_event_type)
    );
  end if;

  perform notify_admins(
    format('Payment dispute: %s', replace(v_dispute.status, '_', ' ')),
    format('Dispute %s%s for ₹%s%s. Merchant review required.',
      v_dispute.razorpay_dispute_id,
      case when v_order.order_number is not null then ' (Order ' || v_order.order_number || ')' else '' end,
      to_char(v_dispute.amount_paise::numeric / 100.0, 'FM999999990.00'),
      case when v_dispute.respond_by is not null then ' — respond by ' || to_char(v_dispute.respond_by, 'YYYY-MM-DD') else '' end
    ),
    case when v_order.id is not null then '/admin/orders/' || v_order.id::text else '/admin/payments' end,
    v_order.id,
    'dispute:' || v_dispute.razorpay_dispute_id || ':' || p_event_type
  );

  return jsonb_build_object(
    'dispute_id', v_dispute.id,
    'razorpay_dispute_id', v_dispute.razorpay_dispute_id,
    'order_id', v_dispute.order_id,
    'status', v_dispute.status,
    'amount_mismatch', v_dispute.amount_mismatch
  );
end;
$$;

revoke all on function upsert_payment_dispute(text, text, text, text, integer, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function upsert_payment_dispute(text, text, text, text, integer, text, text, text, timestamptz) to service_role;

-- ------------------------------------------------------------
-- 9. Read-only reconciliation diagnostic report RPC
-- ------------------------------------------------------------
create or replace function get_payment_reconciliation_report(
  p_stale_minutes integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cutoff timestamptz := now() - make_interval(mins => greatest(coalesce(p_stale_minutes, 30), 5));
  v_stuck_prep jsonb;
  v_stuck_pending jsonb;
  v_unresolved_refunds jsonb;
  v_failed_webhooks jsonb;
  v_expired_reservations jsonb;
  v_discrepancies jsonb;
  v_duplicate_captures jsonb;
  v_open_disputes jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_stuck_prep
  from (
    select id, order_number, total, payment_creation_claimed_at, placed_at
    from orders
    where payment_provider = 'razorpay'
      and payment_status = 'pending'
      and status <> 'cancelled'
      and payment_creation_claimed_at is not null
      and payment_provider_ref is null
      and payment_creation_claimed_at <= v_cutoff
    order by payment_creation_claimed_at asc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_stuck_pending
  from (
    select id, order_number, total, payment_provider_ref, placed_at
    from orders
    where payment_provider = 'razorpay'
      and payment_status = 'pending'
      and status <> 'cancelled'
      and payment_provider_ref is not null
      and placed_at <= v_cutoff
    order by placed_at asc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_unresolved_refunds
  from (
    select r.id, r.order_id, o.order_number, r.amount, r.status,
           r.reconciliation_status, r.source, r.razorpay_refund_id, r.error_message, r.created_at
    from refunds r
    join orders o on o.id = r.order_id
    where (r.status = 'processing' and r.created_at <= v_cutoff)
       or r.reconciliation_status in ('needs_reconciliation', 'external_mismatch')
    order by r.created_at asc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_failed_webhooks
  from (
    select id, event_id, event_type, status, attempt_count, last_error,
           related_order_id, received_at, processing_started_at
    from payment_webhook_events
    where status = 'failed'
       or (status = 'processing' and processing_started_at <= v_cutoff)
    order by received_at desc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_expired_reservations
  from (
    select o.id, o.order_number, o.total, o.placed_at,
           coalesce(sum(oi.quantity), 0)::integer as reserved_units
    from orders o
    left join order_items oi on oi.order_id = o.id
    where o.status = 'pending'
      and o.payment_status = 'pending'
      and o.stock_settled_at is null
      and o.placed_at <= v_cutoff
    group by o.id, o.order_number, o.total, o.placed_at
    order by o.placed_at asc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_discrepancies
  from (
    select o.id, o.order_number, o.status, o.payment_status, o.total,
           coalesce(ref.processed_total, 0)::numeric(10,2) as refunded_total,
           o.needs_stock_review,
           case
             when coalesce(ref.processed_total, 0) > o.total then 'over_refunded'
             when o.payment_status in ('paid', 'partially_refunded', 'refunded')
                  and o.payment_provider = 'razorpay'
                  and (o.razorpay_payment_id is null or length(trim(o.razorpay_payment_id)) = 0)
               then 'paid_missing_payment_id'
             when o.status = 'cancelled' and o.payment_status = 'paid'
                  and coalesce(ref.active_refund_count, 0) = 0
               then 'cancelled_paid_unrefunded'
             when o.needs_stock_review then 'needs_stock_review'
           end as discrepancy_type
    from orders o
    left join (
      select order_id,
             sum(amount) filter (where status = 'processed') as processed_total,
             count(*) filter (where status in ('processing', 'processed')) as active_refund_count
      from refunds
      group by order_id
    ) ref on ref.order_id = o.id
    where coalesce(ref.processed_total, 0) > o.total
       or (o.payment_status in ('paid', 'partially_refunded', 'refunded')
           and o.payment_provider = 'razorpay'
           and (o.razorpay_payment_id is null or length(trim(o.razorpay_payment_id)) = 0))
       or (o.status = 'cancelled' and o.payment_status = 'paid' and coalesce(ref.active_refund_count, 0) = 0)
       or o.needs_stock_review = true
    order by o.updated_at desc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_duplicate_captures
  from (
    select pa.order_id, o.order_number, count(*)::integer as captured_attempt_count
    from payment_attempts pa
    join orders o on o.id = pa.order_id
    where pa.status = 'captured'
    group by pa.order_id, o.order_number
    having count(*) > 1
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_open_disputes
  from (
    select d.id, d.order_id, o.order_number, d.razorpay_dispute_id, d.razorpay_payment_id,
           d.status, d.phase, d.reason_code, d.amount_paise, d.currency,
           d.respond_by, d.amount_mismatch, d.discrepancy_note, d.updated_at
    from payment_disputes d
    left join orders o on o.id = d.order_id
    where d.status in ('open', 'under_review', 'action_required')
       or d.amount_mismatch = true
    order by d.respond_by asc nulls last, d.updated_at desc
    limit 50
  ) t;

  return jsonb_build_object(
    'generatedAt', now(),
    'staleThresholdMinutes', greatest(coalesce(p_stale_minutes, 30), 5),
    'summary', jsonb_build_object(
      'stuckPendingPreparations', jsonb_array_length(v_stuck_prep),
      'stuckPendingOrders', jsonb_array_length(v_stuck_pending),
      'unresolvedRefunds', jsonb_array_length(v_unresolved_refunds),
      'failedOrStuckWebhooks', jsonb_array_length(v_failed_webhooks),
      'expiredReservations', jsonb_array_length(v_expired_reservations),
      'paymentDiscrepancies', jsonb_array_length(v_discrepancies),
      'duplicatePaymentAttempts', jsonb_array_length(v_duplicate_captures),
      'openDisputes', jsonb_array_length(v_open_disputes)
    ),
    'stuckPendingPreparations', v_stuck_prep,
    'stuckPendingOrders', v_stuck_pending,
    'unresolvedRefunds', v_unresolved_refunds,
    'failedOrStuckWebhooks', v_failed_webhooks,
    'expiredReservations', v_expired_reservations,
    'paymentDiscrepancies', v_discrepancies,
    'duplicatePaymentAttempts', v_duplicate_captures,
    'openDisputes', v_open_disputes
  );
end;
$$;

revoke all on function get_payment_reconciliation_report(integer) from public, anon, authenticated;
grant execute on function get_payment_reconciliation_report(integer) to service_role;

commit;
