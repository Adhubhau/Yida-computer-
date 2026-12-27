-- Yida Computers (Intus Infotech) — Complete Supabase Postgres Schema, RLS, Storage & Atomic RPCs
-- Target: Postgres 17 (Supabase) — Project: yida-computers (ap-south-1)
-- Security invariants:
--   1. RLS enabled on EVERY table in public.
--   2. Authorization NEVER uses editable user_metadata; uses public.admins checked via private.is_admin().
--   3. Orders, prices, coupon discounts, delivery charges, and stock reservations run atomically inside SECURITY DEFINER RPCs.
--   4. payment-proofs Storage bucket is strictly PRIVATE (signed URLs only for owner + verified admin).

-- 1. Private helper schema (not exposed via PostgREST Data API)
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- 2. Admins RBAC registry (strictly admin-managed)
create table if not exists public.admins (
  email text primary key check (email = lower(email) and position('@' in email) > 1),
  user_id uuid unique references auth.users(id) on delete set null,
  role text not null default 'admin' check (role in ('admin')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Seed authorized initial admin emails
insert into public.admins (email, role, active) values
  ('adhwaryurajvaidya6@gmail.com', 'admin', true),
  ('bhushan.waghmare44@gmail.com', 'admin', true)
on conflict (email) do update set active = true;

-- Helper: check if current authenticated user is a verified active admin
create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.admins a
    join auth.users u on u.id = (select auth.uid())
    where a.active = true
      and u.email_confirmed_at is not null
      and lower(coalesce(u.email, '')) = a.email
  );
$$;

revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

-- Public-safe self-check RPC (returns only boolean for caller)
create or replace function public.is_me_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when (select auth.uid()) is null then false else private.is_admin() end;
$$;

revoke all on function public.is_me_admin() from public, anon;
grant execute on function public.is_me_admin() to authenticated;

-- Auto-link admin user_id on verified sign-in / update
create or replace function private.sync_admin_uid()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and new.email_confirmed_at is not null then
    update public.admins
      set user_id = new.id
      where email = lower(new.email)
        and (user_id is null or user_id <> new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_admin_uid on auth.users;
create trigger trg_sync_admin_uid
  after insert or update of email, email_confirmed_at on auth.users
  for each row execute function private.sync_admin_uid();

-- 3. Storefront Configuration & Settings
create table if not exists public.store_config (
  id text primary key default 'public' check (id = 'public'),
  shop_name text not null default 'Yida Computers' check (char_length(shop_name) between 1 and 120),
  short_name text not null default 'Yida Computers' check (char_length(short_name) between 1 and 80),
  brand_subtitle text not null default 'Yida · By Intus Infotech' check (char_length(brand_subtitle) <= 120),
  firm_name text not null default 'Intus Infotech' check (char_length(firm_name) <= 120),
  gstin text not null default '27ADEPW8378E1ZY' check (char_length(gstin) <= 24),
  tagline text not null default '' check (char_length(tagline) <= 200),
  phone text not null default '9921949444' check (char_length(phone) <= 32),
  service_phone text not null default '9607949444' check (char_length(service_phone) <= 32),
  whatsapp text not null default '919921949444' check (char_length(whatsapp) <= 24),
  whatsapp_catalog text not null default 'https://wa.me/c/919921949444' check (char_length(whatsapp_catalog) <= 240),
  address text not null default '' check (char_length(address) <= 200),
  map_query text not null default '' check (char_length(map_query) <= 200),
  timing text not null default '' check (char_length(timing) <= 160),
  instagram text not null default '' check (char_length(instagram) <= 240),
  logo_url text not null default '' check (char_length(logo_url) <= 500),
  hero_kicker text not null default 'Yida · By Intus Infotech' check (char_length(hero_kicker) <= 120),
  hero_title text not null default 'Power up with the right machine.' check (char_length(hero_title) <= 160),
  hero_sub text not null default '' check (char_length(hero_sub) <= 400),
  offer_text text not null default '' check (char_length(offer_text) <= 300),
  offer_active boolean not null default false,
  show_out_of_stock boolean not null default true,
  low_stock_at int not null default 3 check (low_stock_at between 0 and 1000),
  version bigint not null default 1 check (version >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.payment_settings (
  id text primary key default 'public' check (id = 'public'),
  enabled boolean not null default true,
  upi_id text not null default '' check (char_length(upi_id) <= 100),
  payee_name text not null default 'Yida Computers' check (char_length(payee_name) <= 100),
  qr_image_url text not null default '' check (char_length(qr_image_url) <= 500),
  qr_image_path text not null default '' check (char_length(qr_image_path) <= 240),
  instructions text not null default 'Scan the UPI QR code above, pay the exact order total, then enter your UTR / Transaction ID and upload your payment screenshot for manual verification.' check (char_length(instructions) <= 600),
  delivery_charge int not null default 0 check (delivery_charge between 0 and 50000),
  free_delivery_above int not null default 0 check (free_delivery_above between 0 and 10000000),
  pickup_instructions text not null default 'Pick up at Yida Computers store during working hours. Carry your Order ID and valid ID proof.' check (char_length(pickup_instructions) <= 600),
  version bigint not null default 1 check (version >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_settings (
  id text primary key default 'default' check (id = 'default'),
  low_stock_default int not null default 3 check (low_stock_default between 0 and 1000),
  order_prefix text not null default 'YIDA' check (char_length(order_prefix) between 1 and 8),
  storage_provider_note text not null default '' check (char_length(storage_provider_note) <= 400),
  updated_at timestamptz not null default now()
);

-- 4. Catalog Tables
create table if not exists public.categories (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  name text not null check (char_length(name) between 1 and 80),
  icon text not null default 'tag' check (icon ~ '^[a-zA-Z0-9_-]{1,40}$'),
  sort_order int not null default 0 check (sort_order between 0 and 1000),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  sku text not null default '' check (char_length(sku) <= 64),
  name text not null check (char_length(name) between 1 and 160),
  brand text not null default '' check (char_length(brand) <= 80),
  category text not null references public.categories(id) on update cascade on delete restrict,
  mrp int not null default 0 check (mrp between 0 and 10000000),
  price int not null default 0 check (price between 0 and 10000000),
  stock int not null default 0 check (stock between 0 and 100000),
  low_stock_at int check (low_stock_at is null or low_stock_at between 0 and 1000),
  active boolean not null default true,
  tags text[] not null default '{}' check (coalesce(array_length(tags, 1), 0) <= 10),
  highlights text[] not null default '{}' check (coalesce(array_length(highlights, 1), 0) <= 15),
  specs jsonb not null default '{}'::jsonb check (jsonb_typeof(specs) = 'object'),
  description text not null default '' check (char_length(description) <= 2000),
  ram int check (ram is null or ram between 0 and 4096),
  ssd int check (ssd is null or ssd between 0 and 65536),
  images text[] not null default '{}' check (coalesce(array_length(images, 1), 0) <= 10),
  rev int not null default 1 check (rev >= 0 and rev <= 1000000000),
  import_batch_id text check (import_batch_id is null or char_length(import_batch_id) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_products_category on public.products(category);
create index if not exists idx_products_active_stock on public.products(active, stock);
create index if not exists idx_products_brand on public.products(brand);
create unique index if not exists idx_products_sku_unique on public.products(lower(sku)) where sku <> '';

create table if not exists public.services (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '' check (char_length(description) <= 600),
  price text not null default '' check (char_length(price) <= 80),
  icon text not null default 'wrench' check (icon ~ '^[a-zA-Z0-9_-]{1,40}$'),
  sort_order int not null default 0 check (sort_order between 0 and 1000),
  updated_at timestamptz not null default now()
);

create table if not exists public.reviews (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  name text not null check (char_length(name) between 1 and 80),
  text text not null check (char_length(text) between 1 and 600),
  stars int not null default 5 check (stars between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.banners (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  kicker text not null default '' check (char_length(kicker) <= 80),
  title text not null check (char_length(title) between 1 and 140),
  subtitle text not null default '' check (char_length(subtitle) <= 300),
  cta_label text not null default 'Shop now' check (char_length(cta_label) <= 50),
  cta_href text not null default '#shop' check (char_length(cta_href) <= 240),
  image_url text not null default '' check (char_length(image_url) <= 500),
  image_path text not null default '' check (char_length(image_path) <= 240),
  bg_color text not null default '#0f4cc4' check (bg_color ~ '^#[0-9a-fA-F]{3,8}$'),
  active boolean not null default true,
  sort_order int not null default 0 check (sort_order between 0 and 1000),
  updated_at timestamptz not null default now()
);

create table if not exists public.offers (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  title text not null check (char_length(title) between 1 and 120),
  code text not null default '' check (char_length(code) <= 32),
  badge text not null default '' check (char_length(badge) <= 40),
  description text not null default '' check (char_length(description) <= 300),
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 95),
  min_order int not null default 0 check (min_order between 0 and 10000000),
  valid_until text not null default '' check (char_length(valid_until) <= 40),
  active boolean not null default true,
  sort_order int not null default 0 check (sort_order between 0 and 1000),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_offers_code_unique on public.offers(upper(code)) where code <> '';

-- 5. Customers, Carts & Activity Tracking
create table if not exists public.customers (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default 'Customer' check (char_length(name) between 1 and 100),
  email text not null check (char_length(email) between 3 and 200),
  phone text not null default '' check (char_length(phone) <= 20),
  provider text not null default '' check (char_length(provider) <= 40),
  addresses jsonb not null default '[]'::jsonb check (jsonb_typeof(addresses) = 'array' and jsonb_array_length(addresses) <= 5),
  wishlist text[] not null default '{}' check (coalesce(array_length(wishlist, 1), 0) <= 100),
  login_count int not null default 1 check (login_count >= 0),
  last_login_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_customers_last_login on public.customers(last_login_at desc);

create table if not exists public.carts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 50),
  updated_at timestamptz not null default now()
);

-- 6. Orders, Payments & Tracking
create table if not exists public.orders (
  order_id text primary key check (order_id ~ '^[a-zA-Z0-9_-]{6,40}$'),
  customer_id uuid not null references auth.users(id) on delete restrict,
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 200),
  customer_phone text not null check (char_length(customer_phone) between 10 and 20),
  delivery_method text not null check (delivery_method in ('Home delivery', 'Store pickup')),
  shipping_address jsonb check (shipping_address is null or jsonb_typeof(shipping_address) = 'object'),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 50),
  mrp_total int not null check (mrp_total >= 0),
  subtotal int not null check (subtotal >= 0),
  discount int not null default 0 check (discount >= 0),
  coupon_code text not null default '' check (char_length(coupon_code) <= 32),
  coupon_discount int not null default 0 check (coupon_discount >= 0),
  delivery_charge int not null default 0 check (delivery_charge between 0 and 50000),
  total int not null check (total >= 0 and total = greatest(0, subtotal - coupon_discount) + delivery_charge),
  status text not null default 'Pending' check (status in (
    'Pending', 'Payment Verification', 'Confirmed', 'Processing', 'Packed',
    'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled',
    'Return Requested', 'Returned', 'Refund Pending', 'Refunded'
  )),
  payment_status text not null default 'Pending' check (payment_status in (
    'Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded'
  )),
  cancel_reason text not null default '' check (char_length(cancel_reason) <= 400),
  return_reason text not null default '' check (char_length(return_reason) <= 400),
  admin_note text not null default '' check (char_length(admin_note) <= 800),
  courier_name text not null default '' check (char_length(courier_name) <= 100),
  tracking_number text not null default '' check (char_length(tracking_number) <= 100),
  tracking_url text not null default '' check (char_length(tracking_url) <= 500),
  estimated_delivery text not null default '' check (char_length(estimated_delivery) <= 80),
  stock_restored boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_orders_customer_created on public.orders(customer_id, created_at desc);
create index if not exists idx_orders_created on public.orders(created_at desc);
create index if not exists idx_orders_status on public.orders(status);
create index if not exists idx_orders_payment_status on public.orders(payment_status);

create table if not exists public.payments (
  order_id text primary key references public.orders(order_id) on delete cascade,
  customer_id uuid not null references auth.users(id) on delete restrict,
  method text not null default 'UPI QR' check (method = 'UPI QR'),
  amount int not null check (amount >= 0),
  upi_id text not null default '' check (char_length(upi_id) <= 100),
  utr text not null default '' check (char_length(utr) <= 40),
  screenshot_url text not null default '' check (char_length(screenshot_url) <= 500),
  screenshot_path text not null default '' check (char_length(screenshot_path) <= 240),
  screenshot_file_name text not null default '' check (char_length(screenshot_file_name) <= 160),
  screenshot_status text not null default 'none' check (screenshot_status in ('none', 'uploaded', 'external_url', 'storage_pending_setup')),
  status text not null default 'Pending' check (status in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded')),
  admin_note text not null default '' check (char_length(admin_note) <= 500),
  verified_by text not null default '' check (char_length(verified_by) <= 200),
  verified_at timestamptz,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payments_customer on public.payments(customer_id);
create index if not exists idx_payments_status on public.payments(status);

create table if not exists public.order_tracking (
  order_id text primary key references public.orders(order_id) on delete cascade,
  customer_id uuid not null references auth.users(id) on delete restrict,
  delivery_method text not null check (delivery_method in ('Home delivery', 'Store pickup')),
  current_status text not null check (current_status in (
    'Pending', 'Payment Verification', 'Confirmed', 'Processing', 'Packed',
    'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled',
    'Return Requested', 'Returned', 'Refund Pending', 'Refunded'
  )),
  payment_status text not null check (payment_status in ('Pending', 'Submitted', 'Verified', 'Rejected', 'Refund Pending', 'Refunded')),
  courier_name text not null default '' check (char_length(courier_name) <= 100),
  tracking_number text not null default '' check (char_length(tracking_number) <= 100),
  tracking_url text not null default '' check (char_length(tracking_url) <= 500),
  estimated_delivery text not null default '' check (char_length(estimated_delivery) <= 80),
  events jsonb not null default '[]'::jsonb check (jsonb_typeof(events) = 'array' and jsonb_array_length(events) <= 60),
  updated_at timestamptz not null default now()
);

create index if not exists idx_order_tracking_customer on public.order_tracking(customer_id);

-- 7. Support Requests & Import Audit Logs
create table if not exists public.support_requests (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  customer_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  email text not null check (char_length(email) between 3 and 200),
  phone text not null default '' check (char_length(phone) <= 20),
  order_id text not null default '' check (char_length(order_id) <= 40),
  subject text not null check (char_length(subject) between 2 and 140),
  message text not null check (char_length(message) between 5 and 1200),
  status text not null default 'Open' check (status in ('Open', 'In Progress', 'Resolved', 'Closed')),
  admin_reply text not null default '' check (char_length(admin_reply) <= 1200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_support_customer_created on public.support_requests(customer_id, created_at desc);
create index if not exists idx_support_status_created on public.support_requests(status, created_at desc);

create table if not exists public.import_logs (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  file_name text not null check (char_length(file_name) between 1 and 160),
  format text not null check (format in ('csv', 'xlsx', 'xls', 'zip', 'json')),
  total_rows int not null default 0 check (total_rows between 0 and 50000),
  created_count int not null default 0 check (created_count between 0 and 50000),
  updated_count int not null default 0 check (updated_count between 0 and 50000),
  skipped_count int not null default 0 check (skipped_count between 0 and 50000),
  failed_count int not null default 0 check (failed_count between 0 and 50000),
  images_uploaded int not null default 0 check (images_uploaded between 0 and 50000),
  errors_sample text[] not null default '{}' check (coalesce(array_length(errors_sample, 1), 0) <= 20),
  admin_email text not null check (char_length(admin_email) between 3 and 200),
  created_at timestamptz not null default now()
);

-- 8. Enable Row Level Security on EVERY public table
alter table public.admins enable row level security;
alter table public.store_config enable row level security;
alter table public.payment_settings enable row level security;
alter table public.admin_settings enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.services enable row level security;
alter table public.reviews enable row level security;
alter table public.banners enable row level security;
alter table public.offers enable row level security;
alter table public.customers enable row level security;
alter table public.carts enable row level security;
alter table public.orders enable row level security;
alter table public.payments enable row level security;
alter table public.order_tracking enable row level security;
alter table public.support_requests enable row level security;
alter table public.import_logs enable row level security;

-- 9. Explicit Data API Privileges (least privilege)
revoke all on all tables in schema public from anon, authenticated;

-- Public readable storefront tables
grant select on public.store_config, public.payment_settings, public.categories, public.products, public.services, public.reviews, public.banners, public.offers to anon, authenticated;

-- Admin writes on catalog & store config (RLS enforces private.is_admin())
grant insert, update, delete on public.store_config, public.payment_settings, public.admin_settings, public.categories, public.products, public.services, public.reviews, public.banners, public.offers to authenticated;
grant select on public.admin_settings, public.import_logs, public.admins to authenticated;
grant insert on public.import_logs to authenticated;

-- Customer tables (RLS restricts to owner or admin)
grant select, insert, update on public.customers to authenticated;
grant select, insert, update, delete on public.carts to authenticated;
grant select on public.orders, public.payments, public.order_tracking to authenticated;
grant select, insert, update, delete on public.support_requests to authenticated;

-- 10. RLS Policies (explicit TO clauses, (select auth.uid()), USING + WITH CHECK)

-- admins
create policy "admins_select_admin_only" on public.admins for select to authenticated using (private.is_admin());

-- store_config
create policy "store_config_public_read" on public.store_config for select to anon, authenticated using (id = 'public');
create policy "store_config_admin_insert" on public.store_config for insert to authenticated with check (private.is_admin() and id = 'public');
create policy "store_config_admin_update" on public.store_config for update to authenticated using (private.is_admin()) with check (private.is_admin() and id = 'public');

-- payment_settings
create policy "payment_settings_public_read" on public.payment_settings for select to anon, authenticated using (id = 'public');
create policy "payment_settings_admin_insert" on public.payment_settings for insert to authenticated with check (private.is_admin() and id = 'public');
create policy "payment_settings_admin_update" on public.payment_settings for update to authenticated using (private.is_admin()) with check (private.is_admin() and id = 'public');

-- admin_settings
create policy "admin_settings_admin_all" on public.admin_settings for all to authenticated using (private.is_admin()) with check (private.is_admin() and id = 'default');

-- categories
create policy "categories_public_read" on public.categories for select to anon, authenticated using (true);
create policy "categories_admin_insert" on public.categories for insert to authenticated with check (private.is_admin());
create policy "categories_admin_update" on public.categories for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "categories_admin_delete" on public.categories for delete to authenticated using (private.is_admin());

-- products (NO direct customer stock update! Orders strictly use place_order RPC)
create policy "products_public_read" on public.products for select to anon, authenticated using (true);
create policy "products_admin_insert" on public.products for insert to authenticated with check (private.is_admin());
create policy "products_admin_update" on public.products for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "products_admin_delete" on public.products for delete to authenticated using (private.is_admin());

-- services
create policy "services_public_read" on public.services for select to anon, authenticated using (true);
create policy "services_admin_insert" on public.services for insert to authenticated with check (private.is_admin());
create policy "services_admin_update" on public.services for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "services_admin_delete" on public.services for delete to authenticated using (private.is_admin());

-- reviews
create policy "reviews_public_read" on public.reviews for select to anon, authenticated using (true);
create policy "reviews_admin_insert" on public.reviews for insert to authenticated with check (private.is_admin());
create policy "reviews_admin_update" on public.reviews for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "reviews_admin_delete" on public.reviews for delete to authenticated using (private.is_admin());

-- banners
create policy "banners_public_read" on public.banners for select to anon, authenticated using (true);
create policy "banners_admin_insert" on public.banners for insert to authenticated with check (private.is_admin());
create policy "banners_admin_update" on public.banners for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "banners_admin_delete" on public.banners for delete to authenticated using (private.is_admin());

-- offers
create policy "offers_public_read" on public.offers for select to anon, authenticated using (true);
create policy "offers_admin_insert" on public.offers for insert to authenticated with check (private.is_admin());
create policy "offers_admin_update" on public.offers for update to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "offers_admin_delete" on public.offers for delete to authenticated using (private.is_admin());

-- customers
create policy "customers_select_own_or_admin" on public.customers for select to authenticated using ((select auth.uid()) = id or private.is_admin());
create policy "customers_insert_own" on public.customers for insert to authenticated with check ((select auth.uid()) = id);
create policy "customers_update_own_or_admin" on public.customers for update to authenticated
  using ((select auth.uid()) = id or private.is_admin())
  with check ((select auth.uid()) = id or private.is_admin());

-- carts
create policy "carts_own_select" on public.carts for select to authenticated using ((select auth.uid()) = user_id);
create policy "carts_own_insert" on public.carts for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "carts_own_update" on public.carts for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "carts_own_delete" on public.carts for delete to authenticated using ((select auth.uid()) = user_id);

-- orders, payments, order_tracking (read-only via direct table API; ALL mutations go through validated RPCs!)
create policy "orders_select_own_or_admin" on public.orders for select to authenticated using ((select auth.uid()) = customer_id or private.is_admin());
create policy "payments_select_own_or_admin" on public.payments for select to authenticated using ((select auth.uid()) = customer_id or private.is_admin());
create policy "order_tracking_select_own_or_admin" on public.order_tracking for select to authenticated using ((select auth.uid()) = customer_id or private.is_admin());

-- support_requests
create policy "support_select_own_or_admin" on public.support_requests for select to authenticated using ((select auth.uid()) = customer_id or private.is_admin());
create policy "support_insert_own" on public.support_requests for insert to authenticated
  with check ((select auth.uid()) = customer_id and status = 'Open' and admin_reply = '');
create policy "support_update_admin" on public.support_requests for update to authenticated
  using (private.is_admin()) with check (private.is_admin());
create policy "support_delete_admin" on public.support_requests for delete to authenticated using (private.is_admin());

-- import_logs (immutable admin-only audit trail)
create policy "import_logs_admin_select" on public.import_logs for select to authenticated using (private.is_admin());
create policy "import_logs_admin_insert" on public.import_logs for insert to authenticated with check (private.is_admin());

-- 11. Helper Triggers (bump store_config version on catalog writes for live sync)
create or replace function private.bump_catalog_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.store_config
    set version = (extract(epoch from clock_timestamp()) * 1000)::bigint,
        updated_at = now()
    where id = 'public';
  return coalesce(new, old);
end;
$$;

-- 12. Atomic RPCs (Prevents price spoofing, overselling, unauthorized stock edits & cancelled order reopens!)

-- Track customer login count & last_login_at
create or replace function public.record_customer_login(
  p_name text default null,
  p_phone text default null,
  p_provider text default null
)
returns public.customers
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text;
  v_row public.customers;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select coalesce(email, '') into v_email from auth.users where id = v_uid;
  if v_email = '' then
    raise exception 'Account email is missing';
  end if;

  insert into public.customers (id, name, email, phone, provider, login_count, last_login_at)
  values (
    v_uid,
    left(coalesce(nullif(trim(p_name), ''), split_part(v_email, '@', 1), 'Customer'), 100),
    left(v_email, 200),
    left(coalesce(trim(p_phone), ''), 20),
    left(coalesce(trim(p_provider), ''), 40),
    1,
    now()
  )
  on conflict (id) do update set
    login_count = public.customers.login_count + 1,
    last_login_at = now(),
    updated_at = now(),
    email = left(v_email, 200),
    provider = case when coalesce(trim(p_provider), '') <> '' then left(trim(p_provider), 40) else public.customers.provider end
  returning * into v_row;

  return v_row;
end;
$$;

-- Preview / validate coupon code before checkout
create or replace function public.preview_coupon(p_code text, p_subtotal int)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_offer public.offers;
  v_discount int := 0;
begin
  if v_code = '' then
    return jsonb_build_object('ok', false, 'error', 'Enter a promo code.');
  end if;
  select * into v_offer from public.offers where upper(code) = v_code and active = true limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Coupon code is invalid or expired.');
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
    'discountAmount', v_discount
  );
end;
$$;

-- Atomic order creation: 100% server-authoritative pricing, coupon validation & stock locking
create or replace function public.place_order(
  p_cart_items jsonb,
  p_delivery_method text,
  p_shipping_address jsonb,
  p_customer_name text,
  p_customer_phone text,
  p_utr text default '',
  p_screenshot_url text default '',
  p_screenshot_path text default '',
  p_screenshot_file_name text default '',
  p_screenshot_status text default 'none',
  p_coupon_code text default ''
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
  v_ps public.payment_settings;
  v_delivery_charge int := 0;
  v_total int := 0;
  v_utr text := upper(regexp_replace(trim(coalesce(p_utr, '')), '\s+', '', 'g'));
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '\D', '', 'g');
  v_name text := left(trim(coalesce(p_customer_name, '')), 100);
  v_init_order_status text;
  v_init_pay_status text;
  v_ss_status text := coalesce(nullif(p_screenshot_status, ''), 'none');
  v_events jsonb;
  v_now timestamptz := now();
  v_rand text;
  v_unit_mrp int;
begin
  if v_uid is null then
    raise exception 'Please sign in to place an order.';
  end if;

  select coalesce(email, '') into v_email from auth.users where id = v_uid;
  if v_email = '' then
    v_email := 'customer@yidacomputers.local';
  end if;

  if p_delivery_method not in ('Home delivery', 'Store pickup') then
    raise exception 'Invalid delivery method.';
  end if;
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

  if char_length(v_phone) < 10 or char_length(v_phone) > 15 then
    raise exception 'Enter a valid 10-digit mobile number.';
  end if;
  if char_length(v_name) < 2 then
    v_name := split_part(v_email, '@', 1);
  end if;

  if v_utr <> '' and (char_length(v_utr) < 6 or char_length(v_utr) > 40 or v_utr !~ '^[A-Z0-9\-_]+$') then
    raise exception 'UTR / transaction ID must be 6–40 letters, numbers, hyphens, or underscores.';
  end if;

  if v_ss_status not in ('none', 'uploaded', 'external_url', 'storage_pending_setup') then
    v_ss_status := 'none';
  end if;

  if p_cart_items is null or jsonb_typeof(p_cart_items) <> 'array' or jsonb_array_length(p_cart_items) = 0 then
    raise exception 'Your cart is empty.';
  end if;
  if jsonb_array_length(p_cart_items) > 50 then
    raise exception 'Maximum 50 unique items per order.';
  end if;

  -- Lock & compute authoritative totals strictly from live DB products
  for v_item in select * from jsonb_array_elements(p_cart_items)
  loop
    v_pid := trim(coalesce(v_item->>'id', ''));
    if v_pid = '' or v_pid = any(v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_pid);

    v_qty := floor(coalesce((v_item->>'qty')::numeric, 0))::int;
    if v_qty < 1 or v_qty > 100 then
      raise exception 'Invalid quantity for product %.', v_pid;
    end if;

    select * into v_prod from public.products where id = v_pid for update;
    if not found then
      raise exception 'Product "%" is no longer available.', v_pid;
    end if;
    if not v_prod.active then
      raise exception '"%" is currently unavailable for ordering.', v_prod.name;
    end if;
    if v_prod.stock <= 0 then
      raise exception '"%" is currently out of stock.', v_prod.name;
    end if;
    if v_qty > v_prod.stock then
      raise exception 'Only % unit(s) available for "%".', v_prod.stock, v_prod.name;
    end if;

    v_unit_mrp := greatest(v_prod.mrp, v_prod.price);
    v_mrp_total := v_mrp_total + (v_unit_mrp * v_qty);
    v_subtotal := v_subtotal + (v_prod.price * v_qty);

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_prod.id,
      'sku', v_prod.sku,
      'name', v_prod.name,
      'brand', v_prod.brand,
      'image', coalesce(v_prod.images[1], 'favicon.svg'),
      'price', v_prod.price,
      'mrp', v_unit_mrp,
      'qty', v_qty,
      'lineTotal', v_prod.price * v_qty
    ));

    update public.products
      set stock = stock - v_qty,
          rev = rev + 1,
          updated_at = v_now
      where id = v_prod.id;
  end loop;

  if jsonb_array_length(v_items) = 0 then
    raise exception 'Your cart has no valid orderable items.';
  end if;

  v_discount := greatest(0, v_mrp_total - v_subtotal);

  -- Optional coupon validation
  if v_coupon_code <> '' then
    select * into v_offer from public.offers where upper(code) = v_coupon_code and active = true limit 1;
    if not found then
      raise exception 'Coupon code "%" is invalid or inactive.', v_coupon_code;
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

  -- Delivery charge from live payment_settings
  select * into v_ps from public.payment_settings where id = 'public';
  if v_mode = 'Home delivery' and found and v_ps.delivery_charge > 0 then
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

  if v_utr <> '' then
    v_init_pay_status := 'Submitted';
    v_init_order_status := 'Payment Verification';
  else
    v_init_pay_status := 'Pending';
    v_init_order_status := 'Pending';
  end if;

  v_events := jsonb_build_array(jsonb_build_object(
    'status', v_init_order_status,
    'note', case
      when v_utr <> '' then format('Order placed. Payment proof submitted (UTR: %s) — pending manual verification.', v_utr)
      else 'Order placed. Awaiting UPI payment & UTR submission.'
    end,
    'by', 'Customer',
    'at', v_now
  ));

  insert into public.orders (
    order_id, customer_id, customer_name, customer_email, customer_phone,
    delivery_method, shipping_address, items, mrp_total, subtotal, discount,
    coupon_code, coupon_discount, delivery_charge, total, status, payment_status,
    created_at, updated_at
  ) values (
    v_order_id, v_uid, v_name, v_email, v_phone,
    v_mode, case when v_mode = 'Home delivery' then p_shipping_address else null end,
    v_items, v_mrp_total, v_subtotal, v_discount,
    v_coupon_code, v_coupon_discount, v_delivery_charge, v_total, v_init_order_status, v_init_pay_status,
    v_now, v_now
  );

  insert into public.payments (
    order_id, customer_id, method, amount, upi_id, utr,
    screenshot_url, screenshot_path, screenshot_file_name, screenshot_status,
    status, submitted_at, created_at, updated_at
  ) values (
    v_order_id, v_uid, 'UPI QR', v_total, coalesce(v_ps.upi_id, ''), v_utr,
    left(coalesce(p_screenshot_url, ''), 500),
    left(coalesce(p_screenshot_path, ''), 240),
    left(coalesce(p_screenshot_file_name, ''), 160),
    v_ss_status,
    v_init_pay_status,
    case when v_utr <> '' then v_now else null end,
    v_now, v_now
  );

  insert into public.order_tracking (
    order_id, customer_id, delivery_method, current_status, payment_status, events, updated_at
  ) values (
    v_order_id, v_uid, v_mode, v_init_order_status, v_init_pay_status, v_events, v_now
  );

  -- Clear user's synced cart
  insert into public.carts (user_id, items, updated_at)
  values (v_uid, '[]'::jsonb, v_now)
  on conflict (user_id) do update set items = '[]'::jsonb, updated_at = v_now;

  -- Bump catalog version safely inside SECURITY DEFINER (no client PERMISSION_DENIED!)
  update public.store_config
    set version = (extract(epoch from clock_timestamp()) * 1000)::bigint,
        updated_at = v_now
    where id = 'public';

  return jsonb_build_object(
    'orderId', v_order_id,
    'customerId', v_uid,
    'customerName', v_name,
    'customerEmail', v_email,
    'customerPhone', v_phone,
    'deliveryMethod', v_mode,
    'shippingAddress', case when v_mode = 'Home delivery' then p_shipping_address else null end,
    'items', v_items,
    'mrpTotal', v_mrp_total,
    'subtotal', v_subtotal,
    'discount', v_discount,
    'couponCode', v_coupon_code,
    'couponDiscount', v_coupon_discount,
    'deliveryCharge', v_delivery_charge,
    'total', v_total,
    'status', v_init_order_status,
    'paymentStatus', v_init_pay_status,
    'createdAt', (extract(epoch from v_now) * 1000)::bigint
  );
end;
$$;

-- Customer: resubmit payment proof (BLOCKS cancelled/refunded order resurrection!)
create or replace function public.resubmit_payment_proof(
  p_order_id text,
  p_utr text,
  p_screenshot_url text default '',
  p_screenshot_path text default '',
  p_screenshot_file_name text default '',
  p_screenshot_status text default 'none'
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
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if char_length(v_utr) < 6 or char_length(v_utr) > 40 or v_utr !~ '^[A-Z0-9\-_]+$' then
    raise exception 'Enter a valid UTR / transaction ID (6–40 chars).';
  end if;
  if v_ss_status not in ('none', 'uploaded', 'external_url', 'storage_pending_setup') then
    v_ss_status := 'none';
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

  update public.payments set
    utr = v_utr,
    screenshot_url = left(coalesce(p_screenshot_url, ''), 500),
    screenshot_path = left(coalesce(p_screenshot_path, ''), 240),
    screenshot_file_name = left(coalesce(p_screenshot_file_name, ''), 160),
    screenshot_status = v_ss_status,
    status = 'Submitted',
    submitted_at = v_now,
    updated_at = v_now
  where order_id = p_order_id;

  update public.orders set
    status = 'Payment Verification',
    payment_status = 'Submitted',
    updated_at = v_now
  where order_id = p_order_id;

  update public.order_tracking set
    current_status = 'Payment Verification',
    payment_status = 'Submitted',
    events = events || jsonb_build_array(jsonb_build_object(
      'status', 'Payment Verification',
      'note', format('Payment proof submitted (UTR: %s) — pending manual verification.', v_utr),
      'by', 'Customer',
      'at', v_now
    )),
    updated_at = v_now
  where order_id = p_order_id;

  return jsonb_build_object('ok', true, 'utr', v_utr);
end;
$$;

-- Customer: cancel pending order
create or replace function public.customer_cancel_order(p_order_id text, p_reason text default 'Cancelled by customer')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_order public.orders;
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

  update public.orders set status = 'Cancelled', cancel_reason = v_reason, updated_at = v_now where order_id = p_order_id;
  update public.order_tracking set
    current_status = 'Cancelled',
    events = events || jsonb_build_array(jsonb_build_object('status', 'Cancelled', 'note', 'Cancellation requested: ' || v_reason, 'by', 'Customer', 'at', v_now)),
    updated_at = v_now
  where order_id = p_order_id;
  return true;
end;
$$;

-- Customer: request return on delivered order
create or replace function public.customer_request_return(p_order_id text, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_order public.orders;
  v_reason text := left(coalesce(nullif(trim(p_reason), ''), 'Return requested by customer'), 400);
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  select * into v_order from public.orders where order_id = p_order_id for update;
  if not found or v_order.customer_id <> v_uid then
    raise exception 'Order not found under your account.';
  end if;
  if v_order.status <> 'Delivered' then
    raise exception 'Returns can only be requested for Delivered orders.';
  end if;

  update public.orders set status = 'Return Requested', return_reason = v_reason, updated_at = v_now where order_id = p_order_id;
  update public.order_tracking set
    current_status = 'Return Requested',
    events = events || jsonb_build_array(jsonb_build_object('status', 'Return Requested', 'note', 'Return requested: ' || v_reason, 'by', 'Customer', 'at', v_now)),
    updated_at = v_now
  where order_id = p_order_id;
  return true;
end;
$$;

-- Admin: atomic stock adjust
create or replace function public.admin_adjust_stock(p_product_id text, p_delta int default null, p_set int default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prod public.products;
  v_next_stock int;
  v_next_ver bigint;
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  select * into v_prod from public.products where id = p_product_id for update;
  if not found then raise exception 'Product not found.'; end if;

  if p_set is not null then
    v_next_stock := greatest(0, least(100000, p_set));
  else
    v_next_stock := greatest(0, least(100000, v_prod.stock + coalesce(p_delta, 0)));
  end if;

  update public.products set stock = v_next_stock, rev = rev + 1, updated_at = now() where id = p_product_id;
  v_next_ver := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  update public.store_config set version = v_next_ver, updated_at = now() where id = 'public';

  return jsonb_build_object('stock', v_next_stock, 'rev', v_prod.rev + 1, 'version', v_next_ver);
end;
$$;

-- Admin: verify/reject/refund payment (checks valid transitions!)
create or replace function public.admin_verify_payment(p_order_id text, p_decision text, p_admin_note text default '')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_email text;
  v_order public.orders;
  v_pay public.payments;
  v_next_order_status text;
  v_note text := left(trim(coalesce(p_admin_note, '')), 500);
  v_now timestamptz := now();
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  if p_decision not in ('Verified', 'Rejected', 'Refunded') then
    raise exception 'Invalid payment verification decision.';
  end if;

  select coalesce(email, 'Admin') into v_admin_email from auth.users where id = (select auth.uid());
  select * into v_order from public.orders where order_id = p_order_id for update;
  select * into v_pay from public.payments where order_id = p_order_id for update;
  if v_order.order_id is null or v_pay.order_id is null then
    raise exception 'Order or payment record not found.';
  end if;

  if v_pay.status = p_decision then return true; end if;
  if (v_pay.status = 'Pending' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Submitted' and p_decision not in ('Verified', 'Rejected'))
     or (v_pay.status = 'Verified' and p_decision <> 'Refunded')
     or (v_pay.status = 'Rejected' and p_decision <> 'Verified')
     or v_pay.status = 'Refunded' then
    raise exception 'Cannot change payment status from "%" to "%".', v_pay.status, p_decision;
  end if;

  v_next_order_status := v_order.status;
  if p_decision = 'Verified' and v_order.status in ('Pending', 'Payment Verification') then
    v_next_order_status := 'Confirmed';
  elsif p_decision = 'Refunded' and v_order.status in ('Cancelled', 'Returned', 'Refund Pending', 'Delivered', 'Confirmed') then
    v_next_order_status := 'Refunded';
  end if;

  update public.payments set
    status = p_decision,
    verified_by = left(v_admin_email, 200),
    verified_at = v_now,
    admin_note = v_note,
    updated_at = v_now
  where order_id = p_order_id;

  update public.orders set
    payment_status = p_decision,
    status = v_next_order_status,
    admin_note = case when v_note <> '' then v_note else admin_note end,
    updated_at = v_now
  where order_id = p_order_id;

  update public.order_tracking set
    current_status = v_next_order_status,
    payment_status = p_decision,
    events = events || jsonb_build_array(jsonb_build_object(
      'status', v_next_order_status,
      'note', format('Payment %s%s', p_decision, case when v_note <> '' then ' — ' || v_note else '' end),
      'by', v_admin_email,
      'at', v_now
    )),
    updated_at = v_now
  where order_id = p_order_id;

  return true;
end;
$$;

-- Admin: update order status, shipping, notes, and one-time safe stock restoration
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
  v_admin_email text;
  v_order public.orders;
  v_next_status text;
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
  select coalesce(email, 'Admin') into v_admin_email from auth.users where id = (select auth.uid());
  select * into v_order from public.orders where order_id = p_order_id for update;
  if not found then raise exception 'Order not found.'; end if;

  v_next_status := coalesce(nullif(trim(p_status), ''), v_order.status);
  v_courier := left(trim(coalesce(p_courier_name, v_order.courier_name)), 100);
  v_track_no := left(trim(coalesce(p_tracking_number, v_order.tracking_number)), 100);
  v_track_url := left(trim(coalesce(p_tracking_url, v_order.tracking_url)), 500);
  v_eta := left(trim(coalesce(p_estimated_delivery, v_order.estimated_delivery)), 80);
  v_note := left(trim(coalesce(p_admin_note, v_order.admin_note)), 800);
  v_cancel_reason := left(trim(coalesce(p_cancel_reason, v_order.cancel_reason)), 400);

  if v_track_url <> '' and v_track_url !~ '^https://[^\s<>"''`]+$' then
    raise exception 'Tracking URL must be a valid https:// link.';
  end if;

  -- Prevent duplicate stock restoration using persistent stock_restored column
  if p_restore_stock and v_next_status = 'Cancelled' and not v_order.stock_restored then
    for v_item in select * from jsonb_array_elements(v_order.items)
    loop
      update public.products
        set stock = least(100000, stock + greatest(0, coalesce((v_item->>'qty')::int, 0))),
            rev = rev + 1,
            updated_at = v_now
        where id = (v_item->>'id');
    end loop;
    v_restored := true;
    update public.store_config set version = (extract(epoch from clock_timestamp()) * 1000)::bigint, updated_at = v_now where id = 'public';
  end if;

  update public.orders set
    status = v_next_status,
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

  if v_next_status <> v_order.status or v_track_no <> v_order.tracking_number or v_courier <> v_order.courier_name then
    update public.order_tracking set
      current_status = v_next_status,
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
  else
    update public.order_tracking set
      estimated_delivery = v_eta,
      tracking_url = v_track_url,
      updated_at = v_now
    where order_id = p_order_id;
  end if;

  return jsonb_build_object('ok', true, 'status', v_next_status, 'stockRestored', v_restored);
end;
$$;

-- Admin: dashboard live customer & order metrics
create or replace function public.admin_dashboard_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_total_customers int;
  v_active_today int;
  v_active_7d int;
  v_total_logins bigint;
  v_pending_approvals int;
  v_open_tickets int;
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  select count(*),
         count(*) filter (where last_login_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')),
         count(*) filter (where last_login_at >= now() - interval '7 days'),
         coalesce(sum(login_count), 0)
    into v_total_customers, v_active_today, v_active_7d, v_total_logins
    from public.customers;

  select count(*) into v_pending_approvals from public.payments where status = 'Submitted';
  select count(*) into v_open_tickets from public.support_requests where status in ('Open', 'In Progress');

  return jsonb_build_object(
    'totalCustomers', v_total_customers,
    'activeToday', v_active_today,
    'activeLast7Days', v_active_7d,
    'totalLogins', v_total_logins,
    'pendingPaymentApprovals', v_pending_approvals,
    'openSupportTickets', v_open_tickets
  );
end;
$$;

-- Restrict RPC EXECUTE grants explicitly
revoke all on function public.record_customer_login(text, text, text) from public, anon;
revoke all on function public.preview_coupon(text, int) from public;
revoke all on function public.place_order(jsonb, text, jsonb, text, text, text, text, text, text, text, text) from public, anon;
revoke all on function public.resubmit_payment_proof(text, text, text, text, text, text) from public, anon;
revoke all on function public.customer_cancel_order(text, text) from public, anon;
revoke all on function public.customer_request_return(text, text) from public, anon;
revoke all on function public.admin_adjust_stock(text, int, int) from public, anon;
revoke all on function public.admin_verify_payment(text, text, text) from public, anon;
revoke all on function public.admin_update_order(text, text, text, text, text, text, text, text, boolean) from public, anon;
revoke all on function public.admin_dashboard_metrics() from public, anon;

grant execute on function public.preview_coupon(text, int) to anon, authenticated;
grant execute on function public.record_customer_login(text, text, text) to authenticated;
grant execute on function public.place_order(jsonb, text, jsonb, text, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.resubmit_payment_proof(text, text, text, text, text, text) to authenticated;
grant execute on function public.customer_cancel_order(text, text) to authenticated;
grant execute on function public.customer_request_return(text, text) to authenticated;
grant execute on function public.admin_adjust_stock(text, int, int) to authenticated;
grant execute on function public.admin_verify_payment(text, text, text) to authenticated;
grant execute on function public.admin_update_order(text, text, text, text, text, text, text, text, boolean) to authenticated;
grant execute on function public.admin_dashboard_metrics() to authenticated;

-- 13. Storage Buckets & Policies
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('product-images', 'product-images', true, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('store-assets', 'store-assets', true, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('payment-proofs', 'payment-proofs', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Public product images & store assets (QR, Banners, Logo)
drop policy if exists "product_images_public_read" on storage.objects;
create policy "product_images_public_read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'product-images');

drop policy if exists "product_images_admin_insert" on storage.objects;
create policy "product_images_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and private.is_admin());

drop policy if exists "product_images_admin_update" on storage.objects;
create policy "product_images_admin_update" on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and private.is_admin())
  with check (bucket_id = 'product-images' and private.is_admin());

drop policy if exists "product_images_admin_delete" on storage.objects;
create policy "product_images_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and private.is_admin());

drop policy if exists "store_assets_public_read" on storage.objects;
create policy "store_assets_public_read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'store-assets');

drop policy if exists "store_assets_admin_insert" on storage.objects;
create policy "store_assets_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'store-assets' and private.is_admin());

drop policy if exists "store_assets_admin_update" on storage.objects;
create policy "store_assets_admin_update" on storage.objects for update to authenticated
  using (bucket_id = 'store-assets' and private.is_admin())
  with check (bucket_id = 'store-assets' and private.is_admin());

drop policy if exists "store_assets_admin_delete" on storage.objects;
create policy "store_assets_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'store-assets' and private.is_admin());

-- Private payment screenshots (folder layout: <auth.uid()>/<orderId>/proof-<ts>.<ext>)
drop policy if exists "payment_proofs_select_owner_or_admin" on storage.objects;
create policy "payment_proofs_select_owner_or_admin" on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-proofs'
    and (
      private.is_admin()
      or (storage.foldername(name))[1] = (select auth.uid())::text
    )
  );

drop policy if exists "payment_proofs_insert_owner" on storage.objects;
create policy "payment_proofs_insert_owner" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-proofs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "payment_proofs_admin_update" on storage.objects;
create policy "payment_proofs_admin_update" on storage.objects for update to authenticated
  using (bucket_id = 'payment-proofs' and private.is_admin())
  with check (bucket_id = 'payment-proofs' and private.is_admin());

drop policy if exists "payment_proofs_admin_delete" on storage.objects;
create policy "payment_proofs_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'payment-proofs' and private.is_admin());

-- 14. Seed Default Config Rows
insert into public.store_config (id) values ('public') on conflict (id) do nothing;
insert into public.payment_settings (id) values ('public') on conflict (id) do nothing;
insert into public.admin_settings (id) values ('default') on conflict (id) do nothing;

-- 15. Realtime Publication (live stock + live admin order/payment alerts)
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'store_config') then
    alter publication supabase_realtime add table public.store_config;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'products') then
    alter publication supabase_realtime add table public.products;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'payments') then
    alter publication supabase_realtime add table public.payments;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'support_requests') then
    alter publication supabase_realtime add table public.support_requests;
  end if;
end $$;
