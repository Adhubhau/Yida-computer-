// Firebase Web Modular SDK client for YIDA Computers storefront & admin panel.
// Phase 2 & 3 architecture:
// - Google Sign-In ONLY admin authentication verified by Firebase Auth + /admins/{uid} RBAC + Firestore rules
// - Individual Firestore CRUD with optimistic concurrency (rev) and atomic transactional stock updates
// - Cursor-paginated product loading (no 100-product ceiling)
// - Safe chunked bulk imports (<= 200 writes per batch) + Firebase Storage uploads + immutable importLogs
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
  documentId,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  where,
  query,
  limit,
  startAfter,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-storage.js';
import {
  validateImageFile,
  validateImageUrl,
  sanitizeImageList,
  safeUrl,
} from './image-validation.js';
import {
  BULK_CHUNK_SIZE,
  normalizeSku,
  mergeProductNonDestructive,
  chunkOperations,
} from './bulk-import-engine.js';

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

const BOOTSTRAPPED_OWNER_EMAILS = new Set([
  'adhwaryurajvaidya6@gmail.com',
  'adhwaryurajvaidya247@gmail.com',
]);

const PRODUCT_PAGE_SIZE = 100;

// Blueprint-synchronized validation helpers (matching firestore.rules & firebase-blueprint.json)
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
const UNSAFE_SPEC_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);
const cleanSpecs = (obj) => {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  Object.keys(obj)
    .slice(0, 40)
    .forEach((k) => {
      const ck = str(k, 80);
      if (!ck || UNSAFE_SPEC_KEYS.has(ck) || UNSAFE_SPEC_KEYS.has(ck.toLowerCase())) return;
      const cv = str(obj[k], 300);
      if (cv) out[ck] = cv;
    });
  return out;
};

function sanitizeStoreConfig(s, version) {
  const ig = s?.instagram ? safeUrl(String(s.instagram), { allowedProtocols: ['https:'], allowRelative: false, fallback: '' }) : '';
  const rawWaCat = String(s?.whatsappCatalog || 'https://wa.me/c/919921949444').trim();
  const waCat = /^https:\/\/wa\.me\/[^\s<>"'`]+$/.test(rawWaCat) ? rawWaCat.slice(0, 240) : 'https://wa.me/c/919921949444';
  const cleanGstin = String(s?.gstin == null ? '27ADEPW8378E1ZY' : s.gstin).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
  return {
    shopName: str(s?.shopName || 'Yida Computers', 120) || 'Yida Computers',
    shortName: str(s?.shortName || 'Yida Computers', 80) || 'Yida Computers',
    brandSubtitle: str(s?.brandSubtitle ?? 'Yida · By Intus Infotech', 120),
    firmName: str(s?.firmName ?? 'Intus Infotech', 120),
    gstin: cleanGstin,
    tagline: str(s?.tagline || '', 200),
    phone: str(s?.phone ?? '9921949444', 32),
    servicePhone: str(s?.servicePhone ?? '9607949444', 32),
    whatsapp: String(s?.whatsapp || '919921949444').replace(/\D/g, '').slice(0, 24),
    whatsappCatalog: waCat,
    address: str(s?.address || '', 200),
    mapQuery: str(s?.mapQuery || '', 200),
    timing: str(s?.timing || '', 160),
    instagram: str(ig, 240),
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

function sanitizeCategory(c, idx = 0) {
  const id = safeId(c?.id, 'cat_' + idx);
  return {
    id,
    name: str(c?.name || id, 80) || id,
    icon: safeId(c?.icon || 'tag', 'tag').slice(0, 40),
    sortOrder: Math.floor(clampNum(c?.sortOrder ?? idx, 0, 1000, idx)),
    updatedAt: serverTimestamp(),
  };
}

function sanitizeProductFields(p, { fallbackCategory = 'laptops', rev = 1, importBatchId = null } = {}) {
  const ramVal = p?.ram === null || p?.ram === '' || p?.ram === undefined ? null : Math.floor(clampNum(p.ram, 0, 4096, 0));
  const ssdVal = p?.ssd === null || p?.ssd === '' || p?.ssd === undefined ? null : Math.floor(clampNum(p.ssd, 0, 65536, 0));
  const fields = {
    sku: normalizeSku(p?.sku || ''),
    name: str(p?.name || 'Product', 160) || 'Product',
    brand: str(p?.brand || '', 80),
    category: safeId(p?.category, fallbackCategory),
    mrp: Math.round(clampNum(p?.mrp, 0, 10000000, 0)),
    price: Math.round(clampNum(p?.price, 0, 10000000, 0)),
    stock: Math.floor(clampNum(p?.stock, 0, 100000, 0)),
    tags: cleanList(p?.tags, 10, 32),
    highlights: cleanList(p?.highlights, 15, 120),
    specs: cleanSpecs(p?.specs),
    desc: str(p?.desc || '', 2000),
    ram: ramVal,
    ssd: ssdVal,
    images: sanitizeImageList(p?.images, { allowRelative: true }),
    rev: Math.floor(clampNum(rev, 0, 1000000000, 1)),
    updatedAt: serverTimestamp(),
  };
  if (importBatchId) {
    fields.importBatchId = safeId(importBatchId, '').slice(0, 64);
  }
  return fields;
}

function sanitizeProductCreate(p, idx = 0, opts = {}) {
  const id = safeId(p?.id, 'p_' + Date.now().toString(36) + '_' + idx);
  return {
    id,
    ...sanitizeProductFields(p, { ...opts, rev: opts.rev ?? 1 }),
    createdAt: serverTimestamp(),
  };
}

function sanitizeService(s, idx = 0) {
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

function sanitizeReviewCreate(r, idx = 0) {
  const id = safeId(r?.id, 'rev_' + (idx + 1));
  return {
    id,
    name: str(r?.name || 'Customer', 80) || 'Customer',
    text: str(r?.text || 'Great experience.', 600) || 'Great experience.',
    stars: Math.floor(clampNum(r?.stars, 1, 5, 5)),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function mapProductDoc(d) {
  const raw = d.data();
  const createdMs = raw.createdAt instanceof Timestamp ? raw.createdAt.toMillis() : Date.now();
  const updatedMs = raw.updatedAt instanceof Timestamp ? raw.updatedAt.toMillis() : createdMs;
  return {
    id: d.id,
    sku: raw.sku || '',
    name: raw.name || '',
    brand: raw.brand || '',
    category: raw.category || '',
    mrp: Number(raw.mrp) || 0,
    price: Number(raw.price) || 0,
    stock: Number(raw.stock) || 0,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    highlights: Array.isArray(raw.highlights) ? raw.highlights : [],
    specs: raw.specs && typeof raw.specs === 'object' ? raw.specs : {},
    desc: raw.desc || '',
    ram: raw.ram ?? null,
    ssd: raw.ssd ?? null,
    images: Array.isArray(raw.images) ? raw.images : [],
    rev: Number.isInteger(raw.rev) ? raw.rev : 0,
    importBatchId: raw.importBatchId || '',
    createdAt: createdMs,
    updatedAt: updatedMs,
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
  const storage = firebaseConfig.storageBucket ? getStorage(app) : null;
  const googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });

  function handleFirestoreError(error, operationType, path) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    console.error('Firestore Error:', { operationType, path, error: rawMsg });
    if (error && error.code === 'CONFLICT') throw error;
    const isPerm = /permission|insufficient/i.test(rawMsg);
    const err = new Error(
      isPerm
        ? 'Permission denied. Sign in with an authorized Google Admin account.'
        : 'Database request failed. Please check your connection and try again.',
    );
    if (isPerm) err.status = 403;
    throw err;
  }

  let authReady = false;
  let currentUser = null;
  let isVerifiedAdmin = false;
  let seeded = false;
  const authListeners = [];
  let configUnsubscribe = null;

  function notifyAuthListeners(reason = 'auth') {
    const snapshot = {
      authReady,
      user: currentUser,
      isAdmin: isVerifiedAdmin,
      reason,
    };
    authListeners.forEach((fn) => {
      try { fn(snapshot); } catch (e) { console.error(e); }
    });
  }

  async function verifyAdminUser(user, { forceRefresh = false, bootstrapOwner = false } = {}) {
    if (!user || !user.email || user.emailVerified !== true) {
      return { authorized: false, reason: 'Google account email must be verified.' };
    }

    let claims = {};
    let signInProvider = '';
    try {
      const tokenRes = await user.getIdTokenResult(forceRefresh);
      claims = tokenRes.claims || {};
      signInProvider = String(tokenRes.signInProvider || claims.firebase?.sign_in_provider || '');
    } catch {
      return { authorized: false, reason: 'Could not verify Google authentication token.' };
    }

    if (signInProvider !== 'google.com') {
      return { authorized: false, reason: 'Only Google Sign-In is permitted for Yida Computers Admin access.' };
    }

    const email = String(user.email).trim().toLowerCase();
    const isOwner = BOOTSTRAPPED_OWNER_EMAILS.has(email);
    const hasAdminClaim = claims.admin === true;

    let hasAdminDoc = false;
    try {
      const adminSnap = await getDoc(doc(db, 'admins', user.uid));
      if (adminSnap.exists()) {
        const ad = adminSnap.data();
        hasAdminDoc = ad.role === 'admin' && String(ad.email || '').toLowerCase() === email;
      } else if (bootstrapOwner && isOwner) {
        // Bootstrap owner record in /admins/{uid} for RBAC parity (enforced by firestore.rules)
        await setDoc(doc(db, 'admins', user.uid), {
          uid: user.uid,
          email: user.email,
          role: 'admin',
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
    } catch {
      // Non-admins cannot list or write /admins/{uid}; owner/claim check still applies
    }

    if (hasAdminClaim || isOwner || hasAdminDoc) {
      return { authorized: true, email: user.email };
    }

    return {
      authorized: false,
      reason: `Account "${user.email}" is not authorized as a YIDA Computers admin.`,
    };
  }

  let resolveInitialAuth;
  const initialAuthPromise = new Promise((r) => { resolveInitialAuth = r; });

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    if (user) {
      const check = await verifyAdminUser(user, { forceRefresh: false, bootstrapOwner: false });
      isVerifiedAdmin = check.authorized;
    } else {
      isVerifiedAdmin = false;
    }
    authReady = true;
    if (resolveInitialAuth) { resolveInitialAuth(); resolveInitialAuth = null; }
    notifyAuthListeners('state');
  });

  function seedFallback() {
    const base = JSON.parse(JSON.stringify(window.YIDA_SEED || window.ATOZ_SEED || { settings: {}, categories: [], products: [], services: [], reviews: [] }));
    base.version = base.version || 1;
    return base;
  }

  /**
   * Cursor-based page fetcher for products (eliminates the 100-product limit).
   */
  async function loadProductsPage({ pageSize = PRODUCT_PAGE_SIZE, cursor = null } = {}) {
    const clampedSize = Math.max(1, Math.min(200, Math.floor(pageSize) || PRODUCT_PAGE_SIZE));
    const constraints = [orderBy(documentId()), limit(clampedSize)];
    if (cursor) constraints.push(startAfter(cursor));
    const snap = await getDocs(query(collection(db, 'products'), ...constraints));
    const items = snap.docs.map(mapProductDoc);
    const nextCursor = snap.docs.length === clampedSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor, hasMore: Boolean(nextCursor) };
  }

  /**
   * Paginate through ALL products in chunks of 100 using startAfter() cursors.
   */
  async function loadAllProductsPaginated() {
    const all = [];
    let cursor = null;
    let safetyPages = 0;
    while (safetyPages < 100) {
      safetyPages++;
      const page = await loadProductsPage({ pageSize: PRODUCT_PAGE_SIZE, cursor });
      all.push(...page.items);
      if (!page.hasMore) break;
      cursor = page.nextCursor;
    }
    return all;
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

    let catsSnap, products, svcsSnap, revsSnap;
    try {
      [catsSnap, products, svcsSnap, revsSnap] = await Promise.all([
        getDocs(query(collection(db, 'categories'), limit(200))),
        loadAllProductsPaginated(),
        getDocs(query(collection(db, 'services'), limit(200))),
        getDocs(query(collection(db, 'reviews'), limit(200))),
      ]);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'catalog');
    }

    seeded = true;
    const cfgData = cfgSnap.data();
    const { updatedAt: _u, version, ...settings } = cfgData;

    const categories = catsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, name, icon, sortOrder }) => ({ id, name, icon, sortOrder: sortOrder ?? 0 }));

    const services = svcsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, name, desc, price, icon, sortOrder }) => ({ id, name, desc, price, icon, sortOrder: sortOrder ?? 0 }));

    const reviews = revsSnap.docs.map((d) => {
      const raw = d.data();
      return { id: d.id, name: raw.name, text: raw.text, stars: raw.stars };
    });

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
        console.warn('Firestore snapshot listener error:', error?.message || error);
      },
    );
    return configUnsubscribe;
  }

  function assertActiveAdmin() {
    if (!currentUser || !isVerifiedAdmin) {
      const err = new Error('Admin sign-in required. Please sign in with your authorized Google account.');
      err.status = 401;
      throw err;
    }
  }

  async function bumpCatalogVersion() {
    const nextVersion = Date.now();
    const cfgRef = doc(db, 'storeConfig', 'public');
    try {
      await updateDoc(cfgRef, {
        version: nextVersion,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (err && (err.code === 'not-found' || /No document to update/i.test(String(err.message || '')))) {
        const base = seedFallback();
        await setDoc(cfgRef, sanitizeStoreConfig(base.settings || {}, nextVersion));
        seeded = true;
      } else {
        throw err;
      }
    }
    return nextVersion;
  }

  /**
   * One-time non-destructive catalog initialization when storeConfig/public does not exist yet.
   * Uses chunked batches (<= 200 ops) so it never exceeds Firestore's 500-write batch limit.
   */
  async function seedInitialCatalog(seedData) {
    assertActiveAdmin();
    const existingCfg = await getDoc(doc(db, 'storeConfig', 'public'));
    if (existingCfg.exists()) {
      seeded = true;
      throw new Error('Firestore catalog is already initialized. Existing production data will not be overwritten.');
    }

    const nextVersion = Date.now();
    const cats = (seedData.categories || []).map((c, i) => sanitizeCategory(c, i));
    const catIds = new Set(cats.map((c) => c.id));
    const fallbackCat = cats[0]?.id || 'laptops';
    const prods = (seedData.products || []).map((p, i) => {
      const sp = sanitizeProductCreate(p, i, { fallbackCategory: fallbackCat });
      if (!catIds.has(sp.category)) sp.category = fallbackCat;
      return sp;
    });
    const svcs = (seedData.services || []).map((s, i) => sanitizeService(s, i));
    const revs = (seedData.reviews || []).map((r, i) => sanitizeReviewCreate(r, i));

    // Step 1: Categories + Services + Reviews + StoreConfig first (so product category existsAfter checks pass)
    const metaOps = [
      ...cats.map((c) => ({ col: 'categories', id: c.id, data: c })),
      ...svcs.map((s) => ({ col: 'services', id: s.id, data: s })),
      ...revs.map((r) => ({ col: 'reviews', id: r.id, data: r })),
      { col: 'storeConfig', id: 'public', data: sanitizeStoreConfig(seedData.settings, nextVersion) },
    ];
    for (const chunk of chunkOperations(metaOps, BULK_CHUNK_SIZE)) {
      const batch = writeBatch(db);
      chunk.forEach((op) => batch.set(doc(db, op.col, op.id), op.data));
      await batch.commit();
    }

    // Step 2: Products in safe <= 200-op chunks
    for (const chunk of chunkOperations(prods, BULK_CHUNK_SIZE)) {
      const batch = writeBatch(db);
      chunk.forEach((p) => batch.set(doc(db, 'products', p.id), p));
      await batch.commit();
    }

    seeded = true;
    return nextVersion;
  }

  /* ---------- Individual Product CRUD (with optimistic concurrency & createdAt immutability) ---------- */
  async function createProduct(prod) {
    assertActiveAdmin();
    const payload = sanitizeProductCreate(prod, 0);
    try {
      await setDoc(doc(db, 'products', payload.id), payload);
      const version = await bumpCatalogVersion();
      const snap = await getDoc(doc(db, 'products', payload.id));
      return { product: snap.exists() ? mapProductDoc(snap) : { ...payload, createdAt: Date.now(), updatedAt: Date.now() }, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `products/${payload.id}`);
    }
  }

  async function updateProduct(id, patch, { expectedRev = null } = {}) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    if (!prodId) throw new Error('Invalid product ID.');
    const ref = doc(db, 'products', prodId);

    try {
      const updatedRev = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('This product no longer exists. Reload the catalog.');
        const live = snap.data();
        const liveRev = Number.isInteger(live.rev) ? live.rev : 0;

        if (expectedRev !== null && expectedRev !== undefined && liveRev !== Number(expectedRev)) {
          const conflictErr = new Error('This product was modified in another session. Reload to view the latest changes before saving.');
          conflictErr.code = 'CONFLICT';
          conflictErr.liveProduct = mapProductDoc(snap);
          throw conflictErr;
        }

        const nextRev = liveRev + 1;
        // tx.update() strictly omits createdAt & id so Firestore preserves original createdAt
        const updatePayload = sanitizeProductFields(patch, { fallbackCategory: live.category || 'laptops', rev: nextRev });
        tx.update(ref, updatePayload);
        return nextRev;
      });

      const version = await bumpCatalogVersion();
      const freshSnap = await getDoc(ref);
      return {
        product: freshSnap.exists() ? mapProductDoc(freshSnap) : { ...patch, id: prodId, rev: updatedRev },
        version,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `products/${prodId}`);
    }
  }

  async function deleteProduct(id) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    if (!prodId) throw new Error('Invalid product ID.');
    try {
      await deleteDoc(doc(db, 'products', prodId));
      const version = await bumpCatalogVersion();
      return { deletedId: prodId, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `products/${prodId}`);
    }
  }

  /**
   * Atomic transactional stock update — prevents concurrent stock race conditions!
   */
  async function updateStock(id, payload) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    if (!prodId) throw new Error('Invalid product ID.');
    const ref = doc(db, 'products', prodId);

    try {
      const result = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Product no longer exists.');
        const live = snap.data();
        const liveStock = Number(live.stock) || 0;
        const liveRev = Number.isInteger(live.rev) ? live.rev : 0;
        const rawNext = payload.set !== undefined
          ? Math.floor(Number(payload.set) || 0)
          : liveStock + Math.floor(Number(payload.delta) || 0);
        const nextStock = Math.min(100000, Math.max(0, rawNext));
        const nextRev = liveRev + 1;

        tx.update(ref, {
          stock: nextStock,
          rev: nextRev,
          updatedAt: serverTimestamp(),
        });
        return { stock: nextStock, rev: nextRev };
      });

      const version = await bumpCatalogVersion();
      return { ...result, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `products/${prodId}`);
    }
  }

  /* ---------- Individual Category, Service & Settings CRUD ---------- */
  async function saveCategory(cat, isNew = false) {
    assertActiveAdmin();
    const payload = sanitizeCategory(cat, cat.sortOrder ?? 0);
    const ref = doc(db, 'categories', payload.id);
    try {
      if (isNew) {
        await setDoc(ref, payload);
      } else {
        const { id: _omit, ...updatable } = payload;
        await updateDoc(ref, updatable);
      }
      const version = await bumpCatalogVersion();
      return { category: { id: payload.id, name: payload.name, icon: payload.icon, sortOrder: payload.sortOrder }, version };
    } catch (error) {
      handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, `categories/${payload.id}`);
    }
  }

  async function saveCategoriesBatch(categories) {
    assertActiveAdmin();
    const list = (categories || []).map((c, i) => sanitizeCategory({ ...c, sortOrder: i }, i));
    try {
      for (const chunk of chunkOperations(list, BULK_CHUNK_SIZE)) {
        const batch = writeBatch(db);
        for (const c of chunk) {
          batch.set(doc(db, 'categories', c.id), c);
        }
        await batch.commit();
      }
      const version = await bumpCatalogVersion();
      return { categories: list.map(({ id, name, icon, sortOrder }) => ({ id, name, icon, sortOrder })), version };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'categories');
    }
  }

  async function deleteCategory(id) {
    assertActiveAdmin();
    const catId = safeId(id, '');
    if (!catId) throw new Error('Invalid category ID.');
    try {
      const refSnap = await getDocs(query(collection(db, 'products'), where('category', '==', catId), limit(1)));
      if (!refSnap.empty) {
        const refErr = new Error(
          `Cannot delete category "${catId}" because existing product(s) still reference it. Reassign those products to another category first.`,
        );
        refErr.code = 'CATEGORY_IN_USE';
        throw refErr;
      }
      await deleteDoc(doc(db, 'categories', catId));
      const version = await bumpCatalogVersion();
      return { deletedId: catId, version };
    } catch (error) {
      if (error && error.code === 'CATEGORY_IN_USE') throw error;
      handleFirestoreError(error, OperationType.DELETE, `categories/${catId}`);
    }
  }

  async function saveService(svc, isNew = false) {
    assertActiveAdmin();
    const payload = sanitizeService(svc, svc.sortOrder ?? 0);
    const ref = doc(db, 'services', payload.id);
    try {
      if (isNew) {
        await setDoc(ref, payload);
      } else {
        const { id: _omit, ...updatable } = payload;
        await updateDoc(ref, updatable);
      }
      const version = await bumpCatalogVersion();
      return { service: { id: payload.id, name: payload.name, desc: payload.desc, price: payload.price, icon: payload.icon, sortOrder: payload.sortOrder }, version };
    } catch (error) {
      handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, `services/${payload.id}`);
    }
  }

  async function deleteService(id) {
    assertActiveAdmin();
    const svcId = safeId(id, '');
    if (!svcId) throw new Error('Invalid service ID.');
    try {
      await deleteDoc(doc(db, 'services', svcId));
      const version = await bumpCatalogVersion();
      return { deletedId: svcId, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `services/${svcId}`);
    }
  }

  async function saveSettings(settings) {
    assertActiveAdmin();
    const nextVersion = Date.now();
    const payload = sanitizeStoreConfig(settings, nextVersion);
    try {
      await setDoc(doc(db, 'storeConfig', 'public'), payload);
      const { updatedAt: _u, version, ...cleanSettings } = payload;
      return { settings: cleanSettings, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'storeConfig/public');
    }
  }

  /* ---------- Firebase Storage Permanent Image Upload ---------- */
  async function upload(fileOrBlob, productId = 'general') {
    assertActiveAdmin();
    if (!storage) {
      throw new Error('Firebase Storage bucket is not configured in firebase-applet-config.json.');
    }
    if (typeof fileOrBlob === 'string') {
      throw new Error('Base64 data URLs cannot be uploaded. Select a JPEG, PNG, or WebP image file.');
    }
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) {
      throw new Error(check.error);
    }

    const safeProd = safeId(productId, 'general').slice(0, 64);
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
    const fileName = `${Date.now().toString(36)}-${rand}.${check.ext}`;
    const objectRef = storageRef(storage, `products/${safeProd}/${fileName}`);

    try {
      const snap = await uploadBytes(objectRef, fileOrBlob, {
        contentType: check.mime,
        cacheControl: 'public, max-age=31536000, immutable',
      });
      const downloadUrl = await getDownloadURL(snap.ref);
      const urlCheck = validateImageUrl(downloadUrl, { allowRelative: false });
      if (!urlCheck.ok) {
        throw new Error('Storage returned an unexpected image URL.');
      }
      return urlCheck.url;
    } catch (error) {
      const code = String(error?.code || '');
      if (code === 'storage/unauthorized') {
        const err = new Error('Storage upload denied. Confirm storage.rules are deployed and you are signed in with an authorized Google Admin account.');
        err.status = 403;
        throw err;
      }
      if (code === 'storage/bucket-not-found' || code === 'storage/project-not-found') {
        throw new Error('Firebase Storage is not initialized for this project. Enable Storage in Firebase Console and deploy storage.rules.');
      }
      if (code === 'storage/quota-exceeded') {
        throw new Error('Firebase Storage quota exceeded.');
      }
      throw new Error(error instanceof Error ? error.message : 'Firebase Storage upload failed.');
    }
  }

  /* ---------- Bulk Catalog Import (Chunked Writes + Storage Uploads + Import History) ---------- */
  async function bulkImportProducts({ rows = [], fileName = 'import.csv', format = 'csv', onProgress = null } = {}) {
    assertActiveAdmin();
    const batchId = 'imp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const report = (phase, done, total, detail = '') => {
      if (typeof onProgress === 'function') {
        try { onProgress({ phase, done, total, detail }); } catch {}
      }
    };

    const selectedRows = rows.filter((r) => r.selected && (r.status === 'new' || r.status === 'update'));
    const skippedCount = rows.length - selectedRows.length;
    const errors = [];
    let imagesUploaded = 0;
    const writeOps = [];

    // Phase 1: Upload matched ZIP images to Firebase Storage & prepare non-destructive writes
    for (let i = 0; i < selectedRows.length; i++) {
      const row = selectedRows[i];
      report('images', i + 1, selectedRows.length, row.previewProduct?.name || `Row ${row.rowNumber}`);

      const uploadedUrls = [];
      if (Array.isArray(row.matchedZipImages) && row.matchedZipImages.length > 0) {
        for (const zImg of row.matchedZipImages) {
          try {
            const blob = new Blob([zImg.bytes], { type: zImg.mime });
            const url = await upload(blob, row.previewProduct.id);
            uploadedUrls.push(url);
            imagesUploaded++;
          } catch (err) {
            errors.push(`Row ${row.rowNumber} (${zImg.name}): ${err.message}`);
          }
        }
      }

      try {
        if (row.status === 'update' && row.matchedProduct) {
          const merged = mergeProductNonDestructive(row.matchedProduct, {
            ...row.incoming,
            images: [...uploadedUrls, ...(row.incoming.images || [])],
          });
          // Strict updateDoc payload: omits id & createdAt so original createdAt is NEVER overwritten
          const updateData = sanitizeProductFields(merged, {
            fallbackCategory: row.matchedProduct.category || 'laptops',
            rev: (Number(row.matchedProduct.rev) || 0) + 1,
            importBatchId: batchId,
          });
          writeOps.push({ type: 'update', id: row.matchedProduct.id, data: updateData, rowNumber: row.rowNumber });
        } else {
          const createData = sanitizeProductCreate(
            {
              ...row.previewProduct,
              images: sanitizeImageList([...uploadedUrls, ...(row.previewProduct.images || [])], { allowRelative: true }),
            },
            i,
            { importBatchId: batchId, rev: 1 },
          );
          writeOps.push({ type: 'create', id: createData.id, data: createData, rowNumber: row.rowNumber });
        }
      } catch (err) {
        errors.push(`Row ${row.rowNumber}: ${err.message}`);
      }
    }

    // Phase 2: Commit Firestore writes in safe <= 200-op chunks
    let createdCount = 0;
    let updatedCount = 0;
    let failedCount = 0;
    const failedRowSet = new Set();
    const succeededRowNumbers = [];
    const chunks = chunkOperations(writeOps, BULK_CHUNK_SIZE);

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      report('firestore', cIdx + 1, chunks.length, `Writing batch ${cIdx + 1} of ${chunks.length} (${chunk.length} products)`);
      const batch = writeBatch(db);
      for (const op of chunk) {
        const ref = doc(db, 'products', op.id);
        if (op.type === 'update') batch.update(ref, op.data);
        else batch.set(ref, op.data);
      }

      try {
        await batch.commit();
        for (const op of chunk) {
          if (op.type === 'update') updatedCount++;
          else createdCount++;
          succeededRowNumbers.push(op.rowNumber);
        }
      } catch (batchErr) {
        // Fallback to per-document writes for this chunk so one bad row never loses the rest
        for (const op of chunk) {
          try {
            const ref = doc(db, 'products', op.id);
            if (op.type === 'update') {
              await updateDoc(ref, op.data);
              updatedCount++;
            } else {
              await setDoc(ref, op.data);
              createdCount++;
            }
            succeededRowNumbers.push(op.rowNumber);
          } catch (rowErr) {
            failedCount++;
            failedRowSet.add(op.rowNumber);
            errors.push(`Row ${op.rowNumber} (${op.id}): ${rowErr.message || batchErr.message}`);
          }
        }
      }
    }

    // Phase 3: Write immutable audit log to /importLogs/{batchId}
    const cleanFormat = ['csv', 'xlsx', 'xls', 'zip', 'json'].includes(format) ? format : 'csv';
    const logRecord = {
      id: batchId,
      fileName: str(fileName || 'import', 160) || 'import',
      format: cleanFormat,
      totalRows: Math.min(50000, Math.max(0, rows.length)),
      createdCount,
      updatedCount,
      skippedCount,
      failedCount,
      imagesUploaded,
      errorsSample: errors.slice(0, 20).map((e) => str(e, 240)).filter(Boolean),
      adminEmail: str(currentUser?.email || '', 200),
      createdAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'importLogs', batchId), logRecord);
    } catch (logErr) {
      console.warn('Could not write import log:', logErr);
    }

    let version = Date.now();
    if (createdCount > 0 || updatedCount > 0) {
      version = await bumpCatalogVersion().catch(() => version);
    }

    report('done', 1, 1, 'Import complete');
    return {
      batchId,
      version,
      totalRows: rows.length,
      createdCount,
      updatedCount,
      skippedCount,
      failedCount,
      failedRowNumbers: [...failedRowSet],
      succeededRowNumbers,
      imagesUploaded,
      errors,
    };
  }

  async function loadImportLogs(maxItems = 25) {
    assertActiveAdmin();
    try {
      const snap = await getDocs(
        query(collection(db, 'importLogs'), orderBy('createdAt', 'desc'), limit(Math.min(100, maxItems))),
      );
      return snap.docs.map((d) => {
        const raw = d.data();
        return {
          id: d.id,
          fileName: raw.fileName || '',
          format: raw.format || 'csv',
          totalRows: Number(raw.totalRows) || 0,
          createdCount: Number(raw.createdCount) || 0,
          updatedCount: Number(raw.updatedCount) || 0,
          skippedCount: Number(raw.skippedCount) || 0,
          failedCount: Number(raw.failedCount) || 0,
          imagesUploaded: Number(raw.imagesUploaded) || 0,
          errorsSample: Array.isArray(raw.errorsSample) ? raw.errorsSample : [],
          adminEmail: raw.adminEmail || '',
          createdAt: raw.createdAt instanceof Timestamp ? raw.createdAt.toMillis() : Date.now(),
        };
      });
    } catch (error) {
      console.warn('Could not load import logs:', error);
      return [];
    }
  }

  /* ---------- Google Sign-In ONLY Admin Authentication ---------- */
  async function loginWithGoogle() {
    const cred = await signInWithPopup(auth, googleProvider);
    currentUser = cred.user;
    const check = await verifyAdminUser(cred.user, { forceRefresh: true, bootstrapOwner: true });
    if (!check.authorized) {
      await signOut(auth).catch(() => {});
      currentUser = null;
      isVerifiedAdmin = false;
      notifyAuthListeners('unauthorized');
      const err = new Error(check.reason || 'This Google account is not authorized as an admin.');
      err.status = 403;
      throw err;
    }
    isVerifiedAdmin = true;
    notifyAuthListeners('login');
    return { user: currentUser, email: check.email };
  }

  async function checkAdminSession() {
    const user = auth.currentUser || currentUser;
    if (!user) {
      isVerifiedAdmin = false;
      return { signedIn: false, authorizedAdmin: false };
    }
    const check = await verifyAdminUser(user, { forceRefresh: true, bootstrapOwner: true });
    if (!check.authorized) {
      await signOut(auth).catch(() => {});
      currentUser = null;
      isVerifiedAdmin = false;
      notifyAuthListeners('unauthorized');
      return { signedIn: false, authorizedAdmin: false, error: check.reason };
    }
    currentUser = user;
    isVerifiedAdmin = true;
    return { signedIn: true, authorizedAdmin: true, email: check.email };
  }

  async function logout() {
    await signOut(auth);
    currentUser = null;
    isVerifiedAdmin = false;
    notifyAuthListeners('logout');
  }

  return {
    config: firebaseConfig,
    waitForAuth: () => initialAuthPromise,
    isAdmin: () => Boolean(currentUser && isVerifiedAdmin),
    currentUser: () => currentUser,
    needsSeed: () => !seeded,
    onAuthChange(fn) {
      authListeners.push(fn);
      if (authReady) {
        fn({
          authReady,
          user: currentUser,
          isAdmin: isVerifiedAdmin,
          reason: 'init',
        });
      }
    },
    load,
    loadProductsPage,
    subscribe,
    seedInitialCatalog,
    createProduct,
    updateProduct,
    deleteProduct,
    updateStock,
    saveCategory,
    saveCategoriesBatch,
    deleteCategory,
    saveService,
    deleteService,
    saveSettings,
    upload,
    bulkImportProducts,
    loadImportLogs,
    loginWithGoogle,
    checkAdminSession,
    logout,
  };
}

window.firebaseReadyPromise = createFirebaseAdapter()
  .then((adapter) => {
    window.FirebaseStoreAdapter = adapter;
    window.dispatchEvent(new CustomEvent('yida:firebase-ready', { detail: adapter }));
    return adapter;
  })
  .catch((err) => {
    console.warn('Firebase adapter unavailable:', err);
    window.dispatchEvent(new CustomEvent('yida:firebase-ready', { detail: null }));
    return null;
  });
