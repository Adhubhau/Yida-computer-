# Yida Computers — Yida · By Intus Infotech

Official storefront and Admin Panel for **Yida Computers** (Firm: **Intus Infotech**, GSTIN: `27ADEPW8378E1ZY`).

- **Sales Phone:** `9921949444`
- **Service Phone:** `9607949444`
- **Official WhatsApp Catalog:** https://wa.me/c/919921949444

## Architecture

- **Hosting:** Static web hosting on **Netlify**, published strictly from the allowlisted `dist/` directory via `netlify.toml` (with `/admin` -> `/admin.html` redirect and strict security headers: CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`).
- **Database & Media:** **Firebase Firestore** (catalog products, categories, services, reviews, store configuration, and immutable `importLogs`) and **Firebase Storage** (permanent product image uploads up to 2 MB per image and 10 images per product, validated by `storage.rules` and client magic-byte checks).
- **Admin Authentication:** **Google Sign-In ONLY** via **Firebase Authentication**, authorized against `/admins/{uid}` and enforced by `firestore.rules` and `storage.rules`.
- **Catalog Management:**
  - **Manual Product CRUD:** Add, edit, and delete products, manage categories, services, and store settings, upload permanent images to Firebase Storage, and perform atomic transactional stock updates with optimistic concurrency checks (`rev`).
  - **Bulk Catalog Import:** Upload `.csv`, Excel (`.xlsx` / `.xls` via official SheetJS `0.20.3`, including multi-sheet workbooks), or `.zip` archives (spreadsheet + product images via `fflate`). Supports flexible column mapping, SKU/ID matching, in-file duplicate detection, interactive preview with inline editing and row selection, non-destructive merging (preserving blank fields and immutable `createdAt`), safe chunked Firestore writes (`<= 200` ops per batch), safe partial-failure retry, and immutable import history logs.

## Project Structure

- `index.html` — Storefront (catalog, search, category/spec filters, product detail view, cart, Sales/Service contact options, and WhatsApp Catalog / order checkout)
- `admin.html` — Admin Panel shell (Google Sign-In gate, Dashboard, Manual Catalog CRUD, Bulk Import workbench, Categories, Services, Settings, and Backup)
- `css/` — Stylesheets (`styles.css`, `store.css`, `admin.css`)
- `js/` — Application modules:
  - `app.js` — Storefront UI, search/filtering, cart, and contact wiring
  - `admin.js` — Admin dashboard, manual CRUD, and bulk catalog import workbench
  - `store.js` — Unified Firebase data layer and cross-tab sync
  - `firebase-client.js` — Firebase Auth, Firestore CRUD/pagination/transactions, Storage uploads, and chunked bulk importer
  - `bulk-import-engine.js` — Pure ES module parser/validator for CSV, Excel (`.xlsx`/`.xls`), ZIP extraction, formula-injection sanitization, prototype-pollution guards, and non-destructive merge planning
  - `image-validation.js` — Magic-byte image validation and `safeUrl()` URL sanitization
  - `redirect.js` — Legacy route/redirect helper
- `data/` — Initial catalog seed defaults (`seed.js`, `products.json`) and media credits (`photo-credits.json`, `video-credits.json`)
- `img/`, `video/`, `fonts/` — Storefront imagery, desktop/mobile hero videos (`video/`), and local web fonts
- `scripts/build-public.mjs` — Builds the allowlisted `dist/` publish directory and copies vendored browser bundles (`dist/js/vendor/xlsx.full.min.js`, `dist/js/vendor/fflate.browser.js`)
- `server.js` — Local Express static development server with parity for `/admin` redirect, allowlisted static paths, vendored bundles, and security headers
- `firestore.rules`, `storage.rules`, `firebase-blueprint.json`, `firebase.json` — Firebase security rules, schema blueprint, and project configuration
- `netlify.toml` — Netlify build (`npm run build`), publish (`dist`), redirects, and HTTP security headers
- `tests/` — Automated test suites (`repair1-security.test.mjs`, `phase2-catalog.test.mjs`, `phase3-frontend-seo-pwa.test.mjs`, `firestore-rules.emulator.test.mjs`)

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

