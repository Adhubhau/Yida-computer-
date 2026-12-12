/* store.js — the ONE data layer for the storefront and the admin panel.
 *
 * BACKEND = 'firebase' → Firebase Firestore + Google Auth (real-time live sync across all devices).
 * BACKEND = 'cloud'    → Express /api/* fallback.
 * BACKEND = 'local'    → browser localStorage fallback, seeded from data/seed.js.
 * BACKEND = 'auto'     → prefer Firebase Firestore, then cloud API, then localStorage.
 */
(function () {
  const CONFIG = {
    BACKEND: 'auto',
    POLL_MS: 6000,
    LOCAL_KEY: 'atoz_data_v3',
    ADMIN_EMAIL: 'adhwaryurajvaidya247@gmail.com',
  };
  const bc = ('BroadcastChannel' in window) ? new BroadcastChannel('atoz-store') : null;
  let data = null, mode = null, listeners = [], version = 0, pollTimer = null, fb = null;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const emit = (why) => listeners.forEach(fn => { try { fn(data, why); } catch (e) { console.error(e); } });

  async function sha256(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  function session() { try { return JSON.parse(sessionStorage.getItem('atoz_admin') || 'null'); } catch { return null; } }

  /* ---------- cloud adapter ---------- */
  const cloud = {
    async load() {
      const r = await fetch('/api/data', { cache: 'no-store' });
      if (!r.ok) throw new Error('api ' + r.status);
      const j = await r.json(); return j.data;
    },
    async version() { const r = await fetch('/api/version', { cache: 'no-store' }); return (await r.json()).version; },
    async call(path, body, method = 'POST') {
      const s = session() || {};
      const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-admin-email': s.email || '', 'x-admin-pin': s.pin || '' }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({ ok: false, error: 'Network error' }));
      if (!r.ok || j.ok === false) { const e = new Error(j.error || ('Error ' + r.status)); e.status = r.status; throw e; }
      return j;
    },
    async login(email, pin) {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, pin }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Login failed');
    },
    async save(d) { const j = await cloud.call('/api/data', { data: d }, 'PUT'); return j.version; },
    async stock(id, payload) { return cloud.call('/api/stock', Object.assign({ id }, payload)); },
    async upload(dataUrl) { return (await cloud.call('/api/image', { dataUrl })).url; },
    async reset() { return (await cloud.call('/api/reset', {})).version; },
    async pin(newPin) { return cloud.call('/api/pin', { newPin }); },
  };

  /* ---------- local (demo) adapter ---------- */
  const local = {
    async load() {
      const raw = localStorage.getItem(CONFIG.LOCAL_KEY);
      if (raw) return JSON.parse(raw);
      const d = clone(window.ATOZ_SEED); d.version = Date.now();
      localStorage.setItem(CONFIG.LOCAL_KEY, JSON.stringify(d)); return d;
    },
    async login(email, pin) {
      if (String(email).trim().toLowerCase() !== CONFIG.ADMIN_EMAIL) throw new Error('This email is not the admin email.');
      if (!/^\d{4,8}$/.test(String(pin).trim())) throw new Error('PIN must be 4 to 8 digits.');
      const h = await sha256('atoz-demo:' + String(pin).trim());
      const want = localStorage.getItem('atoz_pinhash');
      if (!want) { localStorage.setItem('atoz_pinhash', h); return; }
      if (h !== want) throw new Error('Wrong PIN.');
    },
    async save(d) { d.version = Date.now(); localStorage.setItem(CONFIG.LOCAL_KEY, JSON.stringify(d)); return d.version; },
    async stock() { return null; },
    async upload(dataUrl) { return dataUrl; },
    async reset() { localStorage.removeItem(CONFIG.LOCAL_KEY); return (await local.load()).version; },
    async pin(newPin) { localStorage.setItem('atoz_pinhash', await sha256('atoz-demo:' + newPin)); },
  };

  const A = () => (mode === 'firebase' ? fb : mode === 'cloud' ? cloud : local);

  function startSync() {
    if (bc) bc.onmessage = (ev) => { if (ev.data && ev.data.type === 'changed') refresh('broadcast'); };
    window.addEventListener('storage', (ev) => { if (ev.key === CONFIG.LOCAL_KEY && mode === 'local') refresh('storage'); });
    if (mode === 'firebase' && fb) {
      fb.subscribe(async (remoteVersion) => {
        if (remoteVersion && remoteVersion !== version) {
          await refresh('firestore');
        }
      });
    } else if (mode === 'cloud') {
      const tick = async () => {
        if (document.visibilityState === 'visible') {
          try { const v = await cloud.version(); if (v && v !== version) await refresh('poll'); } catch (e) { /* offline: try next tick */ }
        }
      };
      pollTimer = setInterval(tick, CONFIG.POLL_MS);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
    }
  }
  async function refresh(why) {
    try { data = await A().load(); version = data.version || 0; emit(why); } catch (e) { console.warn('refresh failed', e); }
  }
  function announce() { if (bc) bc.postMessage({ type: 'changed', at: Date.now() }); }

  const Store = {
    get mode() { return mode; },
    config: CONFIG,
    async init() {
      if (data) return data;
      const want = CONFIG.BACKEND;
      if (want === 'firebase' || want === 'auto') {
        try {
          if (window.firebaseReadyPromise) {
            fb = await window.firebaseReadyPromise;
          } else {
            fb = window.FirebaseStoreAdapter || null;
          }
          if (fb) {
            await fb.waitForAuth();
            data = await fb.load();
            mode = 'firebase';
          }
        } catch (e) {
          console.warn('Firebase init failed:', e);
          if (want === 'firebase') throw e;
        }
      }
      if (!data && (want === 'cloud' || want === 'auto')) {
        try { data = await cloud.load(); mode = 'cloud'; }
        catch (e) { if (want === 'cloud') throw e; }
      }
      if (!data) { mode = 'local'; data = await local.load(); }
      version = data.version || 0;
      startSync();
      return data;
    },
    get() { return data; },
    onChange(fn) { listeners.push(fn); },
    onAuthChange(fn) { if (mode === 'firebase' && fb) fb.onAuthChange(fn); },
    isAdmin() {
      if (mode === 'firebase' && fb) return fb.isAdmin();
      return !!session();
    },
    currentUser() {
      if (mode === 'firebase' && fb) return fb.currentUser();
      return null;
    },
    needsSeed() {
      if (mode === 'firebase' && fb) return fb.needsSeed();
      return false;
    },
    async loginWithGoogle() {
      if (mode !== 'firebase' || !fb) throw new Error('Firebase Auth is not initialized.');
      return fb.loginWithGoogle();
    },
    async login(email, pin) {
      if (mode === 'firebase') throw new Error('Please use Google Sign-In for Firebase admin access.');
      await A().login(email, pin);
      sessionStorage.setItem('atoz_admin', JSON.stringify({ email: String(email).trim().toLowerCase(), pin: String(pin).trim() }));
    },
    async logout() {
      sessionStorage.removeItem('atoz_admin');
      if (mode === 'firebase' && fb) await fb.logout();
    },
    async save(next) {
      const v = await A().save(clone(next));
      data = clone(next); data.version = v; version = v; announce(); emit('save'); return v;
    },
    async seedToFirestore() {
      if (mode !== 'firebase' || !fb) return;
      const v = await fb.save(clone(data));
      data.version = v; version = v; announce(); emit('save'); return v;
    },
    async changeStock(id, delta) { return Store._stock(id, { delta }); },
    async setStock(id, value) { return Store._stock(id, { set: value }); },
    async _stock(id, payload) {
      const p = data.products.find(x => x.id === id); if (!p) return;
      if (mode === 'firebase' && fb) {
        const j = await fb.stock(id, payload, data);
        p.stock = j.stock; data.version = j.version; version = j.version;
      } else if (mode === 'cloud') {
        const j = await cloud.stock(id, payload);
        p.stock = j.stock; data.version = j.version; version = j.version;
      } else {
        p.stock = Math.max(0, payload.set !== undefined ? Math.floor(payload.set) : (Number(p.stock) || 0) + payload.delta);
        version = await local.save(data);
      }
      announce(); emit('stock'); return p.stock;
    },
    async uploadImage(dataUrl) { return A().upload(dataUrl); },
    async reset() { await A().reset(); await refresh('reset'); announce(); },
    async changePin(newPin) {
      if (mode === 'firebase') throw new Error('Admin login is secured with Google Sign-In via Firebase Auth.');
      await A().pin(newPin);
      const s = session(); if (s) { s.pin = newPin; sessionStorage.setItem('atoz_admin', JSON.stringify(s)); }
    },
  };
  window.Store = Store;
})();
