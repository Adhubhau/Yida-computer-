-- Migration 002: Order cancellation stock restore, unpaid order expiration,
-- coupon valid_from/valid_until checks, payment/order state consistency,
-- payment screenshot ownership validation, payment_settings.enabled enforcement,
-- and payment_audit_logs trail.
--
-- Safe, idempotent migration. DO NOT run against production without explicit approval.

-- 1. Optional valid_from column on offers + configurable payment timeout on payment_settings.
alter table public.offers
  add column if not exists valid_from text not null default '';

alter table public.payment_settings
  add column if not exists unpaid_order_timeout_minutes integer not null default 60
  check (unpaid_order_timeout_minutes >= 15 and unpaid_order_timeout_minutes <= 10080);

-- 2. Immutable payment audit log table (admin-read only).
create table if not exists public.payment_audit_logs (
  id bigserial primary key,
  order_id text not null references public.orders(order_id) on delete cascade,
  previous_payment_status text not null,
  new_payment_status text not null,
  previous_order_status text not null,
  new_order_status text not null,
  actor_id uuid,
  actor_email text not null default '',
  actor_role text not null default 'system',
  note text not null default '',
  created_at timestamptz not null default now()
);

alter table public.payment_audit_logs enable row level security;
revoke all on table public.payment_audit_logs from anon, authenticated;
grant select on table public.payment_audit_logs to authenticated;

drop policy if exists payment_audit_logs_admin_select on public.payment_audit_logs;
create policy payment_audit_logs_admin_select
  on public.payment_audit_logs
  for select
  to authenticated
  using (private.is_admin());

-- 3. Helper: parse YYYY-MM-DD / ISO date text safely without crashing on legacy free-text values.
create or replace function private.try_parse_date(p_raw text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_clean text := trim(coalesce(p_raw, ''));
begin
  if v_clean = '' then return null; end if;
  -- Accept ISO YYYY-MM-DD prefix
  if v_clean ~ '^\d{4}-\d{2}-\d{2}' then
    return substring(v_clean from 1 for 10)::date;
  end if;
  -- Attempt Postgres standard date cast for human-readable formats like "31 Dec 2026"
  return v_clean::date;
exception when others then
  return null;
end;
$$;

-- 4. Helper: validate payment proof storage path ownership.
create or replace function private.validate_payment_proof_path(
  p_uid uuid,
  p_order_id text,
  p_path text,
  p_status text
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_path text := trim(coalesce(p_path, ''));
  v_prefix text;
begin
  if v_path = '' then
    if p_status = 'uploaded' then
      raise exception 'Payment screenshot path is required for uploaded proofs.';
    end if;
    return;
  end if;

  if v_path like '%..%' or v_path ~ '[\\?#]' or left(v_path, 1) = '/' then
    raise exception 'Invalid payment screenshot path.';
  end if;

  if p_order_id is not null and p_order_id <> '' then
    v_prefix := p_uid::text || '/' || p_order_id || '/';
    if left(v_path, char_length(v_prefix)) <> v_prefix then
      raise exception 'Payment screenshot does not belong to this order and account.';
    end if;
  else
    v_prefix := p_uid::text || '/';
    if left(v_path, char_length(v_prefix)) <> v_prefix then
      raise exception 'Payment screenshot does not belong to your account.';
    end if;
  end if;
end;
$$;

-- 5. Hardened preview_coupon() checking active, valid_from, valid_until (IST), and min_order.
create or replace function public.preview_coupon(p_code text, p_subtotal integer)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_offer public.offers;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_from date;
  v_until date;
  v_discount int := 0;
begin
  if v_code = '' then
    return jsonb_build_object('ok', false, 'error', 'Enter a promo code.');
  end if;
  select * into v_offer from public.offers where upper(code) = v_code and active = true limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Coupon code is invalid or inactive.');
  end if;

  v_from := private.try_parse_date(v_offer.valid_from);
  v_until := private.try_parse_date(v_offer.valid_until);
  if v_from is not null and v_today < v_from then
    return jsonb_build_object('ok', false, 'error', format('Coupon %s is not active yet (starts %s).', v_code, v_from));
  end if;
  if v_until is not null and v_today > v_until then
    return jsonb_build_object('ok', false, 'error', format('Coupon %s has expired.', v_code));
  end if;

  if p_subtotal < v_offer.min_order then
    return jsonb_build_object('ok', false, 'error', format('Minimum order of ₹%s required for %s.', v_offer.min_order, v_code));
  end if;
  if v_offer.discount_percent <= 0 then
    return jsonb_build_object('ok', false, 'error', 'This offer does not apply a percentage discount at checkout.');
  end if;
  v_discount := least(p_subtotal, round(p_subtotal * (v_offer.discount_percent / 100.0))::int);
  return jsonb_build_object(
    'ok', true,
    'code', v_offer.code,
    'title', v_offer.title,
    'discountPercent', v_offer.discount_percent,
    'minOrder', v_offer.min_order,
    'discountAmount', v_discount,
    'validFrom', v_offer.valid_from,
    'validUntil', v_offer.valid_until
  );
end;
$$;

revoke all on function public.preview_coupon(text, integer) from public;
grant execute on function public.preview_coupon(text, integer) to anon, authenticated;

-- 6. Hardened place_order() enforcing payment_settings.enabled, coupon validity dates,
--    screenshot path ownership, and deterministic lock ordering to avoid deadlocks.
create or replace function public.place_order(
  p_cart_items jsonb,
  p_delivery_method text,
  p_shipping_address jsonb,
  p_customer_name text,
  p_customer_phone text,
  p_utr text default ''::text,
  p_screenshot_url text default ''::text,
  p_screenshot_path text default ''::text,
  p_screenshot_file_name text default ''::text,
  p_screenshot_status text default 'none'::text,
  p_coupon_code text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text;
  v_mode text;
  v_prefix text := 'YIDA';
  v_order_id text;
  v_item jsonb;
  v_pid text;
  v_qty int;
  v_prod public.products;
  v_seen text[] := '{}';
  v_items jsonb := '[]'::jsonb;
  v_mrp_total int := 0;
  v_subtotal int := 0;
  v_discount int := 0;
  v_coupon_code text := upper(trim(coalesce(p_coupon_code, '')));
  v_coupon_discount int := 0;
  v_offer public.offers;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_from date;
  v_until date;
  v_ps public.payment_settings;
  v_delivery_charge int := 0;
  v_total int := 0;
  v_utr text := upper(regexp_replace(trim(coalesce(p_utr, '')), '\s+', '', 'g'));
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '\D', '', 'g');
  v_name text := left(trim(coalesce(p_customer_name, '')), 100);
  v_init_order_status text;
  v_init_pay_status text;
  v_ss_status text := coalesce(nullif(p_screenshot_status, ''), 'none');
  v_ss_path text := left(trim(coalesce(p_screenshot_path, '')), 240);
  v_ss_url text := left(trim(coalesce(p_screenshot_url, '')), 500);
  v_events jsonb;
  v_now timestamptz := now();
  v_rand text;
  v_unit_mrp int;
begin
  if v_uid is null then raise exception 'Please sign in to place an order.'; end if;

  -- Enforce admin payment_settings.enabled flag on the backend.
  select * into v_ps from public.payment_settings where id = 'public';
  if not found or not v_ps.enabled then
    raise exception 'Online checkout is currently disabled by the store. Please contact Sales on 9921949444.';
  end if;

  select coalesce(email, '') into v_email from auth.users where id = v_uid;
  if v_email = '' then v_email := 'customer@yidacomputers.local'; end if;
  if p_delivery_method not in ('Home delivery', 'Store pickup') then raise exception 'Invalid delivery method.'; end if;
  v_mode := p_delivery_method;
  if v_mode = 'Home delivery' then
    if p_shipping_address is null or jsonb_typeof(p_shipping_address) <> 'object' then
      raise exception 'Delivery address is required for Home delivery.';
    end if;
    if char_length(coalesce(p_shipping_address->>'line1', '')) < 5
       or char_length(coalesce(p_shipping_address->>'city', '')) < 2
       or char_length(coalesce(p_shipping_address->>'state', '')) < 2
       or coalesce(p_shipping_address->>'pincode', '') !~ '^\d{6}$' then
      raise exception 'Please provide a complete delivery address with a 6-digit PIN code.';
    end if;
  end if;
  if char_length(v_phone) < 10 or char_length(v_phone) > 15 then raise exception 'Enter a valid 10-digit mobile number.'; end if;
  if char_length(v_name) < 2 then raise exception 'Enter your full name.'; end if;
  if p_cart_items is null or jsonb_typeof(p_cart_items) <> 'array' or jsonb_array_length(p_cart_items) = 0 then
    raise exception 'Your cart is empty.';
  end if;
  if jsonb_array_length(p_cart_items) > 30 then raise exception 'Too many distinct items in one order (max 30).'; end if;
  if v_utr <> '' and (char_length(v_utr) < 6 or char_length(v_utr) > 40 or v_utr !~ '^[A-Z0-9\-_]+$') then
    raise exception 'Enter a valid UTR / transaction ID (6–40 chars).';
  end if;
  if v_ss_status not in ('none', 'uploaded', 'external_url', 'storage_pending_setup') then v_ss_status := 'none'; end if;
  if v_ss_url <> '' and v_ss_url !~ '^https://[^\s<>"''`]+$' then
    raise exception 'Payment screenshot URL must be a valid https:// link.';
  end if;

  -- Validate screenshot storage path belongs to the caller.
  perform private.validate_payment_proof_path(v_uid, null, v_ss_path, v_ss_status);

  -- Lock products in deterministic sorted ID order to prevent deadlocks under concurrency.
  for v_item in
    select elem
    from jsonb_array_elements(p_cart_items) as elem
    order by coalesce(elem->>'id', '')
  loop
    v_pid := trim(coalesce(v_item->>'id', ''));
    v_qty := greatest(0, least(50, floor(coalesce((v_item->>'qty')::numeric, 0))::int));
    if v_pid = '' or v_qty < 1 then raise exception 'Invalid cart item quantity.'; end if;
    if v_pid = any(v_seen) then raise exception 'Duplicate product in cart.'; end if;
    v_seen := array_append(v_seen, v_pid);

    select * into v_prod from public.products where id = v_pid for update;
    if not found or not v_prod.active then raise exception 'A product in your cart is no longer available.'; end if;
    if v_prod.stock < v_qty then
      raise exception 'Insufficient stock for "%". Available: %.', v_prod.name, v_prod.stock;
    end if;

    update public.products
      set stock = stock - v_qty, rev = rev + 1, updated_at = v_now
      where id = v_pid;

    v_unit_mrp := greatest(v_prod.mrp, v_prod.price);
    v_mrp_total := v_mrp_total + (v_unit_mrp * v_qty);
    v_subtotal := v_subtotal + (v_prod.price * v_qty);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_prod.id,
      'sku', v_prod.sku,
      'name', v_prod.name,
      'price', v_prod.price,
      'mrp', v_unit_mrp,
      'qty', v_qty,
      'lineTotal', v_prod.price * v_qty,
      'image', coalesce(v_prod.images[1], '')
    ));
  end loop;
  v_discount := greatest(0, v_mrp_total - v_subtotal);

  -- Authoritative server-side coupon validation (active + valid_from + valid_until + min_order)
  if v_coupon_code <> '' then
    select * into v_offer from public.offers where upper(code) = v_coupon_code and active = true limit 1;
    if not found then raise exception 'Coupon code "%" is invalid or inactive.', v_coupon_code; end if;
    v_from := private.try_parse_date(v_offer.valid_from);
    v_until := private.try_parse_date(v_offer.valid_until);
    if v_from is not null and v_today < v_from then
      raise exception 'Coupon "%" is not active yet (starts %).', v_coupon_code, v_from;
    end if;
    if v_until is not null and v_today > v_until then
      raise exception 'Coupon "%" has expired.', v_coupon_code;
    end if;
    if v_subtotal < v_offer.min_order then
      raise exception 'Minimum order of ₹% required for coupon "%".', v_offer.min_order, v_coupon_code;
    end if;
    if v_offer.discount_percent > 0 then
      v_coupon_discount := least(v_subtotal, round(v_subtotal * (v_offer.discount_percent / 100.0))::int);
    end if;
  else
    v_coupon_code := '';
  end if;

  if v_mode = 'Home delivery' and v_ps.delivery_charge > 0 then
    if v_ps.free_delivery_above > 0 and (v_subtotal - v_coupon_discount) >= v_ps.free_delivery_above then
      v_delivery_charge := 0;
    else
      v_delivery_charge := v_ps.delivery_charge;
    end if;
  end if;

  v_total := greatest(0, v_subtotal - v_coupon_discount) + v_delivery_charge;
  select coalesce(nullif(upper(regexp_replace(order_prefix, '[^A-Za-z0-9]', '', 'g')), ''), 'YIDA')
    into v_prefix from public.admin_settings where id = 'default';
  v_prefix := coalesce(nullif(v_prefix, ''), 'YIDA');
  v_rand := upper(substring(md5(random()::text || clock_timestamp()::text || v_uid::text) from 1 for 6));
  v_order_id := left(v_prefix, 8) || '-' || to_char(v_now at time zone 'Asia/Kolkata', 'YYYYMMDD') || '-' || v_rand;

  if v_utr <> '' then v_init_pay_status := 'Submitted'; v_init_order_status := 'Payment Verification';
  else v_init_pay_status := 'Pending'; v_init_order_status := 'Pending'; end if;

  v_events := jsonb_build_array(jsonb_build_object(
    'status', v_init_order_status,
    'note', case when v_utr <> '' then format('Order placed. Payment proof submitted (UTR: %s) — pending manual verification.', v_utr) else 'Order placed. Awaiting UPI payment & UTR submission.' end,
    'by', 'Customer', 'at', v_now
  ));

  insert into public.orders (
    order_id, customer_id, customer_name, customer_email, customer_phone,
    delivery_method, shipping_address, items, mrp_total, subtotal, discount,
    coupon_code, coupon_discount, delivery_charge, total, status, payment_status, created_at, updated_at
  ) values (
    v_order_id, v_uid, v_name, v_email, v_phone,
    v_mode, case when v_mode = 'Home delivery' then p_shipping_address else null end,
    v_items, v_mrp_total, v_subtotal, v_discount,
    v_coupon_code, v_coupon_discount, v_delivery_charge, v_total, v_init_order_status, v_init_pay_status, v_now, v_now
  );

  insert into public.payments (
    order_id, customer_id, method, amount, upi_id, utr,
    screenshot_url, screenshot_path, screenshot_file_name, screenshot_status,
    status, submitted_at, created_at, updated_at
  ) values (
    v_order_id, v_uid, 'UPI QR', v_total, coalesce(v_ps.upi_id, ''), v_utr,
    v_ss_url, v_ss_path,
    left(coalesce(p_screenshot_file_name, ''), 160), v_ss_status,
    v_init_pay_status, case when v_utr <> '' then v_now else null end, v_now, v_now
  );

  insert into public.order_tracking (
    order_id, customer_id, delivery_method, current_status, payment_status, events, updated_at
  ) values (
    v_order_id, v_uid, v_mode, v_init_order_status, v_init_pay_status, v_events, v_now
  );

  insert into public.carts (user_id, items, updated_at) values (v_uid, '[]'::jsonb, v_now)
  on conflict (user_id) do update set items = '[]'::jsonb, updated_at = v_now;

  update public.store_config set version = (extract(epoch from clock_timestamp()) * 1000)::bigint, updated_at = v_now where id = 'public';

  return jsonb_build_object(
    'orderId', v_order_id, 'customerId', v_uid, 'customerName', v_name, 'customerEmail', v_email,
    'customerPhone', v_phone, 'deliveryMethod', v_mode,
    'shippingAddress', case when v_mode = 'Home delivery' then p_shipping_address else null end,
    'items', v_items, 'mrpTotal', v_mrp_total, 'subtotal', v_subtotal, 'discount', v_discount,
    'couponCode', v_coupon_code, 'couponDiscount', v_coupon_discount, 'deliveryCharge', v_delivery_charge,
    'total', v_total, 'status', v_init_order_status, 'paymentStatus', v_init_pay_status,
    'createdAt', (extract(epoch from v_now) * 1000)::bigint
  );
end;
$$;

-- 7. Hardened customer_cancel_order() with atomic ONE-TIME stock restoration,
--    payment state sync, audit log, and catalog version bump.
create or replace function public.customer_cancel_order(
  p_order_id text,
  p_reason text default 'Cancelled by customer'::text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_order public.orders;
  v_pay public.payments;
  v_item jsonb;
  v_next_pay_status text;
  v_restored boolean := false;
  v_reason text := left(coalesce(nullif(trim(p_reason), ''), 'Cancelled by customer'), 400);
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  select * into v_order from public.orders where order_id = p_order_id for update;
  if not found or v_order.customer_id <> v_uid then
    raise exception 'Order not found under your account.';
  end if;
  if v_order.status not in ('Pending', 'Payment Verification') then
    raise exception 'This order can no longer be cancelled online. Please contact Sales on 9921949444.';
  end if;

  select * into v_pay from public.payments where order_id = p_order_id for update;

  -- Restore stock atomically exactly once.
  if not v_order.stock_restored then
    for v_item in
      select elem
      from jsonb_array_elements(v_order.items) as elem
      order by coalesce(elem->>'id', '')
    loop
      update public.products
        set stock = least(100000, stock + greatest(0, coalesce((v_item->>'qty')::int, 0))),
            rev = rev + 1,
            updated_at = v_now
        where id = (v_item->>'id');
    end loop;
    v_restored := true;
    update public.store_config
      set version = (extract(epoch from clock_timestamp()) * 1000)::bigint, updated_at = v_now
      where id = 'public';
  end if;

  -- Keep payment status consistent with cancelled order.
  if v_pay.order_id is not null then
    v_next_pay_status := case
      when v_pay.status = 'Verified' then 'Refund Pending'
      when v_pay.status = 'Refunded' then 'Refunded'
      else 'Rejected'
    end;
    update public.payments
      set status = v_next_pay_status,
          admin_note = case when admin_note = '' then 'Order cancelled by customer.' else admin_note end,
          updated_at = v_now
      where order_id = p_order_id;

    insert into public.payment_audit_logs (
      order_id, previous_payment_status, new_payment_status,
      previous_order_status, new_order_status, actor_id, actor_role, note
    ) values (
      p_order_id, v_pay.status, v_next_pay_status,
      v_order.status, 'Cancelled', v_uid, 'customer', v_reason
    );
  else
    v_next_pay_status := 'Rejected';
  end if;

  update public.orders
    set status = 'Cancelled',
        payment_status = v_next_pay_status,
        cancel_reason = v_reason,
        stock_restored = stock_restored or v_restored,
        updated_at = v_now
    where order_id = p_order_id;

  update public.order_tracking
    set current_status = 'Cancelled',
        payment_status = v_next_pay_status,
        events = events || jsonb_build_array(jsonb_build_object(
          'status', 'Cancelled',
          'note', format('Cancelled by customer: %s%s', v_reason, case when v_restored then ' (reserved stock restored).' else '' end),
          'by', 'Customer', 'at', v_now
        )),
        updated_at = v_now
    where order_id = p_order_id;

  return true;
end;
$$;

-- 8. Hardened resubmit_payment_proof() validating exact order+uid storage path ownership.
create or replace function public.resubmit_payment_proof(
  p_order_id text,
  p_utr text,
  p_screenshot_url text default ''::text,
  p_screenshot_path text default ''::text,
  p_screenshot_file_name text default ''::text,
  p_screenshot_status text default 'none'::text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_order public.orders;
  v_pay public.payments;
  v_utr text := upper(regexp_replace(trim(coalesce(p_utr, '')), '\s+', '', 'g'));
  v_ss_status text := coalesce(nullif(p_screenshot_status, ''), 'none');
  v_ss_path text := left(trim(coalesce(p_screenshot_path, '')), 240);
  v_ss_url text := left(trim(coalesce(p_screenshot_url, '')), 500);
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if char_length(v_utr) < 6 or char_length(v_utr) > 40 or v_utr !~ '^[A-Z0-9\-_]+$' then
    raise exception 'Enter a valid UTR / transaction ID (6–40 chars).';
  end if;
  if v_ss_status not in ('none', 'uploaded', 'external_url', 'storage_pending_setup') then v_ss_status := 'none'; end if;
  if v_ss_url <> '' and v_ss_url !~ '^https://[^\s<>"''`]+$' then
    raise exception 'Payment screenshot URL must be a valid https:// link.';
  end if;

  select * into v_order from public.orders where order_id = p_order_id for update;
  if not found or v_order.customer_id <> v_uid then
    raise exception 'Order not found under your account.';
  end if;
  if v_order.status in ('Cancelled', 'Returned', 'Refund Pending', 'Refunded') then
    raise exception 'Payment proof cannot be submitted for a % order.', v_order.status;
  end if;
  select * into v_pay from public.payments where order_id = p_order_id for update;
  if v_pay.status not in ('Pending', 'Rejected') then
    raise exception 'Payment proof can only be submitted when status is Pending or Rejected.';
  end if;

  -- Enforce that uploaded screenshot belongs to this exact customer AND order ID.
  perform private.validate_payment_proof_path(v_uid, p_order_id, v_ss_path, v_ss_status);

  update public.payments
    set utr = v_utr,
        screenshot_url = v_ss_url,
        screenshot_path = v_ss_path,
        screenshot_file_name = left(coalesce(p_screenshot_file_name, ''), 160),
        screenshot_status = v_ss_status,
        status = 'Submitted',
        submitted_at = v_now,
        updated_at = v_now
    where order_id = p_order_id;

  update public.orders
    set status = 'Payment Verification', payment_status = 'Submitted', updated_at = v_now
    where order_id = p_order_id;

  update public.order_tracking
    set current_status = 'Payment Verification', payment_status = 'Submitted',
        events = events || jsonb_build_array(jsonb_build_object(
          'status', 'Payment Verification',
          'note', format('Payment proof submitted (UTR: %s) — pending manual verification.', v_utr),
          'by', 'Customer', 'at', v_now
        )),
        updated_at = v_now
    where order_id = p_order_id;

  insert into public.payment_audit_logs (
    order_id, previous_payment_status, new_payment_status,
    previous_order_status, new_order_status, actor_id, actor_role, note
  ) values (
    p_order_id, v_pay.status, 'Submitted',
    v_order.status, 'Payment Verification', v_uid, 'customer', 'Resubmitted UTR: ' || v_utr
  );

  return jsonb_build_object('ok', true, 'utr', v_utr);
end;
$$;

-- 9. Hardened admin_verify_payment() preventing Cancelled+Verified & logging audit trail.
create or replace function public.admin_verify_payment(
  p_order_id text,
  p_decision text,
  p_admin_note text default ''::text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_uid uuid := (select auth.uid());
  v_admin_email text;
  v_order public.orders;
  v_pay public.payments;
  v_next_order_status text;
  v_note text := left(trim(coalesce(p_admin_note, '')), 500);
  v_now timestamptz := now();
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  if p_decision not in ('Verified', 'Rejected', 'Refunded') then raise exception 'Invalid payment verification decision.'; end if;
  select coalesce(email, 'Admin') into v_admin_email from auth.users where id = v_admin_uid;
  select * into v_order from public.orders where order_id = p_order_id for update;
  select * into v_pay from public.payments where order_id = p_order_id for update;
  if v_order.order_id is null or v_pay.order_id is null then raise exception 'Order or payment record not found.'; end if;
  if v_pay.status = p_decision then return true; end if;

  -- Prevent inconsistent order/payment states.
  if p_decision = 'Verified' and v_order.status in ('Cancelled', 'Returned', 'Refund Pending', 'Refunded') then
    raise exception 'Cannot verify payment for a "%" order.', v_order.status;
  end if;
  if (v_pay.status = 'Pending' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Submitted' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Verified' and p_decision <> 'Refunded')
     or (v_pay.status = 'Refund Pending' and p_decision <> 'Refunded')
     or (v_pay.status = 'Rejected' and p_decision <> 'Verified')
     or v_pay.status = 'Refunded' then
    raise exception 'Cannot change payment status from "%" to "%".', v_pay.status, p_decision;
  end if;

  v_next_order_status := v_order.status;
  if p_decision = 'Verified' and v_order.status in ('Pending', 'Payment Verification') then
    v_next_order_status := 'Confirmed';
  elsif p_decision = 'Refunded' then
    v_next_order_status := 'Refunded';
  end if;

  update public.payments
    set status = p_decision, verified_by = left(v_admin_email, 200),
        verified_at = v_now, admin_note = v_note, updated_at = v_now
    where order_id = p_order_id;

  update public.orders
    set payment_status = p_decision, status = v_next_order_status,
        admin_note = case when v_note <> '' then v_note else admin_note end,
        updated_at = v_now
    where order_id = p_order_id;

  update public.order_tracking
    set current_status = v_next_order_status, payment_status = p_decision,
        events = events || jsonb_build_array(jsonb_build_object(
          'status', v_next_order_status,
          'note', format('Payment %s%s', p_decision, case when v_note <> '' then ' — ' || v_note else '' end),
          'by', v_admin_email, 'at', v_now
        )),
        updated_at = v_now
    where order_id = p_order_id;

  insert into public.payment_audit_logs (
    order_id, previous_payment_status, new_payment_status,
    previous_order_status, new_order_status, actor_id, actor_email, actor_role, note
  ) values (
    p_order_id, v_pay.status, p_decision,
    v_order.status, v_next_order_status, v_admin_uid, left(v_admin_email, 200), 'admin', v_note
  );

  return true;
end;
$$;

-- 10. Server-side unpaid order expiration RPC (safe to run via pg_cron or scheduled Edge Function).
--     Never touches Verified payments or Confirmed/Processing/Packed/Shipped/Delivered orders.
create or replace function public.expire_unpaid_orders(p_timeout_minutes integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_timeout int;
  v_cutoff timestamptz;
  v_ord record;
  v_item jsonb;
  v_expired_count int := 0;
  v_now timestamptz := now();
begin
  -- Restrict manual invocation to verified admins or server-side privileged cron context.
  if (select auth.uid()) is not null and not private.is_admin() then
    raise exception 'Admin authorization required.';
  end if;

  select coalesce(p_timeout_minutes, unpaid_order_timeout_minutes, 60)
    into v_timeout
    from public.payment_settings
    where id = 'public';
  v_timeout := greatest(15, least(10080, coalesce(v_timeout, 60)));
  v_cutoff := v_now - make_interval(mins => v_timeout);

  for v_ord in
    select o.*
    from public.orders o
    join public.payments p on p.order_id = o.order_id
    where o.status = 'Pending'
      and p.status = 'Pending'
      and o.created_at <= v_cutoff
      and o.stock_restored = false
    for update of o skip locked
  loop
    for v_item in
      select elem
      from jsonb_array_elements(v_ord.items) as elem
      order by coalesce(elem->>'id', '')
    loop
      update public.products
        set stock = least(100000, stock + greatest(0, coalesce((v_item->>'qty')::int, 0))),
            rev = rev + 1,
            updated_at = v_now
        where id = (v_item->>'id');
    end loop;

    update public.orders
      set status = 'Cancelled',
          payment_status = 'Rejected',
          cancel_reason = format('Auto-expired: unpaid after %s minutes.', v_timeout),
          stock_restored = true,
          updated_at = v_now
      where order_id = v_ord.order_id;

    update public.payments
      set status = 'Rejected',
          admin_note = format('Auto-expired after %s minutes without payment proof.', v_timeout),
          updated_at = v_now
      where order_id = v_ord.order_id;

    update public.order_tracking
      set current_status = 'Cancelled',
          payment_status = 'Rejected',
          events = events || jsonb_build_array(jsonb_build_object(
            'status', 'Cancelled',
            'note', format('Order expired automatically after %s minutes without payment; reserved stock restored.', v_timeout),
            'by', 'System', 'at', v_now
          )),
          updated_at = v_now
      where order_id = v_ord.order_id;

    insert into public.payment_audit_logs (
      order_id, previous_payment_status, new_payment_status,
      previous_order_status, new_order_status, actor_role, note
    ) values (
      v_ord.order_id, 'Pending', 'Rejected',
      'Pending', 'Cancelled', 'system',
      format('Auto-expired after %s minutes', v_timeout)
    );

    v_expired_count := v_expired_count + 1;
  end loop;

  if v_expired_count > 0 then
    update public.store_config
      set version = (extract(epoch from clock_timestamp()) * 1000)::bigint, updated_at = v_now
      where id = 'public';
  end if;

  return jsonb_build_object('ok', true, 'expiredCount', v_expired_count, 'timeoutMinutes', v_timeout);
end;
$$;

revoke all on function public.expire_unpaid_orders(integer) from public, anon;
grant execute on function public.expire_unpaid_orders(integer) to authenticated;
