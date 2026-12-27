-- Migration 004: Refund Pending payment_status constraints, storage object existence
-- check for payment proofs, complete manual payment/order state machine hardening,
-- admin_update_order() payment sync + sorted locking, and ai_usage_limits retention cleanup.
--
-- Safe, idempotent migration. DO NOT run against production without explicit approval.
-- Preserves all existing records, products, orders, payments, and migration history (001-003).

-- 1. Pre-check & update payment status CHECK constraints to permit 'Refund Pending'
--    across orders, payments, and order_tracking so cancelling a Verified order never fails.
do $$
declare
  v_bad int;
begin
  select count(*) into v_bad
    from public.orders
    where payment_status not in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded');
  if v_bad > 0 then
    raise exception 'Pre-check failed: % rows in public.orders have unexpected payment_status.', v_bad;
  end if;

  select count(*) into v_bad
    from public.payments
    where status not in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded');
  if v_bad > 0 then
    raise exception 'Pre-check failed: % rows in public.payments have unexpected status.', v_bad;
  end if;

  select count(*) into v_bad
    from public.order_tracking
    where payment_status not in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded');
  if v_bad > 0 then
    raise exception 'Pre-check failed: % rows in public.order_tracking have unexpected payment_status.', v_bad;
  end if;
end $$;

alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders add constraint orders_payment_status_check
  check (payment_status in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded'));

alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded'));

alter table public.order_tracking drop constraint if exists order_tracking_payment_status_check;
alter table public.order_tracking add constraint order_tracking_payment_status_check
  check (payment_status in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded'));

-- 2. Harden private.validate_payment_proof_path() to validate extension AND verify
--    the uploaded object actually exists inside the private payment-proofs bucket.
create or replace function private.validate_payment_proof_path(
  p_uid uuid,
  p_order_id text,
  p_path text,
  p_status text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_path text := trim(coalesce(p_path, ''));
  v_prefix text;
  v_exists boolean;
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

  if lower(v_path) !~ '\.(jpg|jpeg|png|webp)$' then
    raise exception 'Payment screenshot must be a JPG, PNG, or WEBP image.';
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

  if p_status = 'uploaded' then
    select exists (
      select 1
      from storage.objects
      where bucket_id = 'payment-proofs'
        and name = v_path
    ) into v_exists;
    if not v_exists then
      raise exception 'Uploaded payment screenshot file was not found in private storage. Please upload again.';
    end if;
  end if;
end;
$$;

revoke all on function private.validate_payment_proof_path(uuid, text, text, text) from public, anon;

-- 3. Harden public.admin_verify_payment() for full manual UPI QR payment state machine:
--    Pending -> Verified | Rejected
--    Submitted -> Verified | Rejected
--    Rejected -> Verified
--    Verified -> Refund Pending | Refunded
--    Refund Pending -> Refunded
--    (No automatic bank refunds — admin records manual refund initiation/completion.)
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
  if p_decision not in ('Verified', 'Rejected', 'Refund Pending', 'Refunded') then
    raise exception 'Invalid payment verification decision.';
  end if;

  select coalesce(email, 'Admin') into v_admin_email from auth.users where id = v_admin_uid;
  select * into v_order from public.orders where order_id = p_order_id for update;
  select * into v_pay from public.payments where order_id = p_order_id for update;
  if v_order.order_id is null or v_pay.order_id is null then
    raise exception 'Order or payment record not found.';
  end if;

  -- Idempotent no-op to prevent duplicate audit events
  if v_pay.status = p_decision then
    return true;
  end if;

  -- Block Cancelled + Verified or verifying after return/refund
  if p_decision = 'Verified' and v_order.status in ('Cancelled', 'Returned', 'Refund Pending', 'Refunded') then
    raise exception 'Cannot verify payment for a "%" order.', v_order.status;
  end if;

  -- Enforce strict transition matrix
  if (v_pay.status = 'Pending' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Submitted' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Rejected' and p_decision <> 'Verified')
     or (v_pay.status = 'Verified' and p_decision not in ('Refund Pending', 'Refunded'))
     or (v_pay.status = 'Refund Pending' and p_decision <> 'Refunded')
     or v_pay.status = 'Refunded' then
    raise exception 'Cannot change payment status from "%" to "%".', v_pay.status, p_decision;
  end if;

  if p_decision in ('Refund Pending', 'Refunded')
     and v_order.status not in ('Cancelled', 'Returned', 'Refund Pending', 'Delivered', 'Confirmed', 'Processing', 'Packed') then
    raise exception 'Cannot mark payment as "%" while order is "%".', p_decision, v_order.status;
  end if;

  v_next_order_status := v_order.status;
  if p_decision = 'Verified' and v_order.status in ('Pending', 'Payment Verification') then
    v_next_order_status := 'Confirmed';
  elsif p_decision = 'Refund Pending' and v_order.status not in ('Cancelled', 'Returned') then
    v_next_order_status := 'Refund Pending';
  elsif p_decision = 'Refunded' then
    v_next_order_status := 'Refunded';
  end if;

  update public.payments
    set status = p_decision,
        verified_by = left(v_admin_email, 200),
        verified_at = v_now,
        admin_note = v_note,
        updated_at = v_now
    where order_id = p_order_id;

  update public.orders
    set payment_status = p_decision,
        status = v_next_order_status,
        admin_note = case when v_note <> '' then v_note else admin_note end,
        updated_at = v_now
    where order_id = p_order_id;

  update public.order_tracking
    set current_status = v_next_order_status,
        payment_status = p_decision,
        events = events || jsonb_build_array(jsonb_build_object(
          'status', v_next_order_status,
          'note', format('Payment %s%s', p_decision, case when v_note <> '' then ' — ' || v_note else '' end),
          'by', v_admin_email,
          'at', v_now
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

revoke all on function public.admin_verify_payment(text, text, text) from public, anon;
grant execute on function public.admin_verify_payment(text, text, text) to authenticated;

-- 4. Harden public.admin_update_order() with payment row lock, transition checks,
--    sorted product stock restore, and payment/order synchronization on cancellation.
create or replace function public.admin_update_order(
  p_order_id text,
  p_status text default null,
  p_cancel_reason text default null,
  p_admin_note text default null,
  p_courier_name text default null,
  p_tracking_number text default null,
  p_tracking_url text default '',
  p_estimated_delivery text default null,
  p_restore_stock boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_uid uuid := (select auth.uid());
  v_admin_email text;
  v_order public.orders;
  v_pay public.payments;
  v_next_status text;
  v_next_pay_status text;
  v_courier text;
  v_track_no text;
  v_track_url text;
  v_eta text;
  v_note text;
  v_cancel_reason text;
  v_restored boolean := false;
  v_item jsonb;
  v_now timestamptz := now();
  v_ev_note text;
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  select coalesce(email, 'Admin') into v_admin_email from auth.users where id = v_admin_uid;
  select * into v_order from public.orders where order_id = p_order_id for update;
  if not found then raise exception 'Order not found.'; end if;
  select * into v_pay from public.payments where order_id = p_order_id for update;

  v_next_status := coalesce(nullif(trim(p_status), ''), v_order.status);
  v_next_pay_status := coalesce(v_pay.status, v_order.payment_status);

  if v_next_status not in (
    'Pending', 'Payment Verification', 'Confirmed', 'Processing', 'Packed',
    'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled',
    'Return Requested', 'Returned', 'Refund Pending', 'Refunded'
  ) then
    raise exception 'Invalid order status "%".', v_next_status;
  end if;

  -- Prevent reopening terminal orders into active fulfillment
  if v_order.status in ('Cancelled', 'Refunded') and v_next_status <> v_order.status
     and not (v_order.status = 'Cancelled' and v_next_status in ('Refund Pending', 'Refunded')) then
    raise exception 'Cannot change order status from "%" to "%".', v_order.status, v_next_status;
  end if;

  if v_next_status = 'Refunded' and v_pay.status not in ('Verified', 'Refund Pending', 'Refunded') then
    raise exception 'Cannot mark order Refunded when payment status is "%".', v_pay.status;
  end if;

  v_courier := left(trim(coalesce(p_courier_name, v_order.courier_name)), 100);
  v_track_no := left(trim(coalesce(p_tracking_number, v_order.tracking_number)), 100);
  v_track_url := left(trim(coalesce(p_tracking_url, v_order.tracking_url)), 500);
  v_eta := left(trim(coalesce(p_estimated_delivery, v_order.estimated_delivery)), 80);
  v_note := left(trim(coalesce(p_admin_note, v_order.admin_note)), 800);
  v_cancel_reason := left(trim(coalesce(p_cancel_reason, v_order.cancel_reason)), 400);

  if v_track_url <> '' and v_track_url !~ '^https://[^\s<>"''`]+$' then
    raise exception 'Tracking URL must be a valid https:// link.';
  end if;

  -- Restore stock atomically exactly once in deterministic sorted product ID order
  if p_restore_stock and v_next_status = 'Cancelled' and not v_order.stock_restored then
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

  -- Keep payment status consistent when admin cancels or marks refund complete
  if v_next_status = 'Cancelled' and v_pay.order_id is not null and v_order.status <> 'Cancelled' then
    v_next_pay_status := case
      when v_pay.status = 'Verified' then 'Refund Pending'
      when v_pay.status = 'Refunded' then 'Refunded'
      else 'Rejected'
    end;
    if v_next_pay_status <> v_pay.status then
      update public.payments
        set status = v_next_pay_status,
            admin_note = case when v_note <> '' then left(v_note, 500) else 'Order cancelled by admin.' end,
            updated_at = v_now
        where order_id = p_order_id;
      insert into public.payment_audit_logs (
        order_id, previous_payment_status, new_payment_status,
        previous_order_status, new_order_status, actor_id, actor_email, actor_role, note
      ) values (
        p_order_id, v_pay.status, v_next_pay_status,
        v_order.status, v_next_status, v_admin_uid, left(v_admin_email, 200), 'admin',
        coalesce(nullif(v_cancel_reason, ''), 'Cancelled by admin')
      );
    end if;
  elsif v_next_status = 'Refunded' and v_pay.order_id is not null and v_pay.status <> 'Refunded' then
    v_next_pay_status := 'Refunded';
    update public.payments
      set status = 'Refunded',
          verified_by = left(v_admin_email, 200),
          verified_at = v_now,
          admin_note = case when v_note <> '' then left(v_note, 500) else 'Manual refund completed.' end,
          updated_at = v_now
      where order_id = p_order_id;
    insert into public.payment_audit_logs (
      order_id, previous_payment_status, new_payment_status,
      previous_order_status, new_order_status, actor_id, actor_email, actor_role, note
    ) values (
      p_order_id, v_pay.status, 'Refunded',
      v_order.status, v_next_status, v_admin_uid, left(v_admin_email, 200), 'admin',
      coalesce(nullif(v_note, ''), 'Manual refund completed')
    );
  end if;

  update public.orders set
    status = v_next_status,
    payment_status = v_next_pay_status,
    cancel_reason = v_cancel_reason,
    admin_note = v_note,
    courier_name = v_courier,
    tracking_number = v_track_no,
    tracking_url = v_track_url,
    estimated_delivery = v_eta,
    stock_restored = stock_restored or v_restored,
    updated_at = v_now
  where order_id = p_order_id;

  v_ev_note := 'Status updated to ' || v_next_status;
  if v_next_status = 'Cancelled' and v_cancel_reason <> '' then
    v_ev_note := v_ev_note || ' — Reason: ' || v_cancel_reason;
  elsif v_track_no <> '' then
    v_ev_note := v_ev_note || ' (' || coalesce(nullif(v_courier, ''), 'Courier') || ': ' || v_track_no || ')';
  end if;

  if v_next_status <> v_order.status
     or v_next_pay_status <> v_order.payment_status
     or v_track_no <> v_order.tracking_number
     or v_courier <> v_order.courier_name then
    update public.order_tracking set
      current_status = v_next_status,
      payment_status = v_next_pay_status,
      courier_name = v_courier,
      tracking_number = v_track_no,
      tracking_url = v_track_url,
      estimated_delivery = v_eta,
      events = events || jsonb_build_array(jsonb_build_object(
        'status', v_next_status,
        'note', left(v_ev_note, 300),
        'by', v_admin_email,
        'at', v_now
      )),
      updated_at = v_now
    where order_id = p_order_id;
  end if;

  return jsonb_build_object(
    'orderId', p_order_id,
    'status', v_next_status,
    'paymentStatus', v_next_pay_status,
    'stockRestored', (v_order.stock_restored or v_restored),
    'restoredNow', v_restored
  );
end;
$$;

revoke all on function public.admin_update_order(text, text, text, text, text, text, text, text, boolean) from public, anon;
grant execute on function public.admin_update_order(text, text, text, text, text, text, text, text, boolean) to authenticated;

-- 5. Retention cleanup for ai_usage_limits (never deletes current-day records).
create or replace function public.cleanup_old_ai_usage_limits(p_keep_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep integer := greatest(7, least(365, coalesce(p_keep_days, 90)));
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_deleted integer := 0;
begin
  if (select auth.uid()) is not null and not private.is_admin() then
    raise exception 'Admin authorization required.';
  end if;
  delete from public.ai_usage_limits
    where window_date < v_today - v_keep
      and window_date < v_today;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_old_ai_usage_limits(integer) from public, anon, authenticated;
grant execute on function public.cleanup_old_ai_usage_limits(integer) to service_role;
