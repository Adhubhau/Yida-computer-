// YIDA Computers — Local static development server (parity with Netlify dist/ hosting).
// Serves strictly allowlisted public storefront/admin assets, local vendor bundles for
// Excel/ZIP bulk import, /admin redirect, and full security headers.
// All admin authentication and data persistence run directly through Firebase Auth,
// Firestore Security Rules, and Firebase Storage Rules.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

// Strict allowlist of publicly downloadable files & directories (matches dist/ build)
const ALLOWED_PUBLIC_FILES = new Set([
  '/',
  '/index.html',
  '/admin.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/sw.js',
  '/og.png',
  '/firebase-applet-config.json',
  '/data/seed.js',
]);

const ALLOWED_PUBLIC_PREFIXES = [
  '/css/',
  '/js/',
  '/fonts/',
  '/img/',
  '/video/',
];

const VENDOR_FILE_MAP = new Map([
  ['/js/vendor/xlsx.full.min.js', path.join(__dirname, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js')],
  ['/js/vendor/fflate.browser.js', path.join(__dirname, 'node_modules', 'fflate', 'esm', 'browser.js')],
]);

function isPublicStaticPath(reqPath) {
  if (ALLOWED_PUBLIC_FILES.has(reqPath)) return true;
  if (reqPath.includes('..') || reqPath.includes('\0')) return false;
  return ALLOWED_PUBLIC_PREFIXES.some((prefix) => {
    if (!reqPath.startsWith(prefix)) return false;
    const rest = reqPath.slice(prefix.length);
    return rest.length > 0 && !rest.split('/').some((seg) => seg.startsWith('.'));
  });
}

function buildCsp() {
  const frameAncestors = IS_PROD
    ? "frame-ancestors 'none'"
    : "frame-ancestors 'self' https://aistudio.google.com https://*.usercontent.goog https://*.google.com";
  return [
    "default-src 'self'",
    "script-src 'self' https://www.gstatic.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "media-src 'self'",
    "font-src 'self'",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://*.firebasestorage.app wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com",
    "frame-src 'self' https://www.google.com https://*.firebaseapp.com https://accounts.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    frameAncestors,
  ].join('; ');
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (parity with netlify.toml)
const CSP_HEADER = buildCsp();
app.use((_req, res, next) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  next();
});

// Redirect /admin and /admin/ to /admin.html
app.get(['/admin', '/admin/'], (_req, res) => {
  res.redirect(302, '/admin.html');
});

// Serve vendored Excel/ZIP browser bundles (identical to dist/js/vendor/*)
app.get('/js/vendor/:file', (req, res) => {
  const mapped = VENDOR_FILE_MAP.get(req.path);
  if (!mapped) return res.status(404).send('Not found');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(mapped);
});

// Strict allowlist gate — deny every non-public file, source file, rule, lockfile, env, or test
app.use((req, res, next) => {
  if (!isPublicStaticPath(req.path)) {
    return res.status(404).send('Not found');
  }
  if (req.path.startsWith('/video/')) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }
  next();
});

// Serve allowlisted static storefront and admin assets
app.use(express.static(__dirname, {
  dotfiles: 'ignore',
}));

app.listen(PORT, HOST, () => {
  console.log(`YIDA Computers server running at http://${HOST}:${PORT}`);
});
