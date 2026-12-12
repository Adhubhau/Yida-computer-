// Firebase Web Modular SDK client for YIDA Computers storefront & admin panel.
// Loads /firebase-applet-config.json, validates Firestore connectivity on boot,
// enforces blueprint-synchronized payload constraints, and wraps every operation
// with structured FirestoreErrorInfo error reporting.
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  limit,
  updateDoc,
  writeBatch,
  serverTimestamp,
  Timestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const BOOTSTRAPPED_ADMINS = new Set([
  'adhwaryurajvaidya6@gmail.com',
  'adhwaryurajvaidya247@gmail.com',
]);

// Blueprint-synchronized validation helpers (verbatim lengths & patterns from firebase-blueprint.json)
const ID_SAFE = /[^a-zA-Z0-9_-]/g;
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const safeId = (v, fallback) => {
  const cleaned = String(v == null ? '' : v).replace(ID_SAFE, '').slice(0, 64);
  return cleaned || fallback;
};
const clampNum = (v, min, max, def = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
};
const cleanList = (arr, maxItems, maxLen) =>
  (Array.isArray(arr) ? arr : [])
    .map((x) => str(x, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
const cleanSpecs = (obj) => {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  Object.entries(obj)
    .slice(0, 40)
    .forEach(([k, v]) => {
      const ck = str(k, 80);
      const cv = str(v, 300);
      if (ck && cv) out[ck] = cv;
    });
  return out;
};

function sanitizeStoreConfig(s, version) {
  return {
    shopName: str(s?.shopName || 'YIDA Computers', 120) || 'YIDA Computers',
    shortName: str(s?.shortName || 'YIDA Computers', 80) || 'YIDA Computers',
    tagline: str(s?.tagline || '', 200),
    phone: str(s?.phone || '', 32),
    whatsapp: String(s?.whatsapp || '').replace(/\D/g, '').slice(0, 24),
    address: str(s?.address || '', 200),
    mapQuery: str(s?.mapQuery || '', 200),
    timing: str(s?.timing || '', 160),
    instagram: str(s?.instagram || '', 240),
    heroKicker: str(s?.heroKicker || '', 120),
    heroTitle: str(s?.heroTitle || '', 160),
    heroSub: str(s?.heroSub || '', 400),
    offerText: str(s?.offerText || '', 300),
    offerActive: Boolean(s?.offerActive),
    showOutOfStock: s?.showOutOfStock !== false,
    lowStockAt: Math.floor(clampNum(s?.lowStockAt, 0, 1000, 3)),
    version: Math.floor(clampNum(version, 0, Number.MAX_SAFE_INTEGER, Date.now())),
    updatedAt: serverTimestamp(),
  };
}

function sanitizeCategory(c, idx) {
  const id = safeId(c?.id, 'cat_' + idx);
  return {
    id,
    name: str(c?.name || id, 80) || id,
    icon: safeId(c?.icon || 'tag', 'tag').slice(0, 40),
    sortOrder: Math.floor(clampNum(c?.sortOrder ?? idx, 0, 1000, idx)),
    updatedAt: serverTimestamp(),
  };
}

function sanitizeProduct(p, idx, existingCreatedAt) {
  const id = safeId(p?.id, 'p_' + idx);
  const ramVal = p?.ram === null || p?.ram === '' || p?.ram === undefined ? null : Math.floor(clampNum(p.ram, 0, 4096, 0));
  const ssdVal = p?.ssd === null || p?.ssd === '' || p?.ssd === undefined ? null : Math.floor(clampNum(p.ssd, 0, 65536, 0));
  const out = {
    id,
    name: str(p?.name || 'Product', 160) || 'Product',
    brand: str(p?.brand || '', 80),
    category: safeId(p?.category, 'laptops'),
    mrp: Math.round(clampNum(p?.mrp, 0, 10000000, 0)),
    price: Math.round(clampNum(p?.price, 0, 10000000, 0)),
    stock: Math.floor(clampNum(p?.stock, 0, 100000, 0)),
    tags: cleanList(p?.tags, 10, 32),
    highlights: cleanList(p?.highlights, 15, 120),
    specs: cleanSpecs(p?.specs),
    desc: str(p?.desc || '', 2000),
    ram: ramVal,
    ssd: ssdVal,
    images: cleanList(p?.images, 10, 500),
    createdAt: existingCreatedAt instanceof Timestamp ? existingCreatedAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  return out;
}

function sanitizeService(s, idx) {
  const id = safeId(s?.id, 's_' + idx);
  return {
    id,
    name: str(s?.name || 'Service', 120) || 'Service',
    desc: str(s?.desc || '', 600),
    price: str(s?.price || '', 80),
    icon: safeId(s?.icon || 'wrench', 'wrench').slice(0, 40),
    sortOrder: Math.floor(clampNum(s?.sortOrder ?? idx, 0, 1000, idx)),
    updatedAt: serverTimestamp(),
  };
}

function sanitizeReview(r, idx, existingCreatedAt) {
  const id = safeId(r?.id, 'rev_' + (idx + 1));
  return {
    id,
    name: str(r?.name || 'Customer', 80) || 'Customer',
    text: str(r?.text || 'Great experience.', 600) || 'Great experience.',
    stars: Math.floor(clampNum(r?.stars, 1, 5, 5)),
    createdAt: existingCreatedAt instanceof Timestamp ? existingCreatedAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

async function createFirebaseAdapter() {
  const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('Missing firebase-applet-config.json');
  const firebaseConfig = await res.json();
  if (!firebaseConfig.projectId || !firebaseConfig.firestoreDatabaseId) {
    throw new Error('Incomplete Firebase configuration');
  }

  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
  const auth = getAuth(app);
  const googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });

  function handleFirestoreError(error, operationType, path) {
    const errInfo = {
      error: error instanceof Error ? error.message : String(error),
      authInfo: {
        userId: auth.currentUser?.uid,
        email: auth.currentUser?.email,
        emailVerified: auth.currentUser?.emailVerified,
        isAnonymous: auth.currentUser?.isAnonymous,
        tenantId: auth.currentUser?.tenantId,
        providerInfo:
          auth.currentUser?.providerData?.map((provider) => ({
            providerId: provider.providerId,
            email: provider.email,
          })) || [],
      },
      operationType,
      path,
    };
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    throw new Error(JSON.stringify(errInfo));
  }

  async function testConnection() {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
    } catch (error) {
      if (error instanceof Error && error.message.includes('the client is offline')) {
        console.error('Please check your Firebase configuration.');
      }
    }
  }
  if (typeof window !== 'undefined') {
    testConnection();
  }

  let authReady = false;
  let currentUser = null;
  let isVerifiedAdmin = false;
  let seeded = false;
  const authListeners = [];
  const docTimestamps = { products: new Map(), reviews: new Map() };
  let lastSnapshotIds = { categories: new Set(), products: new Set(), services: new Set(), reviews: new Set() };
  let configUnsubscribe = null;

  async function resolveAdminStatus(user) {
    if (!user || !user.emailVerified) return false;
    const email = String(user.email || '').trim().toLowerCase();
    if (BOOTSTRAPPED_ADMINS.has(email)) return true;
    const adminPath = `admins/${user.uid}`;
    try {
      const snap = await getDoc(doc(db, 'admins', user.uid));
      return snap.exists() && snap.data()?.role === 'admin';
    } catch (error) {
      if (String(error?.message || '').includes('permission')) return false;
      handleFirestoreError(error, OperationType.GET, adminPath);
      return false;
    }
  }

  let resolveInitialAuth;
  const initialAuthPromise = new Promise((r) => { resolveInitialAuth = r; });

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    isVerifiedAdmin = user ? await resolveAdminStatus(user) : false;
    authReady = true;
    if (resolveInitialAuth) { resolveInitialAuth(); resolveInitialAuth = null; }
    authListeners.forEach((fn) => {
      try { fn({ authReady, user: currentUser, isAdmin: isVerifiedAdmin }); } catch (e) { console.error(e); }
    });
  });

  function seedFallback() {
    const base = JSON.parse(JSON.stringify(window.ATOZ_SEED || { settings: {}, categories: [], products: [], services: [], reviews: [] }));
    base.version = base.version || 1;
    return base;
  }

  async function load() {
    let cfgSnap;
    try {
      cfgSnap = await getDoc(doc(db, 'storeConfig', 'public'));
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, 'storeConfig/public');
    }

    if (!cfgSnap.exists()) {
      seeded = false;
      return seedFallback();
    }

    let catsSnap, prodsSnap, svcsSnap, revsSnap;
    try {
      [catsSnap, prodsSnap, svcsSnap, revsSnap] = await Promise.all([
        getDocs(query(collection(db, 'categories'), limit(50))),
        getDocs(query(collection(db, 'products'), limit(100))),
        getDocs(query(collection(db, 'services'), limit(50))),
        getDocs(query(collection(db, 'reviews'), limit(50))),
      ]);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'catalog');
    }

    seeded = true;
    docTimestamps.products.clear();
    docTimestamps.reviews.clear();

    const cfgData = cfgSnap.data();
    const { updatedAt: _u, version, ...settings } = cfgData;

    const categories = catsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, name, icon }) => ({ id, name, icon }));

    const products = prodsSnap.docs
      .map((d) => {
        const raw = d.data();
        if (raw.createdAt instanceof Timestamp) docTimestamps.products.set(d.id, raw.createdAt);
        const createdMs = raw.createdAt instanceof Timestamp ? raw.createdAt.toMillis() : Date.now();
        return {
          id: d.id,
          name: raw.name,
          brand: raw.brand,
          category: raw.category,
          mrp: raw.mrp,
          price: raw.price,
          stock: raw.stock,
          tags: raw.tags || [],
          highlights: raw.highlights || [],
          specs: raw.specs || {},
          desc: raw.desc || '',
          ram: raw.ram ?? null,
          ssd: raw.ssd ?? null,
          images: raw.images || [],
          createdAt: createdMs,
        };
      })
      .sort((a, b) => (a.id > b.id ? 1 : -1));

    const services = svcsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, name, desc, price, icon }) => ({ id, name, desc, price, icon }));

    const reviews = revsSnap.docs
      .map((d) => {
        const raw = d.data();
        if (raw.createdAt instanceof Timestamp) docTimestamps.reviews.set(d.id, raw.createdAt);
        return { id: d.id, name: raw.name, text: raw.text, stars: raw.stars };
      });

    lastSnapshotIds = {
      categories: new Set(categories.map((c) => c.id)),
      products: new Set(products.map((p) => p.id)),
      services: new Set(services.map((s) => s.id)),
      reviews: new Set(reviews.map((r) => r.id)),
    };

    return {
      version: Number(version) || Date.now(),
      settings,
      categories,
      products,
      services,
      reviews,
    };
  }

  function subscribe(onRemoteVersion) {
    if (configUnsubscribe) configUnsubscribe();
    configUnsubscribe = onSnapshot(
      doc(db, 'storeConfig', 'public'),
      (snap) => {
        if (!snap.exists()) return;
        const v = Number(snap.data()?.version) || 0;
        if (v) onRemoteVersion(v);
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'storeConfig/public');
      },
    );
    return configUnsubscribe;
  }

  async function save(next) {
    if (!isVerifiedAdmin) throw new Error('Sign in with an authorized admin Google account to save changes.');
    const nextVersion = Date.now();
    const batch = writeBatch(db);

    const nextCats = (next.categories || []).map((c, i) => sanitizeCategory(c, i));
    const nextCatIds = new Set(nextCats.map((c) => c.id));
    nextCats.forEach((c) => batch.set(doc(db, 'categories', c.id), c));

    const nextProds = (next.products || []).map((p, i) => {
      const sp = sanitizeProduct(p, i, docTimestamps.products.get(p?.id));
      if (!nextCatIds.has(sp.category) && nextCats[0]) sp.category = nextCats[0].id;
      return sp;
    });
    const nextProdIds = new Set(nextProds.map((p) => p.id));
    nextProds.forEach((p) => batch.set(doc(db, 'products', p.id), p));

    const nextSvcs = (next.services || []).map((s, i) => sanitizeService(s, i));
    const nextSvcIds = new Set(nextSvcs.map((s) => s.id));
    nextSvcs.forEach((s) => batch.set(doc(db, 'services', s.id), s));

    const nextRevs = (next.reviews || []).map((r, i) => sanitizeReview(r, i, docTimestamps.reviews.get(r?.id)));
    const nextRevIds = new Set(nextRevs.map((r) => r.id));
    nextRevs.forEach((r) => batch.set(doc(db, 'reviews', r.id), r));

    // Delete removed documents
    lastSnapshotIds.products.forEach((id) => { if (!nextProdIds.has(id)) batch.delete(doc(db, 'products', id)); });
    lastSnapshotIds.categories.forEach((id) => { if (!nextCatIds.has(id)) batch.delete(doc(db, 'categories', id)); });
    lastSnapshotIds.services.forEach((id) => { if (!nextSvcIds.has(id)) batch.delete(doc(db, 'services', id)); });
    lastSnapshotIds.reviews.forEach((id) => { if (!nextRevIds.has(id)) batch.delete(doc(db, 'reviews', id)); });

    batch.set(doc(db, 'storeConfig', 'public'), sanitizeStoreConfig(next.settings, nextVersion));

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'storeConfig/public');
    }

    seeded = true;
    lastSnapshotIds = {
      categories: nextCatIds,
      products: nextProdIds,
      services: nextSvcIds,
      reviews: nextRevIds,
    };
    return nextVersion;
  }

  async function stock(id, payload, currentData) {
    if (!isVerifiedAdmin) throw new Error('Sign in with an authorized admin Google account to update stock.');
    if (!seeded) {
      // First write initializes Firestore catalog cleanly
      const copy = JSON.parse(JSON.stringify(currentData));
      const p = copy.products.find((x) => x.id === id);
      if (!p) throw new Error('No such product');
      const nextStock = payload.set !== undefined
        ? Math.max(0, Math.floor(payload.set))
        : Math.max(0, (Number(p.stock) || 0) + Math.floor(Number(payload.delta) || 0));
      p.stock = nextStock;
      const version = await save(copy);
      return { stock: nextStock, version };
    }

    const p = currentData.products.find((x) => x.id === id);
    if (!p) throw new Error('No such product');
    const nextStock = Math.min(
      100000,
      Math.max(
        0,
        payload.set !== undefined
          ? Math.floor(payload.set)
          : (Number(p.stock) || 0) + Math.floor(Number(payload.delta) || 0),
      ),
    );
    const nextVersion = Date.now();
    try {
      await updateDoc(doc(db, 'products', id), {
        stock: nextStock,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'storeConfig', 'public'), {
        version: nextVersion,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `products/${id}`);
    }
    return { stock: nextStock, version: nextVersion };
  }

  async function upload(dataUrl) {
    if (!currentUser || !isVerifiedAdmin) throw new Error('Sign in with an authorized admin Google account to upload photos.');
    const token = await currentUser.getIdToken();
    const r = await fetch('/api/image', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ dataUrl }),
    });
    const j = await r.json().catch(() => ({ ok: false, error: 'Upload failed' }));
    if (!r.ok || !j.ok) throw new Error(j.error || 'Image upload failed');
    return j.url;
  }

  async function loginWithGoogle() {
    const cred = await signInWithPopup(auth, googleProvider);
    const user = cred.user;
    const ok = await resolveAdminStatus(user);
    currentUser = user;
    isVerifiedAdmin = ok;
    if (!ok) {
      await signOut(auth);
      currentUser = null;
      isVerifiedAdmin = false;
      throw new Error(`Signed-in account (${user.email || 'unknown'}) is not an authorized store admin.`);
    }
    authListeners.forEach((fn) => {
      try { fn({ authReady: true, user: currentUser, isAdmin: true }); } catch (e) { console.error(e); }
    });
    return user;
  }

  async function logout() {
    await signOut(auth);
    currentUser = null;
    isVerifiedAdmin = false;
  }

  async function reset() {
    return save(seedFallback());
  }

  return {
    config: firebaseConfig,
    waitForAuth: () => initialAuthPromise,
    isAdmin: () => isVerifiedAdmin,
    currentUser: () => currentUser,
    needsSeed: () => !seeded,
    onAuthChange(fn) {
      authListeners.push(fn);
      if (authReady) fn({ authReady, user: currentUser, isAdmin: isVerifiedAdmin });
    },
    load,
    subscribe,
    save,
    stock,
    upload,
    reset,
    loginWithGoogle,
    logout,
  };
}

window.firebaseReadyPromise = createFirebaseAdapter()
  .then((adapter) => {
    window.FirebaseStoreAdapter = adapter;
    return adapter;
  })
  .catch((err) => {
    console.warn('Firebase adapter unavailable, using fallback backend:', err);
    return null;
  });
