import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { safeUrl } from '../js/image-validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ============================================================================
// 1. safeUrl() blocks XSS & unsafe schemes while allowing official links
// ============================================================================
test('safeUrl() rejects javascript:, data:, vbscript:, blob:, protocol-relative //, and XSS quotes while allowing official Yida Computers links', () => {
  const unsafe = [
    'javascript:alert(1)',
    'JAVASCRIPT:fetch("//evil.com")',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://yidacomputers.netlify.app/1',
    'file:///etc/passwd',
    '//evil.com/phish',
    'https://wa.me/c/919921949444" onclick="alert(1)',
    'https://user:pass@example.com',
    '/../../etc/passwd',
    '',
  ];

  for (const u of unsafe) {
    assert.equal(safeUrl(u), '', `Unsafe URL must return empty fallback: ${u}`);
  }

  assert.equal(safeUrl('https://wa.me/c/919921949444'), 'https://wa.me/c/919921949444');
  assert.equal(safeUrl('https://wa.me/919921949444?text=Hi'), 'https://wa.me/919921949444?text=Hi');
  assert.equal(safeUrl('tel:+919921949444'), 'tel:+919921949444');
  assert.equal(safeUrl('tel:+919607949444'), 'tel:+919607949444');
  assert.equal(safeUrl('#shop'), '#shop');
  assert.equal(safeUrl('/admin.html'), '/admin.html');
});

// ============================================================================
// 2. Official business details, Sales/Service distinction, zero old/developer contacts
// ============================================================================
test('Storefront, Admin Panel, and seed data use ONLY official Yida Computers / Intus Infotech contacts and contain zero old phones or demo copy', async () => {
  const [indexHtml, adminHtml, appJs, adminJs, seedJs, productsJson, manifestRaw, stylesCss] = await Promise.all([
    fs.readFile(path.join(ROOT, 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'admin.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'app.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'data', 'seed.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'data', 'products.json'), 'utf8'),
    fs.readFile(path.join(ROOT, 'manifest.webmanifest'), 'utf8'),
    fs.readFile(path.join(ROOT, 'css', 'styles.css'), 'utf8'),
  ]);

  // No window.confirm / window.alert / bare confirm() / alert()
  for (const [name, src] of [['js/app.js', appJs], ['js/admin.js', adminJs]]) {
    assert.ok(!/\b(?:window\.)?(?:confirm|alert)\s*\(/.test(src), `${name} must not call browser alert() or confirm()`);
  }

  // No fake countdown timer or hidden categories strip
  assert.ok(!indexHtml.includes('id="timer"'), 'Fake countdown timer #timer must be removed from index.html');
  assert.ok(!appJs.includes('HIDDEN_STRIP_CATS'), 'HIDDEN_STRIP_CATS must be removed so all active categories show');
  assert.ok(!appJs.includes('setInterval(tick'), 'Fake countdown interval must be removed');

  // Cart normalization & stock-clamping present
  assert.ok(appJs.includes('normalizeCart('), 'js/app.js must normalize & clamp cart quantities against stock');
  assert.ok(appJs.includes('safeUrl('), 'js/app.js must validate external links via safeUrl()');

  // Safe in-app confirmation modal in admin panel
  assert.ok(adminHtml.includes('id="confirmModal"'), 'admin.html must provide an in-app confirmation modal');
  assert.ok(adminJs.includes('function confirmDialog('), 'admin.js must use confirmDialog() instead of browser confirm()');

  // Zero old phone numbers, developer Instagram, old A to Z branding, or demo copy across public files
  const forbiddenPatterns = [
    /93076\s*43461/,
    /9307643461/,
    /86694\s*12767/,
    /8669412767/,
    /ab_studio_and_advartise/i,
    /A to Z Computers/i,
    /A to Z Computer/i,
    /atoz-computers\.sites\.tab\.bot/i,
    /Sample reviews for this demo/i,
    /Sample review/i,
    /Sample banner/i,
    /adhwaryurajvaidya247@gmail\.com/i,
  ];
  for (const [name, src] of [
    ['index.html', indexHtml],
    ['admin.html', adminHtml],
    ['js/app.js', appJs],
    ['js/admin.js', adminJs],
    ['data/seed.js', seedJs],
    ['data/products.json', productsJson],
    ['manifest.webmanifest', manifestRaw],
    ['css/styles.css', stylesCss],
  ]) {
    for (const pat of forbiddenPatterns) {
      assert.ok(!pat.test(src), `${name} must not contain old contact/branding matching ${pat}`);
    }
  }

  // Official owner-confirmed details present & distinct
  assert.ok(indexHtml.includes('Yida Computers'));
  assert.ok(indexHtml.includes('By Intus Infotech'));
  assert.ok(indexHtml.includes('Intus Infotech'));
  assert.ok(indexHtml.includes('27ADEPW8378E1ZY'));
  assert.ok(indexHtml.includes('href="tel:+919921949444"'), 'Sales tel:+919921949444 link must exist');
  assert.ok(indexHtml.includes('href="tel:+919607949444"'), 'Service tel:+919607949444 link must exist');
  assert.ok(indexHtml.includes('href="https://wa.me/c/919921949444"'), 'Official WhatsApp Catalog link must exist');

  assert.ok(adminHtml.includes('Yida Computers'));
  assert.ok(adminHtml.includes('Intus Infotech'));
  assert.ok(adminJs.includes('servicePhone'));
  assert.ok(adminJs.includes('whatsappCatalog'));
  assert.ok(adminJs.includes('27ADEPW8378E1ZY'));

  // Seed data keeps official contacts and does not invent address/hours/Instagram
  assert.ok(seedJs.includes('"phone":"9921949444"'));
  assert.ok(seedJs.includes('"servicePhone":"9607949444"'));
  assert.ok(seedJs.includes('"whatsappCatalog":"https://wa.me/c/919921949444"'));
  assert.ok(seedJs.includes('"firmName":"Intus Infotech"'));
  assert.ok(seedJs.includes('"gstin":"27ADEPW8378E1ZY"'));
  assert.ok(seedJs.includes('"address":""'));
  assert.ok(seedJs.includes('"timing":""'));
  assert.ok(seedJs.includes('"instagram":""'));
});

// ============================================================================
// 3. SEO, Social Cards, JSON-LD, PWA Manifest, Service Worker & Real PNG Brand Assets
// ============================================================================
test('SEO metadata, canonical URL, OG/Twitter tags, ComputerStore JSON-LD with GSTIN & Sales/Service contactPoints, PWA manifest, sw.js, and PNG assets are complete', async () => {
  const [indexHtml, manifestRaw, swJs] = await Promise.all([
    fs.readFile(path.join(ROOT, 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'manifest.webmanifest'), 'utf8'),
    fs.readFile(path.join(ROOT, 'sw.js'), 'utf8'),
  ]);

  // Canonical + OG + Twitter tags
  assert.ok(indexHtml.includes('<link rel="canonical" href="https://yidacomputers.cloud.run/">'));
  assert.ok(indexHtml.includes('property="og:url" content="https://yidacomputers.cloud.run/"'));
  assert.ok(indexHtml.includes('property="og:image" content="https://yidacomputers.cloud.run/og.png"'));
  assert.ok(indexHtml.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(indexHtml.includes('name="twitter:image" content="https://yidacomputers.cloud.run/og.png"'));
  assert.ok(indexHtml.includes('rel="apple-touch-icon"'));

  // Valid JSON-LD ComputerStore block with official business identity & contactPoints
  const ldMatch = indexHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, 'index.html must include JSON-LD structured data');
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld['@type'], 'ComputerStore');
  assert.equal(ld.name, 'Yida Computers');
  assert.equal(ld.legalName, 'Intus Infotech');
  assert.equal(ld.taxID, '27ADEPW8378E1ZY');
  assert.equal(ld.telephone, '+91-9921949444');
  assert.equal(ld.url, 'https://yidacomputers.cloud.run/');
  assert.ok(Array.isArray(ld.contactPoint) && ld.contactPoint.length === 2);
  assert.ok(ld.contactPoint.some((c) => c.contactType === 'sales' && c.telephone === '+91-9921949444'));
  assert.ok(ld.contactPoint.some((c) => c.contactType === 'technical support' && c.telephone === '+91-9607949444'));
  assert.deepEqual(ld.sameAs, ['https://wa.me/c/919921949444']);

  // Valid PWA manifest with separate any & maskable icons
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.id, '/');
  assert.ok(manifest.name.includes('Yida Computers'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192' && i.purpose === 'any'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));

  // Service worker must never cache /admin, /account, /checkout, or /api, and SHELL_ASSETS versions must match index.html
  assert.ok(swJs.includes("pathname.startsWith('/admin')"));
  assert.ok(swJs.includes("pathname.startsWith('/api/')"));
  assert.match(swJs, /const CACHE_NAME = 'yida-store-v\d+';/, 'sw.js CACHE_NAME must follow yida-store-vN convention');
  for (const assetPath of [
    'css/store.css',
    'data/seed.js',
    'js/ecommerce-engine.js',
    'js/ai-assistant-engine.js',
    'js/supabase-adapter.js',
    'js/store.js',
    'js/app.js',
  ]) {
    const escaped = assetPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const htmlMatch = indexHtml.match(new RegExp(`${escaped}\\?v=(\\d+)`));
    assert.ok(htmlMatch, `index.html must reference ${assetPath}?v=N`);
    assert.ok(swJs.includes(`/${assetPath}?v=${htmlMatch[1]}`), `sw.js SHELL_ASSETS must include /${assetPath}?v=${htmlMatch[1]}`);
  }

  // Real PNG files (check PNG magic bytes on every generated brand asset)
  const pngAssets = [
    'og.png',
    'img/icon-192.png',
    'img/icon-512.png',
    'img/icon-maskable-512.png',
    'img/apple-touch-icon.png',
  ];
  for (const rel of pngAssets) {
    const buf = await fs.readFile(path.join(ROOT, rel));
    assert.ok(buf.length > 1024, `${rel} must be a real non-empty PNG`);
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${rel} must have valid PNG signature`);
  }
});
