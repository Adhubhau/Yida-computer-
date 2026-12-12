# A to Z Computer Sales & Service — Website & Admin Panel

Storefront website + admin panel (v4 demo) built by **AB Studio & Advertise** (Akola).

## Live Demo
- **Storefront:** https://atoz-computers.sites.tab.bot/
- **Admin Panel:** https://atoz-computers.sites.tab.bot/admin

## Project Structure
- `index.html` — Storefront (catalogue, search, filters, product pages, cart, WhatsApp checkout)
- `admin.html` — Admin dashboard (product & stock management, image uploads, backup & security)
- `_worker.js` — Cloudflare Worker API backed by Cloudflare D1 (`DB` binding) for live storefront/admin sync
- `tab-site.json` — Worker + D1 deployment config
- `css/` — Storefront (`styles.css`, `store.css`) and admin (`admin.css`) stylesheets
- `js/` — Application logic (`app.js`, `store.js`, `admin.js`, `redirect.js`)
- `data/` — Initial product catalog (`products.json`, `seed.js`) and media credits
- `img/`, `video/`, `fonts/` — Product photos, hero videos, icons, and web fonts

> Note: Admin PIN is intentionally not stored in plaintext in this repository.
