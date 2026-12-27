# Yida Computers — Yida · By Intus Infotech

Official e-commerce storefront, Admin Panel, and **Yida Expert** AI Shopping Assistant for **Yida Computers** (Firm: **Intus Infotech**, GSTIN: `27ADEPW8378E1ZY`).

- **Live Storefront:** https://yidacomputers.cloud.run
- **Live Admin Panel:** https://yidacomputers.cloud.run/admin.html
- **Sales Phone:** `9921949444`
- **Service Phone:** `9607949444`
- **Official WhatsApp Catalog:** https://wa.me/c/919921949444

---

## What Was Built (Summary)

1. **Full Migration to Supabase (`yida-computers`, `ap-south-1` Mumbai)**
   - Dedicated Supabase project (`tygtyrfvefnjnlhhyzid`) powering PostgreSQL database, Authentication, Storage buckets, Realtime subscriptions, atomic server-side RPCs, and the `ai-advisor` Edge Function.
   - **Existing Flipkart-style black/blue/orange storefront design preserved** completely intact.

2. **Live Deployment on Google Cloud Run**
   - Deployed on Google Cloud Run Starter Tier (`trim-dahlia-lc43l`, region: `asia-southeast1` — Singapore) via `server.js` with full CSP & security headers.
   - Custom free URL mapped and active: **`https://yidacomputers.cloud.run`** (ready to map a client-owned `.in`/`.com` domain later when upgraded to billing).

3. **`Yida Expert` AI Shopping Assistant (Floating Real Chat Widget)**
   - Custom circular avatar ([`img/yida-expert.webp`](img/yida-expert.webp), `256×256`, `5.6 KB`) with green online indicator across the floating launcher button, rotating tip pop-up (`#aiNudge`), and chat header.
   - Clean customer-facing subtitle (**`Online · Shopping Assistant`** — no internal backend names shown).
   - **Compact bottom-right corner chat window** on desktop (clean bottom sheet on mobile) with real user/bot bubbles, animated typing indicator (`•••`), session chat memory (`sessionStorage`), collapsible **Filters** drawer (Purpose / Budget / Category / Brand), and **Clear chat** button.
   - Powered by Supabase Edge Function [`supabase/functions/ai-advisor/index.ts`](supabase/functions/ai-advisor/index.ts) (`v5`) using **Gemini (`gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-flash-latest` → `gemini-2.5-flash-lite`)** with automatic deterministic catalog fallback.
   - Strictly grounded in **live in-stock** Supabase products (never invents products, prices, specs, or stock), supports **English / Hinglish / Marathi**, inline product cards (`★ Best match`, **Add to cart** with confirmation, **+ Compare**, **View**), inline side-by-side comparison table (`Price`, `CPU`, `RAM/SSD`, `GPU`, `Stock`), and one-click **Send to Sales on WhatsApp**.

4. **Complete Admin Panel (`admin.html` / `js/admin.js`)**
   - **Email/Password + Google OAuth-ready** sign-in verified server-side against `public.admins` + confirmed email (`public.is_me_admin()`).
   - **Direct Supabase Storage Uploads (no URL pasting required):**
     - Product multi-image uploads (`product-images` bucket)
     - UPI QR code upload (`store-assets/upi-qr/...`)
     - Promotional banner image upload (`store-assets/banners/...`)
     - Shop logo upload (`store-assets/logo/...`)
   - **Customer Login & Activity Analytics:** Live dashboard KPIs (`totalCustomers`, `activeToday`, `activeLast7Days`, `totalLogins`, `Pending Approvals`, `Open Tickets`) + customer directory showing **Logins**, **Last Login**, **Orders**, **Total Spend**, and full order history modal (with live search without losing input focus).
   - **Orders & UPI Payment Verification:** Private customer payment screenshots (`payment-proofs` bucket, served via short-lived signed URLs only to owner & verified admins), Verify / Reject / Refund actions, status & courier tracking updates, one-time auto stock restore on cancel (`stock_restored` guard), and **Printable GST Order Receipt** (Intus Infotech / GSTIN `27ADEPW8378E1ZY` / coupon discount line).
   - **Storefront Management:** Edit offer announcement strip (`Shop info & banner` → `Offer banner text`), hero text, business contacts, categories, services, banners (`imageUrl`/`imagePath`/`ctaHref`/`ctaLabel`), offers/promo codes (validated server-side at checkout), customer reviews, and support ticket inbox with live Realtime notifications.
   - **Bulk Import & Lossless JSON Backup/Merge:** CSV / Excel (`.xlsx`/`.xls` via SheetJS) / ZIP (spreadsheet + images via `fflate`) bulk importer + JSON export/merge preserving `specs`, `highlights`, `images`, `lowStockAt`, and `active` flags.

5. **Security, SEO & PWA Hygiene**
   - All 17 PostgreSQL tables protected by **Row Level Security (RLS)** and least-privilege `GRANT`s; `private.is_admin()` checks `public.admins` + `auth.users.email_confirmed_at IS NOT NULL` (never `user_metadata`).
   - All sensitive mutations run inside atomic server-side RPCs (`place_order`, `resubmit_payment_proof`, `customer_cancel_order`, `customer_request_return`, `admin_adjust_stock`, `admin_verify_payment`, `admin_update_order`, `admin_dashboard_metrics`).
   - Added [`.gitignore`](.gitignore), [`.gcloudignore`](.gcloudignore), [`robots.txt`](robots.txt), [`sitemap.xml`](sitemap.xml), [`404.html`](404.html), and updated [`sw.js`](sw.js) (`yida-store-v8`, skips `/video/` and `206` partial responses).
   - Zero secrets in client code or repository (`js/supabase-config.json` contains only the public Supabase URL, publishable key, and Edge Function URL).

---

## Architecture & Database

- **Tables (`public` schema):** `admins`, `store_config`, `payment_settings`, `admin_settings`, `categories`, `products`, `services`, `reviews`, `banners`, `offers`, `customers`, `carts`, `orders`, `payments`, `order_tracking`, `support_requests`, `import_logs`
- **Storage Buckets:**
  - `product-images` — Public (`2 MB`, JPEG/PNG/WebP)
  - `store-assets` — Public (`2 MB`, JPEG/PNG/WebP — UPI QR, banners, logo)
  - `payment-proofs` — **Private** (`2 MB`, JPEG/PNG/WebP, `<uid>/<orderId>/...`, signed URLs only)
- **Edge Function:** `ai-advisor` (`supabase/functions/ai-advisor/index.ts`) — reads live in-stock products directly from `public.products` and uses server-side `GEMINI_API_KEY` secret.
- **Realtime:** `store_config`, `products`, `orders`, `payments`, `support_requests`

---

## Project Structure

- `index.html` — Storefront + floating **Yida Expert** chat widget
- `admin.html` — Admin Panel shell (Email/Password + Google OAuth login)
- `css/` — `styles.css`, `store.css` (`?v=19`), `admin.css`
- `js/` — `app.js` (`?v=19`), `admin.js`, `store.js`, `supabase-adapter.js`, `supabase-config.json`, `ecommerce-engine.js`, `ai-assistant-engine.js`, `bulk-import-engine.js`, `image-validation.js`, `redirect.js`
- `img/yida-expert.webp` — Optimized avatar for **Yida Expert**
- `supabase/` — `schema.sql`, `seed.sql`, `functions/ai-advisor/index.ts`
- `server.js` — Express server serving allowlisted public assets, vendored bundles, and security headers (used by Cloud Run)
- `scripts/build-public.mjs` — Allowlisted static `dist/` builder (used by Netlify)
- `robots.txt`, `sitemap.xml`, `404.html`, `sw.js` — SEO, fallback error page, and PWA service worker
- `.gcloudignore`, `.gitignore`, `netlify.toml` — Deployment & repository hygiene

*(Legacy Firebase config/rule files remain in the repo for reference and test compatibility; the live app runs 100% on Supabase.)*

---

## Admin Access & Setup Notes

- **Authorized Admin Emails** (seeded in `public.admins`):
  - `adhwaryurajvaidya6@gmail.com`
  - `bhushan.waghmare44@gmail.com`
- To add/remove an admin:
  1. Add/update the email in `public.admins` (`active = true`).
  2. Create the confirmed user in **Supabase Dashboard → Authentication → Users** (trigger `private.sync_admin_uid()` links `user_id` automatically).
- **Google OAuth (optional):** Enable **Google** under **Supabase Dashboard → Authentication → Providers** and keep `https://yidacomputers.cloud.run/**` in **URL Configuration → Redirect URLs**.
- **`GEMINI_API_KEY`:** Stored strictly in **Supabase Dashboard → Edge Functions → Secrets** (never in client code or Git).

---

## Development & Deploy Commands

```bash
# Run local server
npm run dev

# Syntax-check key JS files
node --check js/supabase-adapter.js && node --check js/store.js && node --check js/app.js && node --check js/admin.js && node --check sw.js && node --check server.js

# Build allowlisted Netlify dist/ directory (requires node_modules)
npm run build

# Deploy to Google Cloud Run (Starter Tier)
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy yida-computers \
  --project=trim-dahlia-lc43l \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region=asia-southeast1 --allow-unauthenticated \
  --max=1 --no-cpu-boost \
  --labels=managed-by=antigravity --quiet
```
