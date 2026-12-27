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
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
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
import {
  canTransitionOrderStatus,
  canTransitionPaymentStatus,
  generateOrderId,
  validateUtr,
  validateMobile,
  validateAddress,
  calculateOrderTotals,
  validateUpiId,
  executeAdminOrderUpdateTx,
} from './ecommerce-engine.js';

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
  const lowStockVal = p?.lowStockAt === null || p?.lowStockAt === '' || p?.lowStockAt === undefined
    ? null
    : Math.floor(clampNum(p.lowStockAt, 0, 1000, 3));
  const fields = {
    sku: normalizeSku(p?.sku || ''),
    name: str(p?.name || 'Product', 160) || 'Product',
    brand: str(p?.brand || '', 80),
    category: safeId(p?.category, fallbackCategory),
    mrp: Math.round(clampNum(p?.mrp, 0, 10000000, 0)),
    price: Math.round(clampNum(p?.price, 0, 10000000, 0)),
    stock: Math.floor(clampNum(p?.stock, 0, 100000, 0)),
    lowStockAt: lowStockVal,
    active: p?.active !== false,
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
    lowStockAt: raw.lowStockAt == null ? null : Number(raw.lowStockAt),
    active: raw.active !== false,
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

function defaultPaymentSettings() {
  return {
    enabled: false,
    upiId: '',
    payeeName: 'Yida Computers',
    qrImageUrl: '',
    instructions: 'Scan the UPI QR code above, pay the exact order total, then enter your UTR / Transaction ID below for manual verification.',
    deliveryCharge: 0,
    freeDeliveryAbove: 0,
    pickupInstructions: 'Pick up at Yida Computers store during working hours. Carry your Order ID and valid ID proof.',
    version: 0,
  };
}

function sanitizePaymentSettings(s, version) {
  const upiRes = validateUpiId(s?.upiId || '');
  if (!upiRes.ok) throw new Error(upiRes.error);
  let qrUrl = String(s?.qrImageUrl || '').trim();
  if (qrUrl) {
    const chk = validateImageUrl(qrUrl, { allowRelative: false });
    if (!chk.ok) throw new Error(`QR image URL invalid: ${chk.error}`);
    qrUrl = chk.url;
  }
  return {
    enabled: Boolean(s?.enabled),
    upiId: upiRes.upiId,
    payeeName: str(s?.payeeName || 'Yida Computers', 100) || 'Yida Computers',
    qrImageUrl: qrUrl,
    instructions: str(s?.instructions || '', 600),
    deliveryCharge: Math.max(0, Math.min(50000, Math.round(Number(s?.deliveryCharge) || 0))),
    freeDeliveryAbove: Math.max(0, Math.min(10000000, Math.round(Number(s?.freeDeliveryAbove) || 0))),
    pickupInstructions: str(s?.pickupInstructions || '', 600),
    version: Math.floor(clampNum(version, 0, Number.MAX_SAFE_INTEGER, Date.now())),
    updatedAt: serverTimestamp(),
  };
}

function mapTimestampMs(v, fallback = Date.now()) {
  if (v instanceof Timestamp) return v.toMillis();
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return fallback;
}

function mapOrderDoc(d) {
  const raw = d.data();
  const createdAt = mapTimestampMs(raw.createdAt, Date.now());
  return {
    id: d.id,
    orderId: raw.orderId || d.id,
    customerId: raw.customerId || '',
    customerName: raw.customerName || '',
    customerEmail: raw.customerEmail || '',
    customerPhone: raw.customerPhone || '',
    deliveryMethod: raw.deliveryMethod || 'Home delivery',
    shippingAddress: raw.shippingAddress || null,
    items: Array.isArray(raw.items) ? raw.items : [],
    mrpTotal: Number(raw.mrpTotal) || 0,
    subtotal: Number(raw.subtotal) || 0,
    discount: Number(raw.discount) || 0,
    deliveryCharge: Number(raw.deliveryCharge) || 0,
    total: Number(raw.total) || 0,
    status: raw.status || 'Pending',
    paymentStatus: raw.paymentStatus || 'Pending',
    cancelReason: raw.cancelReason || '',
    returnReason: raw.returnReason || '',
    adminNote: raw.adminNote || '',
    courierName: raw.courierName || '',
    trackingNumber: raw.trackingNumber || '',
    trackingUrl: raw.trackingUrl || '',
    estimatedDelivery: raw.estimatedDelivery || '',
    createdAt,
    updatedAt: mapTimestampMs(raw.updatedAt, createdAt),
  };
}

function mapPaymentDoc(d) {
  const raw = d.data();
  const createdAt = mapTimestampMs(raw.createdAt, Date.now());
  return {
    orderId: raw.orderId || d.id,
    customerId: raw.customerId || '',
    method: raw.method || 'UPI QR',
    amount: Number(raw.amount) || 0,
    upiId: raw.upiId || '',
    utr: raw.utr || '',
    screenshotUrl: raw.screenshotUrl || '',
    screenshotPath: raw.screenshotPath || '',
    screenshotFileName: raw.screenshotFileName || '',
    screenshotStatus: raw.screenshotStatus || 'none',
    status: raw.status || 'Pending',
    adminNote: raw.adminNote || '',
    verifiedBy: raw.verifiedBy || '',
    verifiedAt: raw.verifiedAt ? mapTimestampMs(raw.verifiedAt, 0) : null,
    submittedAt: raw.submittedAt ? mapTimestampMs(raw.submittedAt, 0) : null,
    createdAt,
    updatedAt: mapTimestampMs(raw.updatedAt, createdAt),
  };
}

function mapTrackingDoc(d) {
  const raw = d.data();
  return {
    orderId: raw.orderId || d.id,
    customerId: raw.customerId || '',
    deliveryMethod: raw.deliveryMethod || 'Home delivery',
    currentStatus: raw.currentStatus || 'Pending',
    paymentStatus: raw.paymentStatus || 'Pending',
    courierName: raw.courierName || '',
    trackingNumber: raw.trackingNumber || '',
    trackingUrl: raw.trackingUrl || '',
    estimatedDelivery: raw.estimatedDelivery || '',
    events: Array.isArray(raw.events) ? raw.events : [],
    updatedAt: mapTimestampMs(raw.updatedAt, Date.now()),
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
    const isCustomerPath = typeof path === 'string' && path.startsWith('customers/');
    const msg = isPerm
      ? (isCustomerPath
          ? 'Unable to access your customer profile right now. Please sign out and sign back in, or confirm Firestore security rules are deployed.'
          : 'Permission denied. Sign in with an authorized Google Admin account.')
      : 'Database request failed. Please check your connection and try again.';
    const err = new Error(msg);
    if (isPerm) err.status = 403;
    throw err;
  }

  let authReady = false;
  let currentUser = null;
  let isVerifiedAdmin = false;
  let cachedCustomerProfile = null;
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
    const prevUid = currentUser?.uid || null;
    currentUser = user;
    if (!user || user.uid !== prevUid) {
      cachedCustomerProfile = null;
    }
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

    let catsSnap, products, svcsSnap, revsSnap, bannersSnap, offersSnap;
    try {
      [catsSnap, products, svcsSnap, revsSnap, bannersSnap, offersSnap] = await Promise.all([
        getDocs(query(collection(db, 'categories'), limit(200))),
        loadAllProductsPaginated(),
        getDocs(query(collection(db, 'services'), limit(200))),
        getDocs(query(collection(db, 'reviews'), limit(200))),
        getDocs(query(collection(db, 'banners'), limit(100))).catch(() => ({ docs: [] })),
        getDocs(query(collection(db, 'offers'), limit(100))).catch(() => ({ docs: [] })),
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

    const banners = bannersSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, kicker, title, subtitle, ctaLabel, ctaHref, imageUrl, bgColor, active, sortOrder }) => ({
        id,
        kicker: kicker || '',
        title: title || '',
        subtitle: subtitle || '',
        ctaLabel: ctaLabel || '',
        ctaHref: ctaHref || '#shop',
        imageUrl: imageUrl || '',
        bgColor: bgColor || '#0f4cc4',
        active: active !== false,
        sortOrder: sortOrder ?? 0,
      }));

    const offers = offersSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map(({ id, title, code, badge, desc, discountPercent, minOrder, validUntil, active, sortOrder }) => ({
        id,
        title: title || '',
        code: code || '',
        badge: badge || '',
        desc: desc || '',
        discountPercent: Number(discountPercent) || 0,
        minOrder: Number(minOrder) || 0,
        validUntil: validUntil || '',
        active: active !== false,
        sortOrder: sortOrder ?? 0,
      }));

    return {
      version: Number(version) || Date.now(),
      settings,
      categories,
      products,
      services,
      reviews,
      banners,
      offers,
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

  /* ---------- Public Payment Settings (/payment_settings/public) ---------- */
  async function loadPaymentSettings() {
    try {
      const snap = await getDoc(doc(db, 'payment_settings', 'public'));
      if (!snap.exists()) return defaultPaymentSettings();
      const { updatedAt: _u, ...rest } = snap.data();
      return { ...defaultPaymentSettings(), ...rest };
    } catch (error) {
      console.warn('Could not load payment_settings/public:', error?.message || error);
      return defaultPaymentSettings();
    }
  }

  async function savePaymentSettings(settings) {
    assertActiveAdmin();
    const nextVersion = Date.now();
    const payload = sanitizePaymentSettings(settings, nextVersion);
    try {
      await setDoc(doc(db, 'payment_settings', 'public'), payload);
      const { updatedAt: _u, ...clean } = payload;
      return clean;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'payment_settings/public');
    }
  }

  /* ---------- Customer Auth (Google + Email/Password — NEVER grants Admin) ---------- */
  function getActiveAuthUser() {
    return auth.currentUser || currentUser || null;
  }

  function assertActiveCustomer() {
    const user = getActiveAuthUser();
    if (!user || !user.uid) {
      const err = new Error('Please sign in to your customer account to continue.');
      err.status = 401;
      throw err;
    }
    currentUser = user;
    return user;
  }

  function mapCustomerDoc(uid, user, raw) {
    return {
      uid,
      name: raw.name || user.displayName || '',
      email: raw.email || user.email || '',
      phone: raw.phone || '',
      provider: raw.provider || '',
      addresses: Array.isArray(raw.addresses) ? raw.addresses : [],
      wishlist: Array.isArray(raw.wishlist) ? raw.wishlist : [],
      createdAt: mapTimestampMs(raw.createdAt, Date.now()),
      updatedAt: mapTimestampMs(raw.updatedAt, Date.now()),
    };
  }

  async function ensureCustomerDoc(user, overrides = {}) {
    if (!user || typeof user.uid !== 'string' || !user.uid) {
      throw new Error('Please sign in to your customer account to continue.');
    }
    const ref = doc(db, 'customers', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const email = str(user.email || '', 200);
      if (email.length < 3 || !email.includes('@')) {
        throw new Error('Your account is missing a verified email address required to create a customer profile.');
      }
      const providerId = user.providerData && user.providerData[0] ? user.providerData[0].providerId : 'password';
      const initial = {
        uid: user.uid,
        name: str(overrides.name || user.displayName || email.split('@')[0], 100) || 'Customer',
        email,
        phone: str(overrides.phone || '', 20),
        provider: str(providerId, 40),
        addresses: [],
        wishlist: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(ref, initial);
      const created = { ...initial, createdAt: Date.now(), updatedAt: Date.now() };
      cachedCustomerProfile = created;
      return created;
    }
    const mapped = mapCustomerDoc(user.uid, user, snap.data());
    cachedCustomerProfile = mapped;
    return mapped;
  }

  function mapAuthError(err) {
    const code = String(err?.code || '');
    if (code === 'auth/email-already-in-use') return new Error('An account with this email already exists. Try signing in instead.');
    if (code === 'auth/weak-password') return new Error('Password must be at least 6 characters long.');
    if (code === 'auth/invalid-email') return new Error('Enter a valid email address.');
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      return new Error('Incorrect email or password. Please check and try again.');
    }
    if (code === 'auth/operation-not-allowed') {
      return new Error('Email/Password sign-in is not enabled yet in Firebase Console. Use Google Sign-In or enable Email/Password under Authentication → Sign-in method.');
    }
    if (code === 'auth/popup-closed-by-user') return new Error('Sign-in popup was closed before completing.');
    return new Error(err?.message || 'Authentication failed. Please try again.');
  }

  async function registerCustomer({ name, email, password, phone }) {
    const cleanName = str(name, 100);
    const cleanEmail = str(email, 200);
    if (cleanName.length < 2) throw new Error('Enter your full name.');
    if (!cleanEmail.includes('@')) throw new Error('Enter a valid email address.');
    if (String(password || '').length < 6) throw new Error('Password must be at least 6 characters.');
    const phoneRes = validateMobile(phone || '');
    if (!phoneRes.ok) throw new Error(phoneRes.error);

    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
      currentUser = cred.user;
      isVerifiedAdmin = false;
      const profile = await ensureCustomerDoc(cred.user, { name: cleanName, phone: phoneRes.phone });
      notifyAuthListeners('customer_login');
      return { user: cred.user, profile };
    } catch (err) {
      throw mapAuthError(err);
    }
  }

  async function loginCustomerEmail({ email, password }) {
    try {
      const cred = await signInWithEmailAndPassword(auth, str(email, 200), String(password || ''));
      currentUser = cred.user;
      isVerifiedAdmin = false;
      const profile = await ensureCustomerDoc(cred.user);
      notifyAuthListeners('customer_login');
      return { user: cred.user, profile };
    } catch (err) {
      throw mapAuthError(err);
    }
  }

  async function loginCustomerGoogle() {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      currentUser = cred.user;
      const check = await verifyAdminUser(cred.user, { forceRefresh: false, bootstrapOwner: false });
      isVerifiedAdmin = check.authorized;
      const profile = await ensureCustomerDoc(cred.user);
      notifyAuthListeners('customer_login');
      return { user: cred.user, profile, isAdmin: isVerifiedAdmin };
    } catch (err) {
      throw mapAuthError(err);
    }
  }

  async function resetCustomerPassword(email) {
    const cleanEmail = str(email, 200);
    if (!cleanEmail.includes('@')) throw new Error('Enter your account email address first.');
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return true;
    } catch (err) {
      throw mapAuthError(err);
    }
  }

  async function loadCustomerProfile({ forceRefresh = false } = {}) {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    if (!forceRefresh && cachedCustomerProfile && cachedCustomerProfile.uid === user.uid) {
      return cachedCustomerProfile;
    }
    try {
      return await ensureCustomerDoc(user);
    } catch (error) {
      cachedCustomerProfile = null;
      handleFirestoreError(error, OperationType.GET, `customers/${user.uid}`);
    }
  }

  async function saveCustomerProfile({ name, phone, addresses, wishlist }) {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    const ref = doc(db, 'customers', user.uid);
    const existingProfile = (cachedCustomerProfile && cachedCustomerProfile.uid === user.uid)
      ? cachedCustomerProfile
      : await ensureCustomerDoc(user);

    const nextName = str(name ?? existingProfile.name, 100) || existingProfile.name || 'Customer';
    let nextPhone = existingProfile.phone || '';
    if (phone !== undefined && String(phone).trim() !== '') {
      const ph = validateMobile(phone);
      if (!ph.ok) throw new Error(ph.error);
      nextPhone = ph.phone;
    } else if (phone === '') {
      nextPhone = '';
    }

    const rawAddrs = Array.isArray(addresses) ? addresses : existingProfile.addresses;
    const cleanAddrs = rawAddrs.slice(0, 5).map((a) => {
      const res = validateAddress(a);
      if (!res.ok) throw new Error(res.error);
      return {
        id: safeId(a.id, 'addr_' + Math.random().toString(36).slice(2, 8)),
        label: str(a.label || 'Home', 32) || 'Home',
        ...res.address,
      };
    });

    const rawWish = Array.isArray(wishlist) ? wishlist : existingProfile.wishlist;
    const cleanWish = [...new Set(rawWish.map((x) => safeId(x, '')).filter(Boolean))].slice(0, 100);

    try {
      await updateDoc(ref, {
        name: nextName,
        phone: nextPhone,
        addresses: cleanAddrs,
        wishlist: cleanWish,
        updatedAt: serverTimestamp(),
      });
      const updated = {
        ...existingProfile,
        name: nextName,
        phone: nextPhone,
        addresses: cleanAddrs,
        wishlist: cleanWish,
        updatedAt: Date.now(),
      };
      cachedCustomerProfile = updated;
      return updated;
    } catch (error) {
      if (error?.code === 'not-found') {
        try {
          await ensureCustomerDoc(user, { name: nextName, phone: nextPhone });
          await updateDoc(ref, {
            name: nextName,
            phone: nextPhone,
            addresses: cleanAddrs,
            wishlist: cleanWish,
            updatedAt: serverTimestamp(),
          });
          const updated = {
            ...cachedCustomerProfile,
            name: nextName,
            phone: nextPhone,
            addresses: cleanAddrs,
            wishlist: cleanWish,
            updatedAt: Date.now(),
          };
          cachedCustomerProfile = updated;
          return updated;
        } catch (retryErr) {
          cachedCustomerProfile = null;
          handleFirestoreError(retryErr, OperationType.UPDATE, `customers/${user.uid}`);
        }
      }
      cachedCustomerProfile = null;
      handleFirestoreError(error, OperationType.UPDATE, `customers/${user.uid}`);
    }
  }

  async function loadCustomerCart() {
    if (!currentUser) return null;
    try {
      const snap = await getDoc(doc(db, 'carts', currentUser.uid));
      if (!snap.exists()) return [];
      const raw = snap.data().items;
      return Array.isArray(raw) ? raw.filter((it) => it && typeof it.id === 'string' && Number(it.qty) >= 1) : [];
    } catch {
      return null;
    }
  }

  async function saveCustomerCart(items) {
    if (!currentUser) return false;
    const clean = (Array.isArray(items) ? items : [])
      .filter((it) => it && typeof it.id === 'string' && Number(it.qty) >= 1)
      .slice(0, 50)
      .map((it) => ({ id: safeId(it.id, ''), qty: Math.max(1, Math.min(100, Math.floor(Number(it.qty) || 1))) }))
      .filter((it) => Boolean(it.id));
    try {
      await setDoc(doc(db, 'carts', currentUser.uid), {
        uid: currentUser.uid,
        items: clean,
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      console.warn('Could not sync cart to Firestore:', error?.message || error);
      return false;
    }
  }

  /* ---------- Private Payment Screenshot Upload (Spark-safe) ---------- */
  async function uploadPaymentScreenshot(fileOrBlob, orderId) {
    assertActiveCustomer();
    const safeOrder = safeId(orderId, '');
    if (!safeOrder) throw new Error('Invalid order ID.');
    if (!storage) {
      return {
        status: 'storage_pending_setup',
        screenshotUrl: '',
        screenshotPath: '',
        screenshotFileName: str(fileOrBlob?.name || 'receipt', 160),
        message: 'Private cloud storage is not configured. Share your screenshot on Sales WhatsApp 9921949444 quoting your Order ID.',
      };
    }
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) throw new Error(check.error);

    const rand = Math.random().toString(36).slice(2, 10);
    const fileName = `proof-${Date.now().toString(36)}-${rand}.${check.ext}`;
    const objectPath = `paymentProofs/${safeOrder}/${currentUser.uid}/${fileName}`;
    const objectRef = storageRef(storage, objectPath);

    try {
      const snap = await uploadBytes(objectRef, fileOrBlob, {
        contentType: check.mime,
        cacheControl: 'private, max-age=3600',
      });
      const url = await getDownloadURL(snap.ref);
      const urlCheck = validateImageUrl(url, { allowRelative: false });
      if (!urlCheck.ok) throw new Error('Storage returned an unexpected receipt URL.');
      return {
        status: 'uploaded',
        screenshotUrl: urlCheck.url,
        screenshotPath: objectPath,
        screenshotFileName: str(fileOrBlob?.name || fileName, 160),
      };
    } catch (error) {
      const code = String(error?.code || '');
      if (
        code === 'storage/bucket-not-found' ||
        code === 'storage/project-not-found' ||
        code === 'storage/unauthorized' ||
        code === 'storage/unknown'
      ) {
        return {
          status: 'storage_pending_setup',
          screenshotUrl: '',
          screenshotPath: '',
          screenshotFileName: str(fileOrBlob?.name || fileName, 160),
          message: 'Private Storage bucket is pending setup (Firebase Spark). Your UTR has been recorded; please also share the screenshot on Sales WhatsApp 9921949444 if requested.',
        };
      }
      throw new Error(error?.message || 'Could not upload payment screenshot.');
    }
  }

  /* ---------- Atomic Order Creation (Prevents Overselling & Client Price Tampering) ---------- */
  async function placeOrder({
    cartItems,
    deliveryMethod,
    shippingAddress,
    customerName,
    customerPhone,
    utr = '',
    screenshotFile = null,
    screenshotUrl = '',
  }) {
    assertActiveCustomer();
    if (!seeded) {
      throw new Error('Online checkout is not active yet because Firestore catalog initialization is pending. Please contact Sales on 9921949444 or use our WhatsApp Catalog.');
    }

    const mode = deliveryMethod === 'Store pickup' ? 'Store pickup' : 'Home delivery';
    let cleanAddr = null;
    if (mode === 'Home delivery') {
      const addrRes = validateAddress(shippingAddress);
      if (!addrRes.ok) throw new Error(addrRes.error);
      cleanAddr = addrRes.address;
    }

    const phoneRes = validateMobile(customerPhone || cleanAddr?.phone || '');
    if (!phoneRes.ok) throw new Error(phoneRes.error);
    const cleanName = str(customerName || cleanAddr?.fullName || currentUser.displayName || 'Customer', 100) || 'Customer';
    const cleanEmail = str(currentUser.email || 'customer@yidacomputers.local', 200);

    let cleanUtr = '';
    if (String(utr || '').trim()) {
      const utrRes = validateUtr(utr);
      if (!utrRes.ok) throw new Error(utrRes.error);
      cleanUtr = utrRes.utr;
    }

    let cleanExtUrl = '';
    if (String(screenshotUrl || '').trim()) {
      const urlRes = validateImageUrl(String(screenshotUrl).trim(), { allowRelative: false });
      if (!urlRes.ok) throw new Error(`Screenshot URL invalid: ${urlRes.error}`);
      cleanExtUrl = urlRes.url;
    }

    const paymentSettings = await loadPaymentSettings();
    const orderId = generateOrderId('YIDA');

    // Optional private screenshot upload before Firestore transaction
    let screenshotMeta = {
      status: cleanExtUrl ? 'external_url' : 'none',
      screenshotUrl: cleanExtUrl,
      screenshotPath: '',
      screenshotFileName: '',
      message: '',
    };
    if (screenshotFile) {
      screenshotMeta = await uploadPaymentScreenshot(screenshotFile, orderId);
    }

    const initialPaymentStatus = cleanUtr ? 'Submitted' : 'Pending';
    const initialOrderStatus = cleanUtr ? 'Payment Verification' : 'Pending';
    const nowIso = new Date().toISOString();

    let createdOrder;
    try {
      createdOrder = await runTransaction(db, async (tx) => {
        const liveProducts = new Map();
        const rawSnaps = [];
        for (const item of cartItems) {
          const pid = safeId(item?.id, '');
          if (!pid) continue;
          const pRef = doc(db, 'products', pid);
          const pSnap = await tx.get(pRef);
          if (!pSnap.exists()) {
            throw new Error(`A product in your cart (${pid}) is no longer available.`);
          }
          const mapped = mapProductDoc(pSnap);
          liveProducts.set(pid, mapped);
          rawSnaps.push({ ref: pRef, raw: pSnap.data(), prod: mapped });
        }

        const totals = calculateOrderTotals(cartItems, liveProducts, paymentSettings, mode);
        if (!totals.ok) throw new Error(totals.error);

        // Atomically reserve/decrement stock for each ordered line
        for (const line of totals.items) {
          const entry = rawSnaps.find((x) => x.prod.id === line.id);
          const liveStock = Math.max(0, Math.floor(Number(entry.raw.stock) || 0));
          const liveRev = Number.isInteger(entry.raw.rev) ? entry.raw.rev : 0;
          const nextStock = liveStock - line.qty;
          if (nextStock < 0) {
            throw new Error(`Only ${liveStock} unit(s) left for "${line.name}".`);
          }
          tx.update(entry.ref, {
            stock: nextStock,
            rev: liveRev + 1,
            updatedAt: serverTimestamp(),
          });
        }

        const orderDoc = {
          orderId,
          customerId: currentUser.uid,
          customerName: cleanName,
          customerEmail: cleanEmail,
          customerPhone: phoneRes.phone,
          deliveryMethod: mode,
          shippingAddress: cleanAddr,
          items: totals.items,
          mrpTotal: totals.mrpTotal,
          subtotal: totals.subtotal,
          discount: totals.discount,
          deliveryCharge: totals.deliveryCharge,
          total: totals.total,
          status: initialOrderStatus,
          paymentStatus: initialPaymentStatus,
          cancelReason: '',
          returnReason: '',
          adminNote: '',
          courierName: '',
          trackingNumber: '',
          trackingUrl: '',
          estimatedDelivery: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        const paymentDoc = {
          orderId,
          customerId: currentUser.uid,
          method: 'UPI QR',
          amount: totals.total,
          upiId: paymentSettings.upiId || '',
          utr: cleanUtr,
          screenshotUrl: screenshotMeta.screenshotUrl || '',
          screenshotPath: screenshotMeta.screenshotPath || '',
          screenshotFileName: screenshotMeta.screenshotFileName || '',
          screenshotStatus: screenshotMeta.status || 'none',
          status: initialPaymentStatus,
          adminNote: '',
          verifiedBy: '',
          verifiedAt: null,
          submittedAt: cleanUtr ? serverTimestamp() : null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        const trackingDoc = {
          orderId,
          customerId: currentUser.uid,
          deliveryMethod: mode,
          currentStatus: initialOrderStatus,
          paymentStatus: initialPaymentStatus,
          courierName: '',
          trackingNumber: '',
          trackingUrl: '',
          estimatedDelivery: '',
          events: [
            {
              status: initialOrderStatus,
              note: cleanUtr
                ? `Order placed. Payment proof submitted (UTR: ${cleanUtr}) — pending manual verification.`
                : 'Order placed. Awaiting UPI payment & UTR submission.',
              by: 'Customer',
              at: nowIso,
            },
          ],
          updatedAt: serverTimestamp(),
        };

        tx.set(doc(db, 'orders', orderId), orderDoc);
        tx.set(doc(db, 'payments', orderId), paymentDoc);
        tx.set(doc(db, 'order_tracking', orderId), trackingDoc);

        return {
          ...orderDoc,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          screenshotMessage: screenshotMeta.message || '',
        };
      });
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) {
        throw error;
      }
      handleFirestoreError(error, OperationType.WRITE, `orders/${orderId}`);
    }

    await saveCustomerCart([]);
    await bumpCatalogVersion().catch(() => {});
    return createdOrder;
  }

  async function loadCustomerOrders() {
    assertActiveCustomer();
    try {
      const snap = await getDocs(
        query(collection(db, 'orders'), where('customerId', '==', currentUser.uid), limit(100)),
      );
      return snap.docs.map(mapOrderDoc).sort((a, b) => b.createdAt - a.createdAt);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'orders');
    }
  }

  async function loadOrderBundle(orderId) {
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    if (!oid) throw new Error('Enter a valid Order ID.');
    try {
      const [oSnap, pSnap, tSnap] = await Promise.all([
        getDoc(doc(db, 'orders', oid)),
        getDoc(doc(db, 'payments', oid)),
        getDoc(doc(db, 'order_tracking', oid)),
      ]);
      if (!oSnap.exists()) throw new Error(`Order "${oid}" was not found or belongs to another account.`);
      return {
        order: mapOrderDoc(oSnap),
        payment: pSnap.exists() ? mapPaymentDoc(pSnap) : null,
        tracking: tSnap.exists() ? mapTrackingDoc(tSnap) : null,
      };
    } catch (error) {
      if (error && error.message && /not found/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.GET, `orders/${oid}`);
    }
  }

  async function resubmitPaymentProof(orderId, { utr, screenshotFile = null, screenshotUrl = '' }) {
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    const utrRes = validateUtr(utr);
    if (!utrRes.ok) throw new Error(utrRes.error);

    let extUrl = '';
    if (String(screenshotUrl || '').trim()) {
      const uRes = validateImageUrl(String(screenshotUrl).trim(), { allowRelative: false });
      if (!uRes.ok) throw new Error(uRes.error);
      extUrl = uRes.url;
    }

    let sMeta = {
      status: extUrl ? 'external_url' : 'none',
      screenshotUrl: extUrl,
      screenshotPath: '',
      screenshotFileName: '',
      message: '',
    };
    if (screenshotFile) {
      sMeta = await uploadPaymentScreenshot(screenshotFile, oid);
    }

    const nowIso = new Date().toISOString();
    try {
      await runTransaction(db, async (tx) => {
        const oRef = doc(db, 'orders', oid);
        const pRef = doc(db, 'payments', oid);
        const tRef = doc(db, 'order_tracking', oid);
        const [oSnap, pSnap, tSnap] = await Promise.all([tx.get(oRef), tx.get(pRef), tx.get(tRef)]);
        if (!oSnap.exists() || !pSnap.exists()) throw new Error('Order not found.');
        const pData = pSnap.data();
        if (!['Pending', 'Rejected'].includes(pData.status)) {
          throw new Error('Payment proof can only be submitted when status is Pending or Rejected.');
        }

        tx.update(pRef, {
          status: 'Submitted',
          utr: utrRes.utr,
          screenshotUrl: sMeta.screenshotUrl || '',
          screenshotPath: sMeta.screenshotPath || '',
          screenshotFileName: sMeta.screenshotFileName || '',
          screenshotStatus: sMeta.status,
          submittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(oRef, {
          status: 'Payment Verification',
          paymentStatus: 'Submitted',
          updatedAt: serverTimestamp(),
        });
        if (tSnap.exists()) {
          const evs = Array.isArray(tSnap.data().events) ? tSnap.data().events.slice(-39) : [];
          evs.push({
            status: 'Payment Verification',
            note: `Payment proof submitted (UTR: ${utrRes.utr}) — pending manual verification.`,
            by: 'Customer',
            at: nowIso,
          });
          tx.update(tRef, {
            currentStatus: 'Payment Verification',
            paymentStatus: 'Submitted',
            events: evs,
            updatedAt: serverTimestamp(),
          });
        }
      });
      return { ok: true, utr: utrRes.utr, screenshotMessage: sMeta.message || '' };
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.UPDATE, `payments/${oid}`);
    }
  }

  async function requestOrderCancel(orderId, reason) {
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    const cleanReason = str(reason || 'Cancelled by customer', 400) || 'Cancelled by customer';
    const nowIso = new Date().toISOString();
    try {
      await runTransaction(db, async (tx) => {
        const oRef = doc(db, 'orders', oid);
        const tRef = doc(db, 'order_tracking', oid);
        const [oSnap, tSnap] = await Promise.all([tx.get(oRef), tx.get(tRef)]);
        if (!oSnap.exists()) throw new Error('Order not found.');
        const cur = oSnap.data().status;
        if (!['Pending', 'Payment Verification'].includes(cur)) {
          throw new Error('This order can no longer be cancelled online. Please contact Sales on 9921949444.');
        }
        tx.update(oRef, { status: 'Cancelled', cancelReason: cleanReason, updatedAt: serverTimestamp() });
        if (tSnap.exists()) {
          const evs = Array.isArray(tSnap.data().events) ? tSnap.data().events.slice(-39) : [];
          evs.push({ status: 'Cancelled', note: `Cancellation requested: ${cleanReason}`, by: 'Customer', at: nowIso });
          tx.update(tRef, { currentStatus: 'Cancelled', events: evs, updatedAt: serverTimestamp() });
        }
      });
      return true;
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.UPDATE, `orders/${oid}`);
    }
  }

  async function requestOrderReturn(orderId, reason) {
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    const cleanReason = str(reason || 'Return requested by customer', 400) || 'Return requested by customer';
    const nowIso = new Date().toISOString();
    try {
      await runTransaction(db, async (tx) => {
        const oRef = doc(db, 'orders', oid);
        const tRef = doc(db, 'order_tracking', oid);
        const [oSnap, tSnap] = await Promise.all([tx.get(oRef), tx.get(tRef)]);
        if (!oSnap.exists()) throw new Error('Order not found.');
        if (oSnap.data().status !== 'Delivered') {
          throw new Error('Returns can only be requested for Delivered orders.');
        }
        tx.update(oRef, { status: 'Return Requested', returnReason: cleanReason, updatedAt: serverTimestamp() });
        if (tSnap.exists()) {
          const evs = Array.isArray(tSnap.data().events) ? tSnap.data().events.slice(-39) : [];
          evs.push({ status: 'Return Requested', note: `Return requested: ${cleanReason}`, by: 'Customer', at: nowIso });
          tx.update(tRef, { currentStatus: 'Return Requested', events: evs, updatedAt: serverTimestamp() });
        }
      });
      return true;
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.UPDATE, `orders/${oid}`);
    }
  }

  /* ---------- Admin Orders Management & Manual Payment Verification ---------- */
  async function loadAllOrders() {
    assertActiveAdmin();
    try {
      const snap = await getDocs(query(collection(db, 'orders'), limit(200)));
      return snap.docs.map(mapOrderDoc).sort((a, b) => b.createdAt - a.createdAt);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'orders');
    }
  }

  async function adminUpdateOrder({
    orderId,
    status,
    cancelReason,
    adminNote,
    courierName,
    trackingNumber,
    trackingUrl,
    estimatedDelivery,
    restoreStock = false,
  }) {
    assertActiveAdmin();
    const oid = safeId(orderId, '');
    let cleanTrackUrl = String(trackingUrl || '').trim();
    if (cleanTrackUrl) {
      const uRes = safeUrl(cleanTrackUrl, { allowedProtocols: ['https:'], allowRelative: false, fallback: '' });
      if (!uRes) throw new Error('Tracking URL must be a valid https:// link.');
      cleanTrackUrl = uRes.slice(0, 500);
    }
    const nowIso = new Date().toISOString();

    try {
      const result = await runTransaction(db, async (tx) => executeAdminOrderUpdateTx({
        tx,
        orderRef: doc(db, 'orders', oid),
        trackingRef: doc(db, 'order_tracking', oid),
        getProductRef: (pid) => doc(db, 'products', pid),
        status,
        cancelReason,
        adminNote,
        courierName,
        trackingNumber,
        trackingUrl: cleanTrackUrl,
        estimatedDelivery,
        restoreStock,
        adminEmail: currentUser.email || 'Admin',
        nowIso,
        serverTimestamp,
      }));
      await bumpCatalogVersion().catch(() => {});
      return result;
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.UPDATE, `orders/${oid}`);
    }
  }

  async function adminVerifyPayment({ orderId, decision, adminNote = '' }) {
    assertActiveAdmin();
    const oid = safeId(orderId, '');
    if (!['Verified', 'Rejected', 'Refunded'].includes(decision)) {
      throw new Error('Invalid payment verification decision.');
    }
    const cleanNote = str(adminNote, 500);
    const nowIso = new Date().toISOString();

    try {
      await runTransaction(db, async (tx) => {
        const oRef = doc(db, 'orders', oid);
        const pRef = doc(db, 'payments', oid);
        const tRef = doc(db, 'order_tracking', oid);
        const [oSnap, pSnap, tSnap] = await Promise.all([tx.get(oRef), tx.get(pRef), tx.get(tRef)]);
        if (!oSnap.exists() || !pSnap.exists()) throw new Error('Order or payment record not found.');
        const oData = oSnap.data();
        const pData = pSnap.data();

        if (!canTransitionPaymentStatus(pData.status, decision)) {
          throw new Error(`Cannot change payment status from "${pData.status}" to "${decision}".`);
        }

        let nextOrderStatus = oData.status;
        if (decision === 'Verified' && ['Pending', 'Payment Verification'].includes(oData.status)) {
          nextOrderStatus = 'Confirmed';
        } else if (decision === 'Refunded') {
          nextOrderStatus = 'Refunded';
        }

        tx.update(pRef, {
          status: decision,
          verifiedBy: str(currentUser.email || 'admin', 200),
          verifiedAt: serverTimestamp(),
          adminNote: cleanNote,
          updatedAt: serverTimestamp(),
        });

        tx.update(oRef, {
          paymentStatus: decision,
          status: nextOrderStatus,
          adminNote: cleanNote || oData.adminNote || '',
          updatedAt: serverTimestamp(),
        });

        if (tSnap.exists()) {
          const evs = Array.isArray(tSnap.data().events) ? tSnap.data().events.slice(-39) : [];
          evs.push({
            status: nextOrderStatus,
            note: `Payment ${decision}${cleanNote ? ` — ${cleanNote}` : ''}`,
            by: currentUser.email || 'Admin',
            at: nowIso,
          });
          tx.update(tRef, {
            currentStatus: nextOrderStatus,
            paymentStatus: decision,
            events: evs,
            updatedAt: serverTimestamp(),
          });
        }
      });
      return true;
    } catch (error) {
      if (error && error.message && !/permission|insufficient/i.test(error.message)) throw error;
      handleFirestoreError(error, OperationType.UPDATE, `payments/${oid}`);
    }
  }

  /* ---------- Reviews, Banners, Offers CRUD (Admin) ---------- */
  async function saveReview(rev, isNew = false) {
    assertActiveAdmin();
    const id = safeId(rev?.id, 'r' + Date.now().toString(36));
    const name = str(rev?.name || 'Customer', 80) || 'Customer';
    const text = str(rev?.text || '', 600);
    const stars = Math.min(5, Math.max(1, Math.round(Number(rev?.stars) || 5)));
    if (!text) throw new Error('Review text is required.');
    const ref = doc(db, 'reviews', id);
    try {
      if (isNew) {
        await setDoc(ref, { id, name, text, stars, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      } else {
        await updateDoc(ref, { name, text, stars, updatedAt: serverTimestamp() });
      }
      const version = await bumpCatalogVersion();
      return { review: { id, name, text, stars }, version };
    } catch (error) {
      handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, `reviews/${id}`);
    }
  }

  async function deleteReview(id) {
    assertActiveAdmin();
    const rid = safeId(id, '');
    if (!rid) throw new Error('Invalid review ID.');
    try {
      await deleteDoc(doc(db, 'reviews', rid));
      const version = await bumpCatalogVersion();
      return { deletedId: rid, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `reviews/${rid}`);
    }
  }

  async function saveBanner(bn, isNew = false) {
    assertActiveAdmin();
    const id = safeId(bn?.id, 'bn' + Date.now().toString(36));
    const title = str(bn?.title || '', 140);
    if (!title) throw new Error('Banner title is required.');
    let ctaHref = str(bn?.ctaHref || '#shop', 240);
    if (ctaHref && !/^(#[a-zA-Z0-9_\-/?=&]*|\/[a-zA-Z0-9._\-/?=&]*|https:\/\/[^\s<>"'`]+)$/.test(ctaHref)) {
      throw new Error('Banner link must start with #, /, or https://');
    }
    let imageUrl = str(bn?.imageUrl || '', 500);
    if (imageUrl) {
      const iv = validateImageUrl(imageUrl, { allowRelative: true });
      if (!iv.ok) throw new Error(iv.error || 'Invalid banner image URL.');
      imageUrl = iv.url;
    }
    const rawBg = str(bn?.bgColor || '#0f4cc4', 20);
    const bgColor = /^#[0-9a-fA-F]{3,8}$/.test(rawBg) ? rawBg : '#0f4cc4';
    const payload = {
      id,
      kicker: str(bn?.kicker || '', 80),
      title,
      subtitle: str(bn?.subtitle || '', 300),
      ctaLabel: str(bn?.ctaLabel || 'Shop now', 50),
      ctaHref,
      imageUrl,
      bgColor,
      active: bn?.active !== false,
      sortOrder: Math.max(0, Math.min(1000, Math.floor(Number(bn?.sortOrder) || 0))),
      updatedAt: serverTimestamp(),
    };
    const ref = doc(db, 'banners', id);
    try {
      if (isNew) await setDoc(ref, payload);
      else {
        const { id: _i, ...updatable } = payload;
        await updateDoc(ref, updatable);
      }
      const version = await bumpCatalogVersion();
      const { updatedAt: _u, ...clean } = payload;
      return { banner: clean, version };
    } catch (error) {
      handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, `banners/${id}`);
    }
  }

  async function deleteBanner(id) {
    assertActiveAdmin();
    const bid = safeId(id, '');
    if (!bid) throw new Error('Invalid banner ID.');
    try {
      await deleteDoc(doc(db, 'banners', bid));
      const version = await bumpCatalogVersion();
      return { deletedId: bid, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `banners/${bid}`);
    }
  }

  async function saveOffer(of, isNew = false) {
    assertActiveAdmin();
    const id = safeId(of?.id, 'of' + Date.now().toString(36));
    const title = str(of?.title || '', 120);
    if (!title) throw new Error('Offer title is required.');
    const code = str(String(of?.code || '').toUpperCase().replace(/[^A-Za-z0-9_-]/g, ''), 32);
    const payload = {
      id,
      title,
      code,
      badge: str(of?.badge || '', 40),
      desc: str(of?.desc || '', 300),
      discountPercent: Math.max(0, Math.min(95, Number(of?.discountPercent) || 0)),
      minOrder: Math.max(0, Math.min(10000000, Math.round(Number(of?.minOrder) || 0))),
      validUntil: str(of?.validUntil || '', 40),
      active: of?.active !== false,
      sortOrder: Math.max(0, Math.min(1000, Math.floor(Number(of?.sortOrder) || 0))),
      updatedAt: serverTimestamp(),
    };
    const ref = doc(db, 'offers', id);
    try {
      if (isNew) await setDoc(ref, payload);
      else {
        const { id: _i, ...updatable } = payload;
        await updateDoc(ref, updatable);
      }
      const version = await bumpCatalogVersion();
      const { updatedAt: _u, ...clean } = payload;
      return { offer: clean, version };
    } catch (error) {
      handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, `offers/${id}`);
    }
  }

  async function deleteOffer(id) {
    assertActiveAdmin();
    const oid = safeId(id, '');
    if (!oid) throw new Error('Invalid offer ID.');
    try {
      await deleteDoc(doc(db, 'offers', oid));
      const version = await bumpCatalogVersion();
      return { deletedId: oid, version };
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `offers/${oid}`);
    }
  }

  /* ---------- Customer Support Requests & Admin Customer Directory ---------- */
  async function createSupportRequest({ name, email, phone = '', orderId = '', subject, message }) {
    const u = auth.currentUser || currentUser;
    if (!u) throw new Error('Please sign in to submit a support request.');
    const id = 'sr' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const cleanSubject = str(subject || '', 140);
    const cleanMessage = str(message || '', 1200);
    if (cleanSubject.length < 2) throw new Error('Please enter a short subject.');
    if (cleanMessage.length < 5) throw new Error('Please describe your request (at least 5 characters).');
    const cleanOrderId = str(String(orderId || '').replace(/[^a-zA-Z0-9_-]/g, ''), 40);
    const payload = {
      id,
      customerId: u.uid,
      name: str(name || u.displayName || 'Customer', 100) || 'Customer',
      email: str(email || u.email || '', 200),
      phone: str(phone || '', 20),
      orderId: cleanOrderId,
      subject: cleanSubject,
      message: cleanMessage,
      status: 'Open',
      adminReply: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'support_requests', id), payload);
      return { ...payload, createdAt: Date.now(), updatedAt: Date.now() };
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `support_requests/${id}`);
    }
  }

  async function loadCustomerSupportRequests() {
    const u = auth.currentUser || currentUser;
    if (!u) return [];
    try {
      const snap = await getDocs(query(collection(db, 'support_requests'), where('customerId', '==', u.uid), limit(100)));
      return snap.docs.map((d) => {
        const raw = d.data();
        return { ...raw, id: d.id, createdAt: toMillis(raw.createdAt), updatedAt: toMillis(raw.updatedAt) };
      }).sort((a, b) => b.createdAt - a.createdAt);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'support_requests');
    }
  }

  async function loadAllSupportRequests() {
    assertActiveAdmin();
    try {
      const snap = await getDocs(query(collection(db, 'support_requests'), limit(200)));
      return snap.docs.map((d) => {
        const raw = d.data();
        return { ...raw, id: d.id, createdAt: toMillis(raw.createdAt), updatedAt: toMillis(raw.updatedAt) };
      }).sort((a, b) => b.createdAt - a.createdAt);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'support_requests');
    }
  }

  async function adminUpdateSupportRequest({ id, status, adminReply = '' }) {
    assertActiveAdmin();
    const sid = safeId(id, '');
    if (!sid) throw new Error('Invalid support request ID.');
    if (!['Open', 'In Progress', 'Resolved', 'Closed'].includes(status)) {
      throw new Error('Invalid ticket status.');
    }
    try {
      await updateDoc(doc(db, 'support_requests', sid), {
        status,
        adminReply: str(adminReply || '', 1200),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `support_requests/${sid}`);
    }
  }

  async function loadAllCustomers() {
    assertActiveAdmin();
    try {
      const snap = await getDocs(query(collection(db, 'customers'), limit(200)));
      return snap.docs.map((d) => {
        const raw = d.data();
        return { ...raw, uid: d.id, createdAt: toMillis(raw.createdAt), updatedAt: toMillis(raw.updatedAt) };
      }).sort((a, b) => b.updatedAt - a.updatedAt);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'customers');
    }
  }

  async function loadAdminSettings() {
    assertActiveAdmin();
    try {
      const snap = await getDoc(doc(db, 'admin_settings', 'default'));
      if (!snap.exists()) {
        return { lowStockDefault: 3, orderPrefix: 'YIDA', storageProviderNote: '' };
      }
      const { updatedAt: _u, ...rest } = snap.data();
      return rest;
    } catch {
      return { lowStockDefault: 3, orderPrefix: 'YIDA', storageProviderNote: '' };
    }
  }

  async function saveAdminSettings(settings) {
    assertActiveAdmin();
    const payload = {
      lowStockDefault: Math.max(0, Math.min(1000, Math.floor(Number(settings?.lowStockDefault) || 3))),
      orderPrefix: str(String(settings?.orderPrefix || 'YIDA').toUpperCase().replace(/[^A-Z0-9]/g, ''), 8) || 'YIDA',
      storageProviderNote: str(settings?.storageProviderNote || '', 400),
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'admin_settings', 'default'), payload);
    return payload;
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
    cachedCustomerProfile = null;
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
    loadPaymentSettings,
    savePaymentSettings,
    upload,
    uploadPaymentScreenshot,
    bulkImportProducts,
    loadImportLogs,
    registerCustomer,
    loginCustomerEmail,
    loginCustomerGoogle,
    resetCustomerPassword,
    loadCustomerProfile,
    saveCustomerProfile,
    loadCustomerCart,
    saveCustomerCart,
    placeOrder,
    loadCustomerOrders,
    loadOrderBundle,
    resubmitPaymentProof,
    requestOrderCancel,
    requestOrderReturn,
    loadAllOrders,
    adminUpdateOrder,
    adminVerifyPayment,
    loadAdminSettings,
    saveAdminSettings,
    saveReview,
    deleteReview,
    saveBanner,
    deleteBanner,
    saveOffer,
    deleteOffer,
    createSupportRequest,
    loadCustomerSupportRequests,
    loadAllSupportRequests,
    adminUpdateSupportRequest,
    loadAllCustomers,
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
