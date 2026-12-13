import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_PRODUCT,
  detectImageMimeFromBytes,
  validateImageFile,
  validateImageUrl,
  sanitizeImageList,
  safeRenderImageUrl,
} from '../js/image-validation.js';
import { buildPublicDist } from '../scripts/build-public.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeBlobFromBytes(bytes, type, name = 'photo.jpg') {
  const b = new Blob([new Uint8Array(bytes)], { type });
  Object.defineProperty(b, 'name', { value: name });
  return b;
}

const VALID_JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01];
const VALID_PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
const VALID_WEBP_HEADER = [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20];

// ============================================================================
// 1. Image MIME, magic bytes, 2MB size limit & non-image rejection
// ============================================================================
test('Image validation accepts valid JPEG, PNG, and WebP files <= 2MB and rejects oversized or spoofed non-image files', async () => {
  assert.equal(detectImageMimeFromBytes(VALID_JPEG_HEADER), 'image/jpeg');
  assert.equal(detectImageMimeFromBytes(VALID_PNG_HEADER), 'image/png');
  assert.equal(detectImageMimeFromBytes(VALID_WEBP_HEADER), 'image/webp');
  assert.equal(detectImageMimeFromBytes(Buffer.from('<svg onload=alert(1)>')), null);

  const okJpg = await validateImageFile(makeBlobFromBytes(VALID_JPEG_HEADER, 'image/jpeg', 'laptop.jpg'));
  assert.equal(okJpg.ok, true);
  assert.equal(okJpg.ext, 'jpg');

  const okPng = await validateImageFile(makeBlobFromBytes(VALID_PNG_HEADER, 'image/png', 'laptop.png'));
  assert.equal(okPng.ok, true);
  assert.equal(okPng.ext, 'png');

  const okWebp = await validateImageFile(makeBlobFromBytes(VALID_WEBP_HEADER, 'image/webp', 'laptop.webp'));
  assert.equal(okWebp.ok, true);
  assert.equal(okWebp.ext, 'webp');

  // Reject SVG / HTML / PDF
  const badSvg = await validateImageFile(makeBlobFromBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'xss.svg'));
  assert.equal(badSvg.ok, false);

  const badPdf = await validateImageFile(makeBlobFromBytes(Buffer.from('%PDF-1.7 sample file'), 'application/pdf', 'doc.pdf'));
  assert.equal(badPdf.ok, false);

  // Reject spoofed HTML renamed to .jpg with image/jpeg MIME type
  const spoofed = await validateImageFile(makeBlobFromBytes(Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg', 'fake.jpg'));
  assert.equal(spoofed.ok, false);

  // Reject PNG bytes disguised as JPEG MIME type
  const mismatch = await validateImageFile(makeBlobFromBytes(VALID_PNG_HEADER, 'image/jpeg', 'wrong.jpg'));
  assert.equal(mismatch.ok, false);

  // Reject > 2MB file
  const oversizedBytes = new Uint8Array(MAX_IMAGE_BYTES + 1);
  oversizedBytes.set(VALID_JPEG_HEADER, 0);
  const tooBig = await validateImageFile(makeBlobFromBytes(oversizedBytes, 'image/jpeg', 'huge.jpg'));
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.error, /2 MB/);
});

// ============================================================================
// 2. Safe image URL validation & max 10 images per product
// ============================================================================
test('Image URL validator rejects base64, javascript:, http://, private IPs, SVG, and volatile /api/image/, while preserving Firebase Storage & existing catalog images', async () => {
  const rejected = [
    'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'blob:https://yidacomputers.netlify.app/123',
    'file:///etc/passwd',
    'http://example.com/photo.jpg',
    '//evil.com/photo.jpg',
    '/api/image/abc123',
    'https://localhost/photo.jpg',
    'https://127.0.0.1/photo.jpg',
    'https://192.168.1.10/photo.jpg',
    'https://169.254.169.254/latest/meta-data/photo.jpg',
    'https://user:pass@cdn.example.com/photo.jpg',
    'https://cdn.example.com/payload.svg',
    'https://cdn.example.com/page.html',
    'img/../../server.js',
    'https://cdn.example.com/photo.jpg"><script>',
  ];

  for (const url of rejected) {
    const r = validateImageUrl(url);
    assert.equal(r.ok, false, `Unsafe URL must be rejected: ${url}`);
    assert.equal(safeRenderImageUrl(url), 'favicon.svg');
  }

  // Permanent Firebase Storage URL accepted
  const fbStorageUrl = 'https://firebasestorage.googleapis.com/v0/b/gen-lang-client-0182607708.firebasestorage.app/o/products%2Fp01%2Fm1abc-1234.webp?alt=media&token=9e4d1234-abcd-4567-89ef-0123456789ab';
  assert.equal(validateImageUrl(fbStorageUrl, { allowRelative: false }).ok, true);

  // External HTTPS image URL accepted
  assert.equal(validateImageUrl('https://cdn.example.com/products/laptop.webp', { allowRelative: false }).ok, true);

  // Every existing seeded product image in data/products.json must pass validation
  const productsJson = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'products.json'), 'utf8'));
  const existingImgs = productsJson.products.flatMap((p) => p.images || []);
  assert.ok(existingImgs.length > 0, 'Existing product images must remain preserved');
  for (const imgPath of existingImgs) {
    assert.equal(validateImageUrl(imgPath, { allowRelative: true }).ok, true, `Existing product image must stay valid: ${imgPath}`);
  }

  // Max 10 images per product enforced + deduplication + unsafe filtering
  const twelve = Array.from({ length: 12 }, (_, i) => `https://cdn.example.com/p-${i}.webp`);
  const sanitized = sanitizeImageList([
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    ...twelve,
    twelve[0], // duplicate
  ]);
  assert.equal(sanitized.length, MAX_IMAGES_PER_PRODUCT);
  assert.equal(sanitized[0], 'https://cdn.example.com/p-0.webp');
});

// ============================================================================
// 3. Permanent Firebase Storage SDK + storage.rules + firestore.rules image guards
// ============================================================================
test('Firebase Storage SDK, storage.rules, and firestore.rules enforce permanent Storage uploads and block base64 in Firestore', async () => {
  const [storageRules, firestoreRules, fbClient, adminJs] = await Promise.all([
    fs.readFile(path.join(ROOT, 'storage.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'firebase-client.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
  ]);

  // storage.rules requirements (S-1, F-1/A-1, S-3)
  assert.ok(storageRules.includes('service firebase.storage'));
  assert.match(storageRules, /match \/\{allPaths=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.ok(storageRules.includes('isAuthorizedAdmin()'));
  assert.ok(storageRules.includes("request.auth.token.firebase.sign_in_provider == 'google.com'"));
  assert.ok(!storageRules.includes('hasValidAdminMfa'));
  assert.ok(storageRules.includes('2 * 1024 * 1024'));
  assert.ok(storageRules.includes("'image/jpeg', 'image/png', 'image/webp'"));
  assert.ok(storageRules.includes('match /products/{productId}/{fileName}'));
  assert.ok(!/allow\s+read\s*:/.test(storageRules.replace(/match \/\{allPaths=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/, '')), 'storage.rules must split allow read into allow get and allow list');
  assert.ok(storageRules.includes('allow get: if isValidProductSegment(productId)'));
  assert.ok(storageRules.includes("productId != 'draft' || isAuthorizedAdmin()"));
  assert.ok(storageRules.includes('allow list: if isAuthorizedAdmin();'));
  assert.ok(storageRules.includes('function isMatchingMimeAndExtension(fileName, contentType)'));
  assert.match(
    storageRules,
    /allow delete:\s*if isAuthorizedAdmin\(\)\s*&&\s*isValidProductSegment\(productId\)\s*&&\s*isValidImageFileName\(fileName\);/,
  );

  // firestore.rules blocks non-Google auth (F-1), unsafe HTTPS URLs/SVGs, http instagram, & oversized errorsSample (F-2)
  assert.ok(firestoreRules.includes("request.auth.token.firebase.sign_in_provider == 'google.com'"));
  assert.ok(firestoreRules.includes('function isSafeImageUrl(u)'));
  assert.ok(firestoreRules.includes('function isSafeImageList(arr)'));
  assert.ok(firestoreRules.includes("!u.matches('^data:.*')"));
  assert.ok(firestoreRules.includes('svg|svgz|html'));
  assert.ok(firestoreRules.includes('isSafeImageList(data.images)'));
  assert.ok(firestoreRules.includes('function isSafeErrorSampleList(arr)'));
  assert.ok(firestoreRules.includes('isSafeErrorSampleList(data.errorsSample)'));
  assert.ok(firestoreRules.includes("data.instagram.matches('^(|https://"));

  // Client uses Firebase Storage (not volatile /api/image), enforces google.com provider, and never stores base64
  assert.ok(fbClient.includes('firebase-storage.js'));
  assert.ok(fbClient.includes('uploadBytes('));
  assert.ok(fbClient.includes('getDownloadURL('));
  assert.ok(fbClient.includes("signInProvider !== 'google.com'"));
  assert.ok(!fbClient.includes('/api/image'));
  assert.ok(!adminJs.includes('toDataURL('), 'admin.js must use Blob upload instead of base64 toDataURL');
  assert.ok(!adminJs.includes("'draft'"), 'admin.js must upload new product photos to a real product ID instead of non-public draft/');
});

// ============================================================================
// 4. Hero video paths use video/ directly and desktop/mobile assets exist
// ============================================================================
test('Hero video uses video/ directory with desktop and mobile WebM/MP4 + posters and zero /media/ references', async () => {
  const appJs = await fs.readFile(path.join(ROOT, 'js', 'app.js'), 'utf8');
  assert.ok(!appJs.includes('/media/'), 'Legacy /media/ path must be removed from js/app.js');
  assert.ok(appJs.includes('video/hero-720.webm'));
  assert.ok(appJs.includes('video/hero-720.mp4'));
  assert.ok(appJs.includes('video/hero-1920.webm'));
  assert.ok(appJs.includes('video/hero-1920.mp4'));
  assert.ok(appJs.includes('video/hero-poster-m.jpg'));
  assert.ok(appJs.includes('video/hero-poster.jpg'));

  for (const file of [
    'hero-720.webm',
    'hero-720.mp4',
    'hero-1920.webm',
    'hero-1920.mp4',
    'hero-poster-m.jpg',
    'hero-poster.jpg',
  ]) {
    const stat = await fs.stat(path.join(ROOT, 'video', file));
    assert.ok(stat.size > 0, `video/${file} must exist and be non-empty`);
  }
});

// ============================================================================
// 5. Safe dist/ publish directory, netlify.toml headers/routes & obsolete backend removal
// ============================================================================
test('Public dist/ build excludes all private/source/config files, netlify.toml sets full security headers, and obsolete worker/image backend is removed', async () => {
  const distDir = await buildPublicDist();

  // Public files must exist in dist/
  for (const pub of [
    'index.html',
    'admin.html',
    'favicon.svg',
    'manifest.webmanifest',
    'sw.js',
    'og.png',
    'firebase-applet-config.json',
    'data/seed.js',
    'js/app.js',
    'js/admin.js',
    'js/firebase-client.js',
    'js/image-validation.js',
    'js/bulk-import-engine.js',
    'js/vendor/xlsx.full.min.js',
    'js/vendor/fflate.browser.js',
    'video/hero-1920.mp4',
    'video/hero-720.mp4',
  ]) {
    const st = await fs.stat(path.join(distDir, pub));
    assert.ok(st.size > 0, `Expected public file in dist/: ${pub}`);
  }

  // Private/source/config files must NEVER exist in dist/
  for (const priv of [
    'server.js',
    '_worker.js',
    'tab-site.json',
    'package.json',
    'bun.lock',
    '.env',
    '.env.example',
    'firestore.rules',
    'storage.rules',
    'firebase.json',
    'firebase-blueprint.json',
    'netlify.toml',
    'eslint.config.mjs',
    'security_spec.md',
    'metadata.json',
    'README.md',
    'data/products.json',
    'lib',
    'netlify',
    'tests',
    'scripts',
  ]) {
    await assert.rejects(fs.access(path.join(distDir, priv)), `Private path must NOT exist in dist/: ${priv}`);
  }

  // Obsolete Cloudflare Worker files must remain deleted
  await assert.rejects(fs.access(path.join(ROOT, '_worker.js')));
  await assert.rejects(fs.access(path.join(ROOT, 'tab-site.json')));

  // server.js must not contain legacy volatile /api/image or /media/ routes, and must include firebaseapp.com in connect-src (N-1)
  const serverJs = await fs.readFile(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(!serverJs.includes('/api/image'));
  assert.ok(!serverJs.includes('/media/'));
  assert.match(serverJs, /connect-src[^"]*https:\/\/\*\.firebaseapp\.com/);

  // netlify.toml verification (including N-1 CSP connect-src)
  const toml = await fs.readFile(path.join(ROOT, 'netlify.toml'), 'utf8');
  assert.ok(toml.includes('publish = "dist"'));
  assert.ok(toml.includes('from = "/admin"'));
  assert.ok(toml.includes('to = "/admin.html"'));
  assert.ok(!toml.includes('/media/*'));
  assert.ok(toml.includes('Strict-Transport-Security'));
  assert.ok(toml.includes('Content-Security-Policy'));
  assert.match(toml, /connect-src[^"]*https:\/\/\*\.firebaseapp\.com/);
  assert.ok(toml.includes('X-Content-Type-Options = "nosniff"'));
  assert.ok(toml.includes('X-Frame-Options = "DENY"'));
  assert.ok(toml.includes('Referrer-Policy'));
  assert.ok(toml.includes('Permissions-Policy'));
  assert.ok(toml.includes("frame-ancestors 'none'"));
});
