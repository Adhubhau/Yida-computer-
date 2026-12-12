// A to Z Computer Sales & Service — tiny API on Cloudflare Workers + D1.
// Storefront reads /api/data; admin writes with email + PIN (checked here, on the server).
const OWNER_EMAIL = 'adhwaryurajvaidya247@gmail.com';
const DEFAULT_PIN_HASH = '1cc95e959b7966ac39bba0fd02d4ef2cdc8e76e7a07c2b2433c1c598f5f562cb'; // sha256('atoz-demo:' + PIN). Change PIN from the admin panel.
const MAX_FAILS = 8, FAIL_WINDOW_MS = 15 * 60 * 1000;

const J = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, mime TEXT, b64 TEXT, created INTEGER)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS fails (ip TEXT PRIMARY KEY, n INTEGER, first INTEGER)'),
  ]);
  ready = true;
}
async function kvGet(env, k) { const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first(); return r ? r.v : null; }
async function seedData(env, req) {
  const res = await env.ASSETS.fetch(new Request(new URL('/data/products.json', req.url)));
  const data = await res.json();
  data.version = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').bind('data', JSON.stringify(data)),
    env.DB.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').bind('version', String(data.version)),
  ]);
  return data;
}
async function getData(env, req) {
  const v = await kvGet(env, 'data');
  return v ? JSON.parse(v) : seedData(env, req);
}
async function putData(env, data) {
  data.version = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').bind('data', JSON.stringify(data)),
    env.DB.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').bind('version', String(data.version)),
  ]);
  return data.version;
}
async function checkAuth(env, req, email, pin) {
  const ip = req.headers.get('cf-connecting-ip') || 'x';
  const now = Date.now();
  const f = await env.DB.prepare('SELECT n, first FROM fails WHERE ip=?').bind(ip).first();
  if (f && f.n >= MAX_FAILS && now - f.first < FAIL_WINDOW_MS) return { ok: false, status: 429, error: 'Too many wrong attempts. Try again in 15 minutes.' };
  const want = (await kvGet(env, 'pinhash')) || DEFAULT_PIN_HASH;
  const okEmail = String(email || '').trim().toLowerCase() === OWNER_EMAIL;
  const okPin = (await sha256('atoz-demo:' + String(pin || '').trim())) === want;
  if (okEmail && okPin) { if (f) await env.DB.prepare('DELETE FROM fails WHERE ip=?').bind(ip).run(); return { ok: true }; }
  if (!f || now - f.first >= FAIL_WINDOW_MS) await env.DB.prepare('INSERT OR REPLACE INTO fails (ip,n,first) VALUES (?,1,?)').bind(ip, now).run();
  else await env.DB.prepare('UPDATE fails SET n=n+1 WHERE ip=?').bind(ip).run();
  return { ok: false, status: 401, error: okEmail ? 'Wrong PIN.' : 'This email is not the admin email.' };
}
// Hero video files with HTTP Range support (iPhone Safari only plays video when the server answers byte ranges).
// /media/<file> serves /video/<file> from the static assets; nothing else is touched.
async function serveMedia(req, env, url) {
  const name = url.pathname.slice('/media/'.length);
  if (!/^[a-z0-9._-]+\.(mp4|webm)$/i.test(name)) return new Response('Not found', { status: 404 });
  const src = await env.ASSETS.fetch(new Request(new URL('/video/' + name, req.url)));
  if (!src.ok) return new Response('Not found', { status: 404 });
  const buf = await src.arrayBuffer();
  const size = buf.byteLength;
  const type = name.endsWith('.webm') ? 'video/webm' : 'video/mp4';
  const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=86400', 'etag': src.headers.get('etag') || '' };
  const range = req.headers.get('range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (m && (m[1] !== '' || m[2] !== '')) {
    let start, end;
    if (m[1] === '') { const n = Math.min(Number(m[2]), size); start = size - n; end = size - 1; }
    else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
    const body = req.method === 'HEAD' ? null : buf.slice(start, end + 1);
    return new Response(body, { status: 206, headers: { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
  }
  return new Response(req.method === 'HEAD' ? null : buf, { status: 200, headers: { ...base, 'content-length': String(size) } });
}
function authFrom(req) { return { email: req.headers.get('x-admin-email'), pin: req.headers.get('x-admin-pin') }; }

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/admin' || p === '/admin/') return Response.redirect(new URL('/admin.html', req.url).toString(), 302);
    if (p.startsWith('/media/')) return serveMedia(req, env, url);
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      await init(env);
      const m = req.method;
      if (p === '/api/version' && m === 'GET') {
        let v = await kvGet(env, 'version');
        if (!v) { const d = await seedData(env, req); v = String(d.version); }
        return J({ version: Number(v) });
      }
      if (p === '/api/data' && m === 'GET') return J({ data: await getData(env, req) });
      if (p.startsWith('/api/image/') && m === 'GET') {
        const id = p.slice('/api/image/'.length);
        const r = await env.DB.prepare('SELECT mime, b64 FROM images WHERE id=?').bind(id).first();
        if (!r) return new Response('Not found', { status: 404 });
        const bin = Uint8Array.from(atob(r.b64), c => c.charCodeAt(0));
        return new Response(bin, { headers: { 'content-type': r.mime, 'cache-control': 'public, max-age=31536000, immutable' } });
      }
      // ---- everything below needs the admin email + PIN ----
      let body = {};
      if (m === 'POST' || m === 'PUT') { try { body = await req.json(); } catch { body = {}; } }
      if (p === '/api/login' && m === 'POST') {
        const a = await checkAuth(env, req, body.email, body.pin);
        return a.ok ? J({ ok: true }) : J({ ok: false, error: a.error }, a.status);
      }
      const { email, pin } = authFrom(req);
      const a = await checkAuth(env, req, email, pin);
      if (!a.ok) return J({ ok: false, error: a.error }, a.status);

      if (p === '/api/data' && m === 'PUT') {
        const d = body.data;
        if (!d || !Array.isArray(d.products) || typeof d.settings !== 'object') return J({ ok: false, error: 'Bad data' }, 400);
        const s = JSON.stringify(d);
        if (s.length > 1800000) return J({ ok: false, error: 'Data too large (upload photos instead of pasting huge images).' }, 413);
        return J({ ok: true, version: await putData(env, d) });
      }
      if (p === '/api/stock' && m === 'POST') {
        const d = await getData(env, req);
        const prod = d.products.find(x => x.id === body.id);
        if (!prod) return J({ ok: false, error: 'No such product' }, 404);
        if (typeof body.set === 'number') prod.stock = Math.max(0, Math.floor(body.set));
        else prod.stock = Math.max(0, (Number(prod.stock) || 0) + Math.floor(Number(body.delta) || 0));
        const version = await putData(env, d);
        return J({ ok: true, stock: prod.stock, version });
      }
      if (p === '/api/image' && m === 'POST') {
        const mt = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(body.dataUrl || '');
        if (!mt) return J({ ok: false, error: 'Send a JPEG, PNG or WebP image' }, 400);
        if (mt[2].length > 1400000) return J({ ok: false, error: 'Image too large' }, 413);
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        await env.DB.prepare('INSERT INTO images (id,mime,b64,created) VALUES (?,?,?,?)').bind(id, mt[1], mt[2], Date.now()).run();
        return J({ ok: true, url: '/api/image/' + id });
      }
      if (p === '/api/reset' && m === 'POST') { const d = await seedData(env, req); return J({ ok: true, version: d.version }); }
      if (p === '/api/pin' && m === 'POST') {
        const np = String(body.newPin || '').trim();
        if (!/^\d{4,8}$/.test(np)) return J({ ok: false, error: 'PIN must be 4 to 8 digits' }, 400);
        await env.DB.prepare('INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)').bind('pinhash', await sha256('atoz-demo:' + np)).run();
        return J({ ok: true });
      }
      return J({ ok: false, error: 'Not found' }, 404);
    } catch (e) {
      return J({ ok: false, error: 'Server error: ' + (e && e.message || e) }, 500);
    }
  }
};
