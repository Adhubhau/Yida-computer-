-- Migration 001: Customer database column security & immutable system fields
-- Safe, idempotent migration. DO NOT run against production without explicit approval.
-- Preserves Admin access and existing customer profile/address/wishlist editing.

-- 1. Restrict authenticated UPDATE privilege to strictly user-editable columns only.
revoke update on table public.customers from authenticated;
grant update (name, phone, addresses, wishlist, updated_at) on table public.customers to authenticated;

-- 2. Database-side guard trigger preventing non-admins from mutating protected system columns
--    even via INSERT ... ON CONFLICT or future policy changes.
create or replace function private.guard_customer_protected_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Allow server-side privileged roles (postgres/service_role) and verified admins.
  if (select auth.uid()) is null or private.is_admin() then
    return new;
  end if;

  -- On INSERT, enforce safe defaults for system-managed fields.
  if tg_op = 'INSERT' then
    new.id := (select auth.uid());
    new.login_count := 1;
    new.last_login_at := now();
    new.created_at := now();
    new.updated_at := now();
    select coalesce(u.email, new.email),
           coalesce(u.raw_app_meta_data->>'provider', 'email')
      into new.email, new.provider
      from auth.users u
      where u.id = (select auth.uid());
    return new;
  end if;

  -- On UPDATE, prevent changing any protected identity or analytics column.
  if new.id is distinct from old.id
     or new.email is distinct from old.email
     or new.provider is distinct from old.provider
     or new.login_count is distinct from old.login_count
     or new.last_login_at is distinct from old.last_login_at
     or new.created_at is distinct from old.created_at then
    raise exception 'Protected customer fields cannot be modified directly.';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.guard_customer_protected_fields() from public, anon;

drop trigger if exists trg_guard_customer_protected_fields on public.customers;
create trigger trg_guard_customer_protected_fields
  before insert or update on public.customers
  for each row execute function private.guard_customer_protected_fields();

-- 3. Secure server-side RPC for customer profile updates (preferred API surface).
create or replace function public.update_customer_profile(
  p_name text default null,
  p_phone text default null,
  p_addresses jsonb default null,
  p_wishlist text[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.customers;
  v_phone text;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_phone is not null then
    v_phone := regexp_replace(trim(p_phone), '\D', '', 'g');
    if v_phone <> '' and (char_length(v_phone) < 10 or char_length(v_phone) > 15) then
      raise exception 'Enter a valid 10-digit mobile number.';
    end if;
  end if;

  if p_addresses is not null and jsonb_typeof(p_addresses) <> 'array' then
    raise exception 'Addresses must be an array.';
  end if;

  update public.customers
    set name = case when p_name is not null then left(trim(p_name), 100) else name end,
        phone = case when p_phone is not null then v_phone else phone end,
        addresses = case when p_addresses is not null then p_addresses else addresses end,
        wishlist = case when p_wishlist is not null then p_wishlist[1:100] else wishlist end,
        updated_at = now()
    where id = v_uid
    returning * into v_row;

  if not found then
    raise exception 'Customer profile not found.';
  end if;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.update_customer_profile(text, text, jsonb, text[]) from public, anon;
grant execute on function public.update_customer_profile(text, text, jsonb, text[]) to authenticated;
