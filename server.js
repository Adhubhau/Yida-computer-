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
  ['/js/vendor/supabase.js', path.join(__dirname, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js')],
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
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://*.firebasestorage.app https://*.supabase.co wss://*.supabase.co wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com",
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

// Server-side AI Computer Shopping Assistant endpoint.
// Strictly grounds every recommendation in the supplied live catalog items (never invents products/prices/stock).
// Uses Gemini (gemini-helium via Interactions API) ONLY when GEMINI_API_KEY is set on the server;
// otherwise returns deterministic catalog-engine recommendations transparently.
app.post('/api/ai/recommend', express.json({ limit: '150kb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const query = typeof body.query === 'string' ? body.query.trim().slice(0, 400) : '';
    const overrides = body.prefs && typeof body.prefs === 'object' ? {
      useCase: typeof body.prefs.useCase === 'string' ? body.prefs.useCase.slice(0, 40) : '',
      budgetMin: Math.max(0, Math.min(10000000, Number(body.prefs.budgetMin) || 0)),
      budgetMax: Math.max(0, Math.min(10000000, Number(body.prefs.budgetMax) || 0)),
      category: typeof body.prefs.category === 'string' ? body.prefs.category.slice(0, 64) : '',
      brand: typeof body.prefs.brand === 'string' ? body.prefs.brand.slice(0, 80) : '',
      priority: typeof body.prefs.priority === 'string' ? body.prefs.priority.slice(0, 30) : '',
    } : {};
    const rawCatalog = Array.isArray(body.catalog) ? body.catalog.slice(0, 200) : [];
    const safeCatalog = rawCatalog
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({
        id: String(p.id).slice(0, 64),
        sku: String(p.sku || '').slice(0, 64),
        name: String(p.name).slice(0, 160),
        brand: String(p.brand || '').slice(0, 80),
        category: String(p.category || '').slice(0, 64),
        price: Math.max(0, Number(p.price) || 0),
        mrp: Math.max(0, Number(p.mrp) || 0),
        stock: Math.max(0, Math.floor(Number(p.stock) || 0)),
        active: p.active !== false,
        ram: Number(p.ram) || 0,
        ssd: Number(p.ssd) || 0,
        tags: Array.isArray(p.tags) ? p.tags.slice(0, 10).map((t) => String(t).slice(0, 32)) : [],
        highlights: Array.isArray(p.highlights) ? p.highlights.slice(0, 10).map((h) => String(h).slice(0, 120)) : [],
        specs: p.specs && typeof p.specs === 'object' ? p.specs : {},
        desc: String(p.desc || '').slice(0, 400),
        images: Array.isArray(p.images) ? p.images.slice(0, 2).map((u) => String(u).slice(0, 500)) : [],
      }));

    const { recommendProducts } = await import('./js/ai-assistant-engine.js');
    const base = recommendProducts(safeCatalog, query, overrides, 3);

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || base.recommendations.length === 0) {
      return res.json({
        ...base,
        aiConfigured: Boolean(apiKey),
        engine: 'catalog',
      });
    }

    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const groundedItems = base.recommendations.map((r) => ({
      id: r.id,
      name: r.name,
      brand: r.brand,
      category: r.category,
      priceInr: r.price,
      mrpInr: r.mrp,
      stock: r.stock,
      processor: r.processor || 'not listed',
      ramGb: r.ram || 'not listed',
      storageGb: r.ssd || 'not listed',
      gpu: r.gpu || 'not listed',
    }));

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      store: false,
      system_instruction: 'You are the Yida Computers shopping advisor. Explain in friendly, simple, concise English (no markdown headers) why the provided IN-STOCK products fit the shopper. STRICT RULE: Mention ONLY products from the supplied JSON list. NEVER invent a product, price, spec, discount, or stock count. Explain CPU, RAM, GPU, and SSD in everyday words.',
      input: JSON.stringify({ shopperQuery: query || 'Help me choose a computer', preferences: base.prefs, groundedCatalogMatches: groundedItems }),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            followUpQuestions: { type: 'array', items: { type: 'string' } },
            productNotes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  whyItFits: { type: 'string' },
                },
                required: ['id', 'whyItFits'],
              },
            },
          },
          required: ['summary', 'productNotes'],
        },
      },
    });

    const parsed = JSON.parse((interaction.output_text || '{}').trim());
    const validIds = new Set(base.recommendations.map((r) => r.id));
    const notesMap = new Map();
    if (Array.isArray(parsed.productNotes)) {
      for (const n of parsed.productNotes) {
        if (n && validIds.has(n.id) && typeof n.whyItFits === 'string') {
          notesMap.set(n.id, n.whyItFits.slice(0, 320));
        }
      }
    }

    const enriched = base.recommendations.map((r) => ({
      ...r,
      aiSummary: notesMap.get(r.id) || '',
    }));

    return res.json({
      ...base,
      aiConfigured: true,
      engine: 'gemini',
      summary: typeof parsed.summary === 'string' && parsed.summary.trim() ? parsed.summary.trim().slice(0, 500) : base.summary,
      followUpQuestions: Array.isArray(parsed.followUpQuestions) && parsed.followUpQuestions.length
        ? parsed.followUpQuestions.slice(0, 3).map((q) => String(q).slice(0, 180))
        : base.followUpQuestions,
      recommendations: enriched,
    });
  } catch (err) {
    console.error('AI recommend endpoint error:', err && err.message ? err.message : err);
    return res.status(502).json({
      ok: false,
      error: 'AI advisor is temporarily unavailable. Using live catalog recommendations instead.',
    });
  }
});

// Public-only Supabase runtime config endpoint (never exposes secrets, service_role, or server keys)
app.get('/js/supabase-env.js', (_req, res) => {
  const url = typeof process.env.VITE_SUPABASE_URL === 'string' ? process.env.VITE_SUPABASE_URL.trim() : '';
  const rawKey = typeof process.env.VITE_SUPABASE_PUBLISHABLE_KEY === 'string' ? process.env.VITE_SUPABASE_PUBLISHABLE_KEY.trim() : '';
  let safeKey = rawKey;
  if (rawKey && (/^(sb_secret_|sbp_)/i.test(rawKey) || /service_role/i.test(rawKey))) {
    safeKey = '';
  } else if (rawKey && rawKey.split('.').length === 3) {
    try {
      const b64 = rawKey.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
      if (payload && typeof payload.role === 'string' && payload.role.toLowerCase() === 'service_role') {
        safeKey = '';
      }
    } catch {
      safeKey = '';
    }
  }
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(`window.__YIDA_SUPABASE_CONFIG__ = Object.freeze(${JSON.stringify({ url, publishableKey: safeKey })});\n`);
});

// Serve vendored Excel/ZIP/Supabase browser bundles (identical to dist/js/vendor/*)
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
