// YIDA Computers — Node.js / Express server migrated from Cloudflare Worker (_worker.js).
// Storefront reads /api/data; admin writes with email + PIN (checked here, on the server).
// Data is held in memory (seeded from data/products.json) for AI Studio runtime compatibility.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'adhwaryurajvaidya247@gmail.com').trim().toLowerCase();
const DEFAULT_PIN_HASH = process.env.DEFAULT_PIN_HASH || '1cc95e959b7966ac39bba0fd02d4ef2cdc8e76e7a07c2b2433c1c598f5f562cb'; // sha256('atoz-demo:' + PIN)
const MAX_FAILS = 8;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

// In-memory store replacing Cloudflare D1 tables (kv, images, fails)
const kv = new Map();
const images = new Map();
const fails = new Map();

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

async function seedData() {
  const raw = await fs.readFile(path.join(__dirname, 'data', 'products.json'), 'utf8');
  const data = JSON.parse(raw);
  data.version = Date.now();
  kv.set('data', JSON.stringify(data));
  kv.set('version', String(data.version));
  return data;
}

async function getData() {
  const v = kv.get('data');
  return v ? JSON.parse(v) : seedData();
}

function putData(data) {
  data.version = Date.now();
  kv.set('data', JSON.stringify(data));
  kv.set('version', String(data.version));
  return data.version;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'x';
}

function checkAuth(req, email, pin) {
  const ip = getClientIp(req);
  const now = Date.now();
  const f = fails.get(ip);
  if (f && f.n >= MAX_FAILS && now - f.first < FAIL_WINDOW_MS) {
    return { ok: false, status: 429, error: 'Too many wrong attempts. Try again in 15 minutes.' };
  }
  const want = kv.get('pinhash') || DEFAULT_PIN_HASH;
  const okEmail = String(email || '').trim().toLowerCase() === OWNER_EMAIL;
  const okPin = safeEqualHex(sha256('atoz-demo:' + String(pin || '').trim()), want);
  if (okEmail && okPin) {
    if (f) fails.delete(ip);
    return { ok: true };
  }
  if (!f || now - f.first >= FAIL_WINDOW_MS) {
    fails.set(ip, { n: 1, first: now });
  } else {
    f.n += 1;
  }
  return { ok: false, status: 401, error: okEmail ? 'Wrong PIN.' : 'This email is not the admin email.' };
}

function sendJson(res, obj, status = 200) {
  res.status(status).set('Cache-Control', 'no-store').json(obj);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '2.5mb' }));

// Redirect /admin and /admin/ to /admin.html
app.get(['/admin', '/admin/'], (_req, res) => {
  res.redirect(302, '/admin.html');
});

// Serve /media/<file> from /video/<file> with HTTP Range support (Express sendFile handles Range headers natively)
app.get('/media/:name', (req, res) => {
  const name = req.params.name;
  if (!/^[a-z0-9._-]+\.(mp4|webm)$/i.test(name)) {
    return res.status(404).send('Not found');
  }
  const videoPath = path.join(__dirname, 'video', name);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(videoPath, (err) => {
    if (err && !res.headersSent) {
      res.status(404).send('Not found');
    }
  });
});

// ---- Public API routes ----
app.get('/api/version', async (_req, res) => {
  try {
    let v = kv.get('version');
    if (!v) {
      const d = await seedData();
      v = String(d.version);
    }
    sendJson(res, { version: Number(v) });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.get('/api/data', async (_req, res) => {
  try {
    sendJson(res, { data: await getData() });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.get('/api/image/:id', (req, res) => {
  const r = images.get(req.params.id);
  if (!r) return res.status(404).send('Not found');
  const bin = Buffer.from(r.b64, 'base64');
  res.set({
    'Content-Type': r.mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  res.send(bin);
});

app.post('/api/login', (req, res) => {
  const body = req.body || {};
  const a = checkAuth(req, body.email, body.pin);
  return a.ok ? sendJson(res, { ok: true }) : sendJson(res, { ok: false, error: a.error }, a.status);
});

// ---- Firebase ID Token verification (RS256 via Google public JWKS — no IAM needed) ----
let jwksCache = { keys: null, fetchedAt: 0 };
let firebaseProjectId = null;

async function getFirebaseProjectId() {
  if (firebaseProjectId) return firebaseProjectId;
  try {
    const raw = await fs.readFile(path.join(__dirname, 'firebase-applet-config.json'), 'utf8');
    firebaseProjectId = JSON.parse(raw).projectId || '';
  } catch {
    firebaseProjectId = '';
  }
  return firebaseProjectId;
}

async function getFirebaseJwks() {
  const now = Date.now();
  if (jwksCache.keys && now - jwksCache.fetchedAt < 3600_000) return jwksCache.keys;
  const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!r.ok) throw new Error('Unable to fetch Firebase signing keys');
  const j = await r.json();
  jwksCache = { keys: j.keys || [], fetchedAt: now };
  return jwksCache.keys;
}

const ALLOWED_FIREBASE_ADMINS = new Set([
  OWNER_EMAIL,
  'adhwaryurajvaidya6@gmail.com',
]);

async function verifyFirebaseAdminBearer(req) {
  const hdr = req.headers.authorization || '';
  if (!hdr.startsWith('Bearer ')) return { ok: false };
  const token = hdr.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, status: 401, error: 'Invalid auth token' };
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const projId = await getFirebaseProjectId();
    const nowSec = Math.floor(Date.now() / 1000);
    if (!projId || header.alg !== 'RS256' || !header.kid) return { ok: false, status: 401, error: 'Invalid token header' };
    if (payload.aud !== projId || payload.iss !== `https://securetoken.google.com/${projId}`) return { ok: false, status: 401, error: 'Token project mismatch' };
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return { ok: false, status: 401, error: 'Token expired' };
    if (!payload.email_verified || !ALLOWED_FIREBASE_ADMINS.has(String(payload.email || '').toLowerCase())) {
      return { ok: false, status: 403, error: 'Account is not an authorized store admin' };
    }
    const keys = await getFirebaseJwks();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return { ok: false, status: 401, error: 'Unknown signing key' };
    const pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'),
      pubKey,
      Buffer.from(parts[2], 'base64url'),
    );
    if (!verified) return { ok: false, status: 401, error: 'Invalid token signature' };
    return { ok: true };
  } catch {
    return { ok: false, status: 401, error: 'Token verification failed' };
  }
}

// ---- Admin-protected API routes ----
async function requireAdmin(req, res, next) {
  if ((req.headers.authorization || '').startsWith('Bearer ')) {
    const fb = await verifyFirebaseAdminBearer(req);
    if (fb.ok) return next();
    return sendJson(res, { ok: false, error: fb.error || 'Unauthorized' }, fb.status || 401);
  }
  const email = req.headers['x-admin-email'];
  const pin = req.headers['x-admin-pin'];
  const a = checkAuth(req, email, pin);
  if (!a.ok) return sendJson(res, { ok: false, error: a.error }, a.status);
  next();
}

app.put('/api/data', requireAdmin, (req, res) => {
  try {
    const d = req.body?.data;
    if (!d || !Array.isArray(d.products) || typeof d.settings !== 'object' || d.settings === null) {
      return sendJson(res, { ok: false, error: 'Bad data' }, 400);
    }
    const s = JSON.stringify(d);
    if (s.length > 1800000) {
      return sendJson(res, { ok: false, error: 'Data too large (upload photos instead of pasting huge images).' }, 413);
    }
    sendJson(res, { ok: true, version: putData(d) });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.post('/api/stock', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const d = await getData();
    const prod = d.products.find((x) => x.id === body.id);
    if (!prod) return sendJson(res, { ok: false, error: 'No such product' }, 404);
    if (typeof body.set === 'number') {
      prod.stock = Math.max(0, Math.floor(body.set));
    } else {
      prod.stock = Math.max(0, (Number(prod.stock) || 0) + Math.floor(Number(body.delta) || 0));
    }
    const version = putData(d);
    sendJson(res, { ok: true, stock: prod.stock, version });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.post('/api/image', requireAdmin, (req, res) => {
  try {
    const dataUrl = req.body?.dataUrl || '';
    const mt = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
    if (!mt) return sendJson(res, { ok: false, error: 'Send a JPEG, PNG or WebP image' }, 400);
    if (mt[2].length > 1400000) return sendJson(res, { ok: false, error: 'Image too large' }, 413);
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    images.set(id, { mime: mt[1], b64: mt[2], created: Date.now() });
    sendJson(res, { ok: true, url: '/api/image/' + id });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.post('/api/reset', requireAdmin, async (_req, res) => {
  try {
    const d = await seedData();
    sendJson(res, { ok: true, version: d.version });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.post('/api/pin', requireAdmin, (req, res) => {
  try {
    const np = String(req.body?.newPin || '').trim();
    if (!/^\d{4,8}$/.test(np)) return sendJson(res, { ok: false, error: 'PIN must be 4 to 8 digits' }, 400);
    kv.set('pinhash', sha256('atoz-demo:' + np));
    sendJson(res, { ok: true });
  } catch (e) {
    sendJson(res, { ok: false, error: 'Server error: ' + (e?.message || e) }, 500);
  }
});

app.use('/api', (_req, res) => {
  sendJson(res, { ok: false, error: 'Not found' }, 404);
});

// Block direct HTTP access to server/config files before static serving
const BLOCKED_FILES = new Set([
  '/server.js',
  '/_worker.js',
  '/package.json',
  '/package-lock.json',
  '/tab-site.json',
  '/metadata.json',
  '/README.md',
  '/.env',
  '/.env.example',
  '/firestore.rules',
  '/DRAFT_firestore.rules',
  '/firebase-blueprint.json',
  '/eslint.config.mjs',
  '/security_spec.md',
  '/firestore.rules.test.ts',
]);

app.use((req, res, next) => {
  const p = req.path;
  if (
    BLOCKED_FILES.has(p) ||
    p.startsWith('/node_modules') ||
    p.startsWith('/.')
  ) {
    return res.status(404).send('Not found');
  }
  next();
});

// Serve static storefront and admin assets from project root
app.use(express.static(__dirname, {
  extensions: ['html'],
  dotfiles: 'ignore',
}));

// JSON body parse error handler
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return sendJson(res, { ok: false, error: 'Payload too large' }, 413);
  }
  if (err instanceof SyntaxError && 'body' in err) {
    return sendJson(res, { ok: false, error: 'Invalid JSON' }, 400);
  }
  next(err);
});

app.listen(PORT, HOST, () => {
  console.log(`YIDA Computers server running at http://${HOST}:${PORT}`);
});
