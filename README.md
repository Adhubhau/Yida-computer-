# Yida Computers — Yida · By Intus Infotech

Official storefront and Admin Panel for **Yida Computers** (Firm: **Intus Infotech**, GSTIN: `27ADEPW8378E1ZY`).

- **Sales Phone:** `9921949444`
- **Service Phone:** `9607949444`
- **Official WhatsApp Catalog:** https://wa.me/c/919921949444

## Architecture

- **Hosting:** Static web hosting on **Netlify**, published strictly from the allowlisted `dist/` directory via `netlify.toml` (with `/admin` -> `/admin.html` redirect and strict security headers: CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`).
- **Database & Media:** **Firebase Firestore** (catalog products, categories, services, reviews, banners, offers, store configuration, immutable `importLogs`, plus e-commerce collections `customers`, `carts`, `orders`, `payments`, `payment_settings`, `order_tracking`, `support_requests`, and `admin_settings`) and **Firebase Storage** (permanent product images and private `/paymentProofs/{orderId}/{ownerUid}/{fileName}` screenshots up to 2 MB, JPEG/PNG/WebP, validated by `storage.rules` and client magic-byte checks).
- **Authentication:**
  - **Admin Panel:** **Google Sign-In ONLY** via **Firebase Authentication**, authorized against `/admins/{uid}` and enforced by `firestore.rules` and `storage.rules` (`sign_in_provider == 'google.com'`).
  - **Customer Storefront:** **Google Sign-In** or **Email/Password** (register, login, password reset — no SMS OTP), synced with `/customers/{uid}` and `/carts/{uid}` while keeping guest browsing and cart functional.
- **E-Commerce & UPI Checkout:**
  - Persistent cart, wishlist, saved addresses, Home Delivery / Store Pickup selection, Admin-configured UPI QR code & deep link, UTR / transaction ID submission, and optional private payment screenshot upload.
  - **Honest verification flow:** Orders never auto-approve payment. Initial status is `Payment Verification` (`paymentStatus: 'Submitted'`) or `Pending` until an authorized Google Admin verifies/rejects/refunds payment.
  - **Order Tracking, Comparison & Support:** Customer account (`#account`) and tracking (`#track/{orderId}`) support 13 order statuses and 5 payment statuses, timestamped timeline, courier tracking links, cancel requests (`Pending`/`Payment Verification`), return requests (`Delivered`), UTR resubmission, customer support tickets (`#account/support`), processor/RAM/storage/price/brand/availability filters, and side-by-side product comparison (up to 3 products).
  - **Firebase Spark Plan Compatibility:** If Firebase Storage is not yet enabled on the project, checkout automatically falls back to recording the UTR in Firestore and letting customers share the payment screenshot over official WhatsApp (`https://wa.me/c/919921949444`).
- **AI Computer Shopping Assistant:**
  - Grounded strictly in real live in-stock Firestore products (`active !== false && stock > 0`) — never invents products, prices, specs, or stock, and adds to cart only after explicit user confirmation.
  - Explains CPU, RAM, GPU, and storage in simple language, compares top matches, provides direct `#p={id}` links, and suggests in-stock alternatives when exact budget matches are unavailable.
  - When `GEMINI_API_KEY` is configured on the server (`server.js`), `POST /api/ai/recommend` enhances recommendations using `@google/genai` (`model: 'gemini-helium'`, `store: false`). On static hosting (e.g. Netlify) or when `GEMINI_API_KEY` is unset, it seamlessly falls back to the deterministic local catalog engine (`js/ai-assistant-engine.js`) with a clear engine badge.
- **Catalog Management:**
  - **Manual Product CRUD:** Add, edit, archive/restore (`active` toggle), and delete products (`lowStockAt` threshold), manage categories, banners, offers, reviews, customers, support tickets, services, and store settings, upload permanent images to Firebase Storage, and perform atomic transactional stock updates with optimistic concurrency checks (`rev`).
  - **Bulk Catalog Import:** Upload `.csv`, Excel (`.xlsx` / `.xls` via official SheetJS `0.20.3`, including multi-sheet workbooks), or `.zip` archives (spreadsheet + product images via `fflate`). Supports flexible column mapping, SKU/ID matching, in-file duplicate detection, interactive preview with inline editing and row selection, non-destructive merging (preserving blank fields and immutable `createdAt`), safe chunked Firestore writes (`<= 200` ops per batch), safe partial-failure retry, and immutable import history logs.

## Project Structure

- `index.html` — Storefront (catalog, dynamic banners/offers, search, processor/RAM/storage/price/brand filters, product comparison, AI Computer Advisor modal, product detail view, wishlist, customer account `#account` with support requests, checkout `#checkout`, order confirmation `#order-confirm/{id}`, order tracking `#track`, Sales/Service contact options, and WhatsApp Catalog)
- `admin.html` — Admin Panel shell (Google Sign-In gate, Dashboard KPIs, best-selling products, recent support activity & low-stock alerts, Order Management, Payment & UPI QR settings, Manual Catalog CRUD with Archive/Restore, Bulk Import workbench, Categories, Banners, Offers, Reviews, Customers directory, Support Inbox, Services, Settings, and Backup)
- `css/` — Stylesheets (`styles.css`, `store.css`, `admin.css`)
- `js/` — Application modules:
  - `app.js` — Storefront UI, search/filtering, dynamic banners/offers, product comparison, AI Advisor modal, wishlist, cart, checkout, customer account/support, and order tracking
  - `admin.js` — Admin dashboard, best-selling analytics, order/payment management, UPI QR settings, banners, offers, reviews, customers, support inbox, manual CRUD, and bulk catalog import workbench
  - `ai-assistant-engine.js` — Pure ES module for grounded product recommendations, query parsing, processor/GPU extraction, and plain-English spec explanations
  - `ecommerce-engine.js` — Pure ES module for order/payment state machines (13 order statuses, 5 payment statuses), validation, authoritative price/stock calculation, UPI deep link generation, and KPI computation
  - `store.js` — Unified Firebase data layer and cross-tab sync
  - `firebase-client.js` — Firebase Auth, Firestore CRUD/pagination/transactions, Storage uploads, order placement, payment verification, banners/offers/reviews/support, and chunked bulk importer
  - `bulk-import-engine.js` — Pure ES module parser/validator for CSV, Excel (`.xlsx`/`.xls`), ZIP extraction, formula-injection sanitization, prototype-pollution guards, and non-destructive merge planning
  - `image-validation.js` — Magic-byte image validation and `safeUrl()` URL sanitization
  - `redirect.js` — Legacy route/redirect helper
- `data/` — Initial catalog seed defaults (`seed.js`, `products.json`) and media credits (`photo-credits.json`, `video-credits.json`)
- `img/`, `video/`, `fonts/` — Storefront imagery, desktop/mobile hero videos (`video/`), and local web fonts
- `scripts/build-public.mjs` — Builds the allowlisted `dist/` publish directory and copies vendored browser bundles (`dist/js/vendor/xlsx.full.min.js`, `dist/js/vendor/fflate.browser.js`)
- `server.js` — Local Express server with `/api/ai/recommend` (server-side Gemini proxy when `GEMINI_API_KEY` is set), `/admin` redirect, allowlisted static paths, vendored bundles, and security headers
- `firestore.rules`, `storage.rules`, `firebase-blueprint.json`, `firebase.json` — Firebase security rules, schema blueprint, and project configuration
- `netlify.toml` — Netlify build (`npm run build`), publish (`dist`), redirects, and HTTP security headers
- `tests/` — Automated test suites (`repair1-security.test.mjs`, `phase2-catalog.test.mjs`, `phase3-frontend-seo-pwa.test.mjs`, `ecommerce.test.mjs`, `ai-assistant.test.mjs`, `firestore-rules.emulator.test.mjs`)

## Development, Build & Test Commands

```bash
# Install dependencies strictly from bun.lock
bun install --frozen-lockfile

# Run local development server on http://localhost:3000
npm run dev

# Build the allowlisted public publish directory (dist/) and syntax-check JS files
npm run build

# Run full build + ESLint validation of firestore.rules
npm run lint

# Run automated unit & integration test suite
npm test

# Run Firestore & Storage security rules emulator tests (requires Firebase CLI & Java)
npm run test:emulator

# Run dependency vulnerability audit
bun audit
```

## Granting Additional Admin Access (Firestore & Storage Parity)

Both `firestore.rules` and `storage.rules` require **verified Google Sign-In** (`request.auth.token.firebase.sign_in_provider == 'google.com'` and `email_verified == true`).

Because Firebase Storage cross-service `firestore.get()` rules only support the `(default)` Firestore database—and Yida Computers uses a named Firestore database (`ai-studio-atozcomputersweb-21e3d381-7b0a-4e63-8a3b-89d0ff25f4d6`)—Storage Rules authorize admins via the allowlisted owner Google accounts **or** the Firebase Auth custom claim `admin: true`.

To authorize an additional Google account for **both** Firestore and Firebase Storage:

1. Have the user sign in once via Google so their Firebase Auth `uid` exists in **Firebase Console -> Authentication -> Users**.
2. From a trusted server environment with Firebase Admin privileges (never in client code), set the custom claim:
   ```js
   await admin.auth().setCustomUserClaims(uid, { admin: true });
   ```
3. Create their `/admins/{uid}` document in Firestore (`{ uid, email, role: 'admin', createdAt }`) from an existing authorized Admin account.
4. Have the new admin sign out and sign in again with Google so their refreshed ID token includes `admin: true`.
5. To revoke access, clear the custom claim (`setCustomUserClaims(uid, { admin: false })`) and delete `/admins/{uid}`.

