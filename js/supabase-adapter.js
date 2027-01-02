// Supabase Web Client Adapter for Yida Computers (By Intus Infotech).
// Connects storefront & Admin Panel directly to Supabase Postgres (RLS), Supabase Auth,
// Supabase Storage (public product-images & store-assets + PRIVATE payment-proofs),
// Supabase Realtime, atomic server-side RPCs, and the ai-advisor Edge Function.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm';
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
  validateUtr,
  validateMobile,
  validateAddress,
  validateUpiId,
} from './ecommerce-engine.js';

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
  '__proto__', 'constructor', 'prototype', 'tostring', 'valueof',
  'hasownproperty', '__definegetter__', '__definesetter__',
  '__lookupgetter__', '__lookupsetter__',
]);
const cleanSpecs = (obj) => {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  Object.keys(obj).slice(0, 40).forEach((k) => {
    const ck = str(k, 80);
    if (!ck || UNSAFE_SPEC_KEYS.has(ck) || UNSAFE_SPEC_KEYS.has(ck.toLowerCase())) return;
    const cv = str(obj[k], 300);
    if (cv) out[ck] = cv;
  });
  return out;
};

function toMs(val, fallback = 0) {
  if (!val) return fallback;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const parsed = Date.parse(String(val));
  return Number.isNaN(parsed) ? fallback : parsed;
}

function defaultPaymentSettings() {
  return {
    enabled: true,
    upiId: '',
    payeeName: 'Yida Computers',
    qrImageUrl: '',
    qrImagePath: '',
    instructions: 'Scan the UPI QR code above, pay the exact order total, then enter your UTR / Transaction ID and upload your payment screenshot for manual verification.',
    deliveryCharge: 0,
    freeDeliveryAbove: 0,
    pickupInstructions: 'Pick up at Yida Computers store during working hours. Carry your Order ID and valid ID proof.',
    version: 0,
  };
}

function mapSettingsRow(r = {}) {
  return {
    shopName: r.shop_name || 'Yida Computers',
    shortName: r.short_name || 'Yida Computers',
    brandSubtitle: r.brand_subtitle ?? 'Yida · By Intus Infotech',
    firmName: r.firm_name ?? 'Intus Infotech',
    gstin: r.gstin ?? '27ADEPW8378E1ZY',
    tagline: r.tagline || '',
    phone: r.phone ?? '9921949444',
    servicePhone: r.service_phone ?? '9607949444',
    whatsapp: r.whatsapp || '919921949444',
    whatsappCatalog: r.whatsapp_catalog || 'https://wa.me/c/919921949444',
    address: r.address || '',
    mapQuery: r.map_query || '',
    timing: r.timing || '',
    instagram: r.instagram || '',
    logoUrl: r.logo_url || '',
    heroKicker: r.hero_kicker || 'Yida · By Intus Infotech',
    heroTitle: r.hero_title || 'Power up with the right machine.',
    heroSub: r.hero_sub || '',
    offerText: r.offer_text || '',
    offerActive: Boolean(r.offer_active),
    showOutOfStock: r.show_out_of_stock !== false,
    lowStockAt: Number(r.low_stock_at ?? 3),
  };
}

function mapPaymentSettingsRow(r) {
  if (!r) return defaultPaymentSettings();
  return {
    enabled: r.enabled !== false,
    upiId: r.upi_id || '',
    payeeName: r.payee_name || 'Yida Computers',
    qrImageUrl: r.qr_image_url || '',
    qrImagePath: r.qr_image_path || '',
    instructions: r.instructions || defaultPaymentSettings().instructions,
    deliveryCharge: Number(r.delivery_charge) || 0,
    freeDeliveryAbove: Number(r.free_delivery_above) || 0,
    pickupInstructions: r.pickup_instructions || defaultPaymentSettings().pickupInstructions,
    unpaidOrderTimeoutMinutes: Math.max(15, Math.min(10080, Number(r.unpaid_order_timeout_minutes) || 60)),
    version: Number(r.version) || 0,
  };
}

function mapProductRow(r) {
  return {
    id: r.id,
    sku: r.sku || '',
    name: r.name || '',
    brand: r.brand || '',
    category: r.category || '',
    mrp: Number(r.mrp) || 0,
    price: Number(r.price) || 0,
    stock: Number(r.stock) || 0,
    lowStockAt: r.low_stock_at == null ? null : Number(r.low_stock_at),
    active: r.active !== false,
    tags: Array.isArray(r.tags) ? r.tags : [],
    highlights: Array.isArray(r.highlights) ? r.highlights : [],
    specs: r.specs && typeof r.specs === 'object' ? r.specs : {},
    desc: r.description || '',
    ram: r.ram == null ? null : Number(r.ram),
    ssd: r.ssd == null ? null : Number(r.ssd),
    images: Array.isArray(r.images) ? r.images : [],
    rev: Number.isInteger(r.rev) ? r.rev : 1,
    importBatchId: r.import_batch_id || '',
    createdAt: toMs(r.created_at, Date.now()),
    updatedAt: toMs(r.updated_at, Date.now()),
  };
}

function mapBannerRow(r) {
  return {
    id: r.id,
    kicker: r.kicker || '',
    title: r.title || '',
    subtitle: r.subtitle || '',
    ctaLabel: r.cta_label || 'Shop now',
    ctaHref: r.cta_href || '#shop',
    imageUrl: r.image_url || '',
    imagePath: r.image_path || '',
    bgColor: r.bg_color || '#0f4cc4',
    active: r.active !== false,
    sortOrder: Number(r.sort_order) || 0,
  };
}

function mapOfferRow(r) {
  return {
    id: r.id,
    title: r.title || '',
    code: r.code || '',
    badge: r.badge || '',
    desc: r.description || '',
    discountPercent: Number(r.discount_percent) || 0,
    minOrder: Number(r.min_order) || 0,
    validFrom: r.valid_from || '',
    validUntil: r.valid_until || '',
    active: r.active !== false,
    sortOrder: Number(r.sort_order) || 0,
  };
}

function mapCustomerRow(r) {
  return {
    uid: r.id,
    name: r.name || 'Customer',
    email: r.email || '',
    phone: r.phone || '',
    provider: r.provider || '',
    addresses: Array.isArray(r.addresses) ? r.addresses : [],
    wishlist: Array.isArray(r.wishlist) ? r.wishlist : [],
    loginCount: Number(r.login_count) || 1,
    lastLoginAt: toMs(r.last_login_at, 0),
    createdAt: toMs(r.created_at, 0),
    updatedAt: toMs(r.updated_at, 0),
  };
}

function mapOrderRow(r) {
  return {
    id: r.order_id,
    orderId: r.order_id,
    customerId: r.customer_id,
    customerName: r.customer_name || '',
    customerEmail: r.customer_email || '',
    customerPhone: r.customer_phone || '',
    deliveryMethod: r.delivery_method || 'Home delivery',
    shippingAddress: r.shipping_address || null,
    items: Array.isArray(r.items) ? r.items : [],
    mrpTotal: Number(r.mrp_total) || 0,
    subtotal: Number(r.subtotal) || 0,
    discount: Number(r.discount) || 0,
    couponCode: r.coupon_code || '',
    couponDiscount: Number(r.coupon_discount) || 0,
    deliveryCharge: Number(r.delivery_charge) || 0,
    total: Number(r.total) || 0,
    status: r.status || 'Pending',
    paymentStatus: r.payment_status || 'Pending',
    cancelReason: r.cancel_reason || '',
    returnReason: r.return_reason || '',
    adminNote: r.admin_note || '',
    courierName: r.courier_name || '',
    trackingNumber: r.tracking_number || '',
    trackingUrl: r.tracking_url || '',
    estimatedDelivery: r.estimated_delivery || '',
    stockRestored: Boolean(r.stock_restored),
    createdAt: toMs(r.created_at, 0),
    updatedAt: toMs(r.updated_at, 0),
  };
}

function mapPaymentRow(r) {
  return {
    orderId: r.order_id,
    customerId: r.customer_id,
    method: r.method || 'UPI QR',
    amount: Number(r.amount) || 0,
    upiId: r.upi_id || '',
    utr: r.utr || '',
    screenshotUrl: r.screenshot_url || '',
    screenshotPath: r.screenshot_path || '',
    screenshotFileName: r.screenshot_file_name || '',
    screenshotStatus: r.screenshot_status || 'none',
    status: r.status || 'Pending',
    adminNote: r.admin_note || '',
    verifiedBy: r.verified_by || '',
    verifiedAt: r.verified_at ? toMs(r.verified_at, 0) : null,
    submittedAt: r.submitted_at ? toMs(r.submitted_at, 0) : null,
    createdAt: toMs(r.created_at, 0),
    updatedAt: toMs(r.updated_at, 0),
  };
}

function mapTrackingRow(r) {
  return {
    orderId: r.order_id,
    customerId: r.customer_id,
    deliveryMethod: r.delivery_method || 'Home delivery',
    currentStatus: r.current_status || 'Pending',
    paymentStatus: r.payment_status || 'Pending',
    courierName: r.courier_name || '',
    trackingNumber: r.tracking_number || '',
    trackingUrl: r.tracking_url || '',
    estimatedDelivery: r.estimated_delivery || '',
    events: Array.isArray(r.events) ? r.events : [],
    updatedAt: toMs(r.updated_at, 0),
  };
}

function mapSupportRow(r) {
  return {
    id: r.id,
    customerId: r.customer_id,
    name: r.name || '',
    email: r.email || '',
    phone: r.phone || '',
    orderId: r.order_id || '',
    subject: r.subject || '',
    message: r.message || '',
    status: r.status || 'Open',
    adminReply: r.admin_reply || '',
    createdAt: toMs(r.created_at, 0),
    updatedAt: toMs(r.updated_at, 0),
  };
}

function normalizeUserObj(sbUser) {
  if (!sbUser) return null;
  const meta = sbUser.user_metadata || {};
  return {
    uid: sbUser.id,
    id: sbUser.id,
    email: sbUser.email || '',
    displayName: meta.full_name || meta.name || (sbUser.email ? sbUser.email.split('@')[0] : 'Customer'),
    emailVerified: Boolean(sbUser.email_confirmed_at),
    provider: sbUser.app_metadata?.provider || 'email',
    raw: sbUser,
  };
}

function sanitizeProductRow(p, { fallbackCategory = 'laptops', rev = 1, importBatchId = null } = {}) {
  const ramVal = p?.ram === null || p?.ram === '' || p?.ram === undefined ? null : Math.floor(clampNum(p.ram, 0, 4096, 0));
  const ssdVal = p?.ssd === null || p?.ssd === '' || p?.ssd === undefined ? null : Math.floor(clampNum(p.ssd, 0, 65536, 0));
  const lowVal = p?.lowStockAt === null || p?.lowStockAt === '' || p?.lowStockAt === undefined
    ? null
    : Math.floor(clampNum(p.lowStockAt, 0, 1000, 3));
  const row = {
    sku: normalizeSku(p?.sku || ''),
    name: str(p?.name || 'Product', 160) || 'Product',
    brand: str(p?.brand || '', 80),
    category: safeId(p?.category, fallbackCategory),
    mrp: Math.round(clampNum(p?.mrp, 0, 10000000, 0)),
    price: Math.round(clampNum(p?.price, 0, 10000000, 0)),
    stock: Math.floor(clampNum(p?.stock, 0, 100000, 0)),
    low_stock_at: lowVal,
    active: p?.active !== false,
    tags: cleanList(p?.tags, 10, 32),
    highlights: cleanList(p?.highlights, 15, 120),
    specs: cleanSpecs(p?.specs),
    description: str(p?.desc ?? p?.description ?? '', 2000),
    ram: ramVal,
    ssd: ssdVal,
    images: sanitizeImageList(p?.images, { allowRelative: true }),
    rev: Math.floor(clampNum(rev, 0, 1000000000, 1)),
    updated_at: new Date().toISOString(),
  };
  if (importBatchId) row.import_batch_id = safeId(importBatchId, '').slice(0, 64);
  return row;
}

function makeRand(len = 10) {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    return [...buf].map((b) => (b % 36).toString(36)).join('');
  }
  return Math.random().toString(36).slice(2, 2 + len);
}

function mapAuthError(err) {
  const msg = String(err?.message || '');
  if (/already registered|already exists/i.test(msg)) return new Error('An account with this email already exists. Try signing in instead.');
  if (/invalid login credentials/i.test(msg)) return new Error('Incorrect email or password. Please check and try again.');
  if (/email not confirmed/i.test(msg)) return new Error('Please confirm your email address from the inbox link before signing in.');
  if (/password.*6/i.test(msg)) return new Error('Password must be at least 6 characters long.');
  if (/provider is not enabled/i.test(msg)) return new Error('Google Sign-In is not enabled yet in Supabase Dashboard → Authentication → Providers. Use Email/Password or enable Google OAuth.');
  return new Error(msg || 'Authentication failed. Please try again.');
}

async function loadPublicConfig() {
  try {
    const res = await fetch('/js/supabase-config.json', { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      if (json && json.url && json.publishableKey) return json;
    }
  } catch {}
  const envCfg = globalThis.__YIDA_SUPABASE_CONFIG__;
  if (envCfg && envCfg.url && envCfg.publishableKey) {
    return {
      url: envCfg.url,
      publishableKey: envCfg.publishableKey,
      aiAdvisorUrl: `${String(envCfg.url).replace(/\/$/, '')}/functions/v1/ai-advisor`,
    };
  }
  throw new Error('Missing Supabase configuration (/js/supabase-config.json).');
}

async function createSupabaseAdapter() {
  const cfg = await loadPublicConfig();
  const supabase = createClient(cfg.url, cfg.publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  const aiAdvisorUrl = cfg.aiAdvisorUrl || `${String(cfg.url).replace(/\/$/, '')}/functions/v1/ai-advisor`;
  let currentUser = null;
  let isVerifiedAdmin = false;
  let authReady = false;
  let cachedCustomerProfile = null;
  const authListeners = [];
  let catalogChannel = null;
  let adminChannel = null;

  function notifyAuthListeners(reason = 'auth') {
    const snap = { authReady, user: currentUser, isAdmin: isVerifiedAdmin, reason };
    authListeners.forEach((fn) => { try { fn(snap); } catch (e) { console.error(e); } });
  }

  async function refreshAdminFlag() {
    if (!currentUser) { isVerifiedAdmin = false; return false; }
    try {
      const { data, error } = await supabase.rpc('is_me_admin');
      if (error) { isVerifiedAdmin = false; return false; }
      isVerifiedAdmin = Boolean(data);
      return isVerifiedAdmin;
    } catch {
      isVerifiedAdmin = false;
      return false;
    }
  }

  function assertActiveAdmin() {
    if (!currentUser || !isVerifiedAdmin) {
      const err = new Error('Admin sign-in required. Sign in with an authorized Yida Computers admin account.');
      err.status = 403;
      throw err;
    }
  }

  function assertActiveCustomer() {
    if (!currentUser || !currentUser.uid) {
      const err = new Error('Please sign in to your customer account to continue.');
      err.status = 401;
      throw err;
    }
    return currentUser;
  }

  let resolveInitialAuth;
  const initialAuthPromise = new Promise((r) => { resolveInitialAuth = r; });

  async function applySession(session, reason = 'state') {
    const prevUid = currentUser?.uid || null;
    currentUser = normalizeUserObj(session?.user || null);
    if (!currentUser || currentUser.uid !== prevUid) cachedCustomerProfile = null;
    await refreshAdminFlag();
    authReady = true;
    if (resolveInitialAuth) { resolveInitialAuth(); resolveInitialAuth = null; }
    if (currentUser && reason === 'SIGNED_IN' && !window.location.pathname.endsWith('/admin.html')) {
      syncLoginRecord().catch(() => {});
    }
    notifyAuthListeners(reason);
  }

  supabase.auth.getSession()
    .then(({ data }) => applySession(data?.session || null, 'init'))
    .catch(() => applySession(null, 'init'));

  supabase.auth.onAuthStateChange((event, session) => {
    setTimeout(() => { applySession(session || null, event); }, 0);
  });

  function seedFallback() {
    const base = JSON.parse(JSON.stringify(window.YIDA_SEED || { settings: {}, categories: [], products: [], services: [], reviews: [] }));
    base.banners = base.banners || [];
    base.offers = base.offers || [];
    base.version = base.version || 1;
    return base;
  }

  async function bumpVersion() {
    const v = Date.now();
    await supabase.from('store_config').update({ version: v, updated_at: new Date().toISOString() }).eq('id', 'public');
    return v;
  }

  /* ---------- Public Catalog Load ---------- */
  async function load() {
    try {
      const [cfgRes, catRes, prodRes, svcRes, revRes, bnRes, ofRes] = await Promise.all([
        supabase.from('store_config').select('*').eq('id', 'public').maybeSingle(),
        supabase.from('categories').select('*').order('sort_order', { ascending: true }),
        supabase.from('products').select('*').order('created_at', { ascending: false }).limit(1000),
        supabase.from('services').select('*').order('sort_order', { ascending: true }),
        supabase.from('reviews').select('*').order('created_at', { ascending: false }).limit(200),
        supabase.from('banners').select('*').order('sort_order', { ascending: true }),
        supabase.from('offers').select('*').order('sort_order', { ascending: true }),
      ]);
      if (cfgRes.error) throw cfgRes.error;
      if (!cfgRes.data) return seedFallback();
      return {
        version: Number(cfgRes.data.version) || Date.now(),
        settings: mapSettingsRow(cfgRes.data),
        categories: (catRes.data || []).map((c) => ({ id: c.id, name: c.name, icon: c.icon, sortOrder: Number(c.sort_order) || 0 })),
        products: (prodRes.data || []).map(mapProductRow),
        services: (svcRes.data || []).map((s) => ({ id: s.id, name: s.name, desc: s.description || '', price: s.price || '', icon: s.icon || 'wrench', sortOrder: Number(s.sort_order) || 0 })),
        reviews: (revRes.data || []).map((r) => ({ id: r.id, name: r.name, text: r.text, stars: Number(r.stars) || 5 })),
        banners: (bnRes.data || []).map(mapBannerRow),
        offers: (ofRes.data || []).map(mapOfferRow),
      };
    } catch (err) {
      console.warn('Supabase load error, falling back to local seed:', err?.message || err);
      return seedFallback();
    }
  }

  function subscribe(onRemoteVersion) {
    if (catalogChannel) { supabase.removeChannel(catalogChannel); catalogChannel = null; }
    catalogChannel = supabase
      .channel('yida-catalog-live')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'store_config', filter: 'id=eq.public' }, (payload) => {
        const v = Number(payload?.new?.version) || Date.now();
        onRemoteVersion(v);
      })
      .subscribe();
    return () => {
      if (catalogChannel) { supabase.removeChannel(catalogChannel); catalogChannel = null; }
    };
  }

  function subscribeAdminAlerts(onEvent) {
    if (adminChannel) { supabase.removeChannel(adminChannel); adminChannel = null; }
    if (!isVerifiedAdmin) return () => {};
    adminChannel = supabase
      .channel('yida-admin-alerts')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, (p) => onEvent({ type: 'new_order', row: p.new }))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'payments' }, (p) => {
        if (p.new?.status === 'Submitted') onEvent({ type: 'payment_submitted', row: p.new });
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'support_requests' }, (p) => onEvent({ type: 'new_ticket', row: p.new }))
      .subscribe();
    return () => {
      if (adminChannel) { supabase.removeChannel(adminChannel); adminChannel = null; }
    };
  }

  /* ---------- Storage Direct Uploads ---------- */
  async function uploadToBucket(bucket, path, fileOrBlob, { cacheControl = '31536000' } = {}) {
    if (typeof fileOrBlob === 'string') throw new Error('Select a valid JPEG, PNG, or WebP image file.');
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) throw new Error(check.error);
    const { data, error } = await supabase.storage.from(bucket).upload(path, fileOrBlob, {
      contentType: check.mime,
      cacheControl,
      upsert: false,
    });
    if (error) throw new Error(error.message || 'Image upload failed.');
    return { path: data.path, ext: check.ext, mime: check.mime };
  }

  async function upload(fileOrBlob, productId = 'general') {
    assertActiveAdmin();
    const safeProd = safeId(productId, 'general');
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) throw new Error(check.error);
    const filePath = `${safeProd}/${Date.now().toString(36)}-${makeRand(10)}.${check.ext}`;
    await uploadToBucket('product-images', filePath, fileOrBlob);
    const { data } = supabase.storage.from('product-images').getPublicUrl(filePath);
    if (!data?.publicUrl) throw new Error('Could not get public image URL.');
    return data.publicUrl;
  }

  async function uploadStoreAsset(fileOrBlob, folder = 'general') {
    assertActiveAdmin();
    const safeFolder = safeId(folder, 'general');
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) throw new Error(check.error);
    const filePath = `${safeFolder}/${Date.now().toString(36)}-${makeRand(10)}.${check.ext}`;
    await uploadToBucket('store-assets', filePath, fileOrBlob, { cacheControl: '86400' });
    const { data } = supabase.storage.from('store-assets').getPublicUrl(filePath);
    if (!data?.publicUrl) throw new Error('Could not get asset URL.');
    return { url: data.publicUrl, path: filePath };
  }

  async function uploadPaymentScreenshot(fileOrBlob, orderRef = 'checkout') {
    const user = assertActiveCustomer();
    const safeOrder = safeId(orderRef, 'checkout');
    const check = await validateImageFile(fileOrBlob);
    if (!check.ok) throw new Error(check.error);
    const filePath = `${user.uid}/${safeOrder}/proof-${Date.now().toString(36)}-${makeRand(8)}.${check.ext}`;
    await uploadToBucket('payment-proofs', filePath, fileOrBlob, { cacheControl: '3600' });
    return {
      status: 'uploaded',
      screenshotUrl: '',
      screenshotPath: filePath,
      screenshotFileName: str(fileOrBlob?.name || `proof.${check.ext}`, 160),
    };
  }

  async function getPaymentProofSignedUrl(screenshotPath, expiresSec = 600) {
    if (!screenshotPath) return '';
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(screenshotPath, expiresSec);
    if (error || !data?.signedUrl) return '';
    return data.signedUrl;
  }

  /* ---------- Products CRUD ---------- */
  async function createProduct(prod) {
    assertActiveAdmin();
    const id = safeId(prod?.id, 'p_' + Date.now().toString(36) + '_' + makeRand(4));
    const row = { id, ...sanitizeProductRow(prod, { rev: 1 }) };
    const { data, error } = await supabase.from('products').insert(row).select('*').single();
    if (error) throw new Error(error.message || 'Could not create product.');
    const version = await bumpVersion();
    return { product: mapProductRow(data), version };
  }

  async function updateProduct(id, patch, { expectedRev = null } = {}) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    if (!prodId) throw new Error('Invalid product ID.');
    const { data: live, error: readErr } = await supabase.from('products').select('*').eq('id', prodId).maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!live) throw new Error('This product no longer exists. Reload the catalog.');
    const liveRev = Number.isInteger(live.rev) ? live.rev : 1;
    if (expectedRev !== null && expectedRev !== undefined && liveRev !== Number(expectedRev)) {
      const cErr = new Error('This product was modified in another session. Reload to view the latest changes.');
      cErr.code = 'CONFLICT';
      cErr.liveProduct = mapProductRow(live);
      throw cErr;
    }
    const row = sanitizeProductRow(patch, { fallbackCategory: live.category || 'laptops', rev: liveRev + 1 });
    const { data, error } = await supabase.from('products').update(row).eq('id', prodId).select('*').single();
    if (error) throw new Error(error.message || 'Could not update product.');
    const version = await bumpVersion();
    return { product: mapProductRow(data), version };
  }

  async function deleteProduct(id) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    const { error } = await supabase.from('products').delete().eq('id', prodId);
    if (error) throw new Error(error.message || 'Could not delete product.');
    const version = await bumpVersion();
    return { deletedId: prodId, version };
  }

  async function updateStock(id, payload = {}) {
    assertActiveAdmin();
    const prodId = safeId(id, '');
    const { data, error } = await supabase.rpc('admin_adjust_stock', {
      p_product_id: prodId,
      p_delta: payload.delta !== undefined ? Math.floor(Number(payload.delta) || 0) : null,
      p_set: payload.set !== undefined ? Math.floor(Number(payload.set) || 0) : null,
    });
    if (error) throw new Error(error.message || 'Could not update stock.');
    return { stock: Number(data.stock) || 0, rev: Number(data.rev) || 1, version: Number(data.version) || Date.now() };
  }

  /* ---------- Categories, Services, Reviews, Banners, Offers, Settings ---------- */
  async function saveCategory(cat, isNew = false) {
    assertActiveAdmin();
    const id = safeId(cat?.id, 'c_' + Date.now().toString(36));
    const row = {
      id,
      name: str(cat?.name || id, 80) || id,
      icon: safeId(cat?.icon || 'tag', 'tag').slice(0, 40),
      sort_order: Math.floor(clampNum(cat?.sortOrder ?? 0, 0, 1000, 0)),
      updated_at: new Date().toISOString(),
    };
    const { error } = isNew
      ? await supabase.from('categories').insert(row)
      : await supabase.from('categories').upsert(row);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { category: { id: row.id, name: row.name, icon: row.icon, sortOrder: row.sort_order }, version };
  }

  async function saveCategoriesBatch(categories) {
    assertActiveAdmin();
    const rows = (categories || []).map((c, i) => ({
      id: safeId(c?.id, 'c_' + i),
      name: str(c?.name || c?.id || 'Category', 80),
      icon: safeId(c?.icon || 'tag', 'tag').slice(0, 40),
      sort_order: i,
      updated_at: new Date().toISOString(),
    }));
    const { error } = await supabase.from('categories').upsert(rows);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { categories: rows.map((r) => ({ id: r.id, name: r.name, icon: r.icon, sortOrder: r.sort_order })), version };
  }

  async function deleteCategory(id) {
    assertActiveAdmin();
    const catId = safeId(id, '');
    const { data: inUse } = await supabase.from('products').select('id').eq('category', catId).limit(1);
    if (inUse && inUse.length > 0) {
      const err = new Error(`Cannot delete category "${catId}" because existing product(s) still reference it.`);
      err.code = 'CATEGORY_IN_USE';
      throw err;
    }
    const { error } = await supabase.from('categories').delete().eq('id', catId);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { deletedId: catId, version };
  }

  async function saveService(svc, isNew = false) {
    assertActiveAdmin();
    const id = safeId(svc?.id, 's_' + Date.now().toString(36));
    const row = {
      id,
      name: str(svc?.name || 'Service', 120) || 'Service',
      description: str(svc?.desc ?? svc?.description ?? '', 600),
      price: str(svc?.price || '', 80),
      icon: safeId(svc?.icon || 'wrench', 'wrench').slice(0, 40),
      sort_order: Math.floor(clampNum(svc?.sortOrder ?? 0, 0, 1000, 0)),
      updated_at: new Date().toISOString(),
    };
    const { error } = isNew
      ? await supabase.from('services').insert(row)
      : await supabase.from('services').upsert(row);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { service: { id: row.id, name: row.name, desc: row.description, price: row.price, icon: row.icon, sortOrder: row.sort_order }, version };
  }

  async function deleteService(id) {
    assertActiveAdmin();
    const { error } = await supabase.from('services').delete().eq('id', safeId(id, ''));
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { deletedId: id, version };
  }

  async function saveReview(rev, isNew = false) {
    assertActiveAdmin();
    const id = safeId(rev?.id, 'r' + Date.now().toString(36));
    const row = {
      id,
      name: str(rev?.name || 'Customer', 80) || 'Customer',
      text: str(rev?.text || '', 600),
      stars: Math.min(5, Math.max(1, Math.round(Number(rev?.stars) || 5))),
      updated_at: new Date().toISOString(),
    };
    if (!row.text) throw new Error('Review text is required.');
    const { error } = isNew
      ? await supabase.from('reviews').insert(row)
      : await supabase.from('reviews').upsert(row);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { review: { id: row.id, name: row.name, text: row.text, stars: row.stars }, version };
  }

  async function deleteReview(id) {
    assertActiveAdmin();
    const { error } = await supabase.from('reviews').delete().eq('id', safeId(id, ''));
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { deletedId: id, version };
  }

  async function saveBanner(bn, isNew = false) {
    assertActiveAdmin();
    const id = safeId(bn?.id, 'bn' + Date.now().toString(36));
    const title = str(bn?.title || '', 140);
    if (!title) throw new Error('Banner title is required.');
    const ctaHref = str(bn?.ctaHref || bn?.href || '#shop', 240);
    if (ctaHref && !/^(#[a-zA-Z0-9_\-/?=&]*|\/[a-zA-Z0-9._\-/?=&]*|https:\/\/[^\s<>"'`]+)$/.test(ctaHref)) {
      throw new Error('Banner link must start with #, /, or https://');
    }
    let imageUrl = str(bn?.imageUrl ?? bn?.image ?? '', 500);
    if (imageUrl) {
      const iv = validateImageUrl(imageUrl, { allowRelative: true });
      if (!iv.ok) throw new Error(iv.error || 'Invalid banner image URL.');
      imageUrl = iv.url;
    }
    const rawBg = str(bn?.bgColor || '#0f4cc4', 20);
    const row = {
      id,
      kicker: str(bn?.kicker || '', 80),
      title,
      subtitle: str(bn?.subtitle || '', 300),
      cta_label: str(bn?.ctaLabel ?? bn?.cta ?? 'Shop now', 50),
      cta_href: ctaHref || '#shop',
      image_url: imageUrl,
      image_path: str(bn?.imagePath || '', 240),
      bg_color: /^#[0-9a-fA-F]{3,8}$/.test(rawBg) ? rawBg : '#0f4cc4',
      active: bn?.active !== false,
      sort_order: Math.floor(clampNum(bn?.sortOrder ?? 0, 0, 1000, 0)),
      updated_at: new Date().toISOString(),
    };
    const { error } = isNew
      ? await supabase.from('banners').insert(row)
      : await supabase.from('banners').upsert(row);
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { banner: mapBannerRow(row), version };
  }

  async function deleteBanner(id) {
    assertActiveAdmin();
    const { error } = await supabase.from('banners').delete().eq('id', safeId(id, ''));
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { deletedId: id, version };
  }

  async function saveOffer(of, isNew = false) {
    assertActiveAdmin();
    const id = safeId(of?.id, 'of' + Date.now().toString(36));
    const title = str(of?.title || '', 120);
    if (!title) throw new Error('Offer title is required.');
    const row = {
      id,
      title,
      code: str(String(of?.code || '').toUpperCase().replace(/[^A-Za-z0-9_-]/g, ''), 32),
      badge: str(of?.badge || '', 40),
      description: str(of?.desc ?? of?.description ?? '', 300),
      discount_percent: clampNum(of?.discountPercent, 0, 95, 0),
      min_order: Math.round(clampNum(of?.minOrder, 0, 10000000, 0)),
      valid_until: str(of?.validUntil || '', 40),
      active: of?.active !== false,
      sort_order: Math.floor(clampNum(of?.sortOrder ?? 0, 0, 1000, 0)),
      updated_at: new Date().toISOString(),
    };
    const validFrom = str(of?.validFrom || '', 40);
    const rowWithFrom = validFrom ? { ...row, valid_from: validFrom } : row;
    let { error } = isNew
      ? await supabase.from('offers').insert(rowWithFrom)
      : await supabase.from('offers').upsert(rowWithFrom);
    if (error && validFrom && /valid_from/i.test(error.message)) {
      ({ error } = isNew
        ? await supabase.from('offers').insert(row)
        : await supabase.from('offers').upsert(row));
    }
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { offer: mapOfferRow({ ...row, valid_from: validFrom }), version };
  }

  async function deleteOffer(id) {
    assertActiveAdmin();
    const { error } = await supabase.from('offers').delete().eq('id', safeId(id, ''));
    if (error) throw new Error(error.message);
    const version = await bumpVersion();
    return { deletedId: id, version };
  }

  async function saveSettings(s) {
    assertActiveAdmin();
    const version = Date.now();
    const ig = s?.instagram ? safeUrl(String(s.instagram), { allowedProtocols: ['https:'], allowRelative: false, fallback: '' }) : '';
    const rawWaCat = String(s?.whatsappCatalog || 'https://wa.me/c/919921949444').trim();
    const waCat = /^https:\/\/wa\.me\/[^\s<>"'`]+$/.test(rawWaCat) ? rawWaCat.slice(0, 240) : 'https://wa.me/c/919921949444';
    const row = {
      id: 'public',
      shop_name: str(s?.shopName || 'Yida Computers', 120) || 'Yida Computers',
      short_name: str(s?.shortName || 'Yida Computers', 80) || 'Yida Computers',
      brand_subtitle: str(s?.brandSubtitle ?? 'Yida · By Intus Infotech', 120),
      firm_name: str(s?.firmName ?? 'Intus Infotech', 120),
      gstin: String(s?.gstin ?? '27ADEPW8378E1ZY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24),
      tagline: str(s?.tagline || '', 200),
      phone: str(s?.phone ?? '9921949444', 32),
      service_phone: str(s?.servicePhone ?? '9607949444', 32),
      whatsapp: String(s?.whatsapp || '919921949444').replace(/\D/g, '').slice(0, 24),
      whatsapp_catalog: waCat,
      address: str(s?.address || '', 200),
      map_query: str(s?.mapQuery || '', 200),
      timing: str(s?.timing || '', 160),
      instagram: str(ig, 240),
      logo_url: str(s?.logoUrl || '', 500),
      hero_kicker: str(s?.heroKicker || '', 120),
      hero_title: str(s?.heroTitle || '', 160),
      hero_sub: str(s?.heroSub || '', 400),
      offer_text: str(s?.offerText || '', 300),
      offer_active: Boolean(s?.offerActive),
      show_out_of_stock: s?.showOutOfStock !== false,
      low_stock_at: Math.floor(clampNum(s?.lowStockAt, 0, 1000, 3)),
      version,
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('store_config').upsert(row);
    if (error) throw new Error(error.message);
    return { settings: mapSettingsRow(row), version };
  }

  async function loadPaymentSettings() {
    const { data } = await supabase.from('payment_settings').select('*').eq('id', 'public').maybeSingle();
    return mapPaymentSettingsRow(data);
  }

  async function savePaymentSettings(s) {
    assertActiveAdmin();
    const upiRes = validateUpiId(s?.upiId || '');
    if (!upiRes.ok) throw new Error(upiRes.error);
    let qrUrl = String(s?.qrImageUrl || '').trim();
    if (qrUrl) {
      const chk = validateImageUrl(qrUrl, { allowRelative: false });
      if (!chk.ok) throw new Error(`QR image URL invalid: ${chk.error}`);
      qrUrl = chk.url;
    }
    const row = {
      id: 'public',
      enabled: Boolean(s?.enabled),
      upi_id: upiRes.upiId,
      payee_name: str(s?.payeeName || 'Yida Computers', 100) || 'Yida Computers',
      qr_image_url: qrUrl,
      qr_image_path: str(s?.qrImagePath || '', 240),
      instructions: str(s?.instructions || '', 600),
      delivery_charge: Math.round(clampNum(s?.deliveryCharge, 0, 50000, 0)),
      free_delivery_above: Math.round(clampNum(s?.freeDeliveryAbove, 0, 10000000, 0)),
      pickup_instructions: str(s?.pickupInstructions || '', 600),
      unpaid_order_timeout_minutes: Math.round(clampNum(s?.unpaidOrderTimeoutMinutes ?? 60, 15, 10080, 60)),
      version: Date.now(),
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('payment_settings').upsert(row);
    if (error) throw new Error(error.message);
    return mapPaymentSettingsRow(row);
  }

  async function loadAdminSettings() {
    assertActiveAdmin();
    const { data } = await supabase.from('admin_settings').select('*').eq('id', 'default').maybeSingle();
    if (!data) return { lowStockDefault: 3, orderPrefix: 'YIDA', storageProviderNote: '' };
    return {
      lowStockDefault: Number(data.low_stock_default) || 3,
      orderPrefix: data.order_prefix || 'YIDA',
      storageProviderNote: data.storage_provider_note || '',
    };
  }

  async function saveAdminSettings(s) {
    assertActiveAdmin();
    const row = {
      id: 'default',
      low_stock_default: Math.floor(clampNum(s?.lowStockDefault, 0, 1000, 3)),
      order_prefix: str(String(s?.orderPrefix || 'YIDA').toUpperCase().replace(/[^A-Z0-9]/g, ''), 8) || 'YIDA',
      storage_provider_note: str(s?.storageProviderNote || '', 400),
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase.from('admin_settings').upsert(row);
    if (error) throw new Error(error.message);
    return { lowStockDefault: row.low_stock_default, orderPrefix: row.order_prefix, storageProviderNote: row.storage_provider_note };
  }

  /* ---------- Bulk Catalog Import ---------- */
  async function bulkImportProducts({ rows = [], fileName = 'import.csv', format = 'csv', onProgress = null } = {}) {
    assertActiveAdmin();
    const batchId = 'imp_' + Date.now().toString(36) + '_' + makeRand(4);
    const report = (phase, done, total, detail = '') => {
      if (typeof onProgress === 'function') { try { onProgress({ phase, done, total, detail }); } catch {} }
    };
    const selectedRows = rows.filter((r) => r.selected && (r.status === 'new' || r.status === 'update'));
    const skippedCount = rows.length - selectedRows.length;
    const errors = [];
    let imagesUploaded = 0;
    const ops = [];

    for (let i = 0; i < selectedRows.length; i++) {
      const row = selectedRows[i];
      report('images', i + 1, selectedRows.length, row.previewProduct?.name || `Row ${row.rowNumber}`);
      const uploadedUrls = [];
      if (Array.isArray(row.matchedZipImages) && row.matchedZipImages.length) {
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
      if (row.status === 'update' && row.matchedProduct) {
        const merged = mergeProductNonDestructive(row.matchedProduct, {
          ...row.incoming,
          images: [...uploadedUrls, ...(row.incoming.images || [])],
        });
        ops.push({
          type: 'update',
          id: row.matchedProduct.id,
          rowNumber: row.rowNumber,
          data: sanitizeProductRow(merged, { fallbackCategory: row.matchedProduct.category || 'laptops', rev: (Number(row.matchedProduct.rev) || 1) + 1, importBatchId: batchId }),
        });
      } else {
        const id = safeId(row.previewProduct?.id, 'p_' + Date.now().toString(36) + '_' + i);
        ops.push({
          type: 'create',
          id,
          rowNumber: row.rowNumber,
          data: {
            id,
            ...sanitizeProductRow({
              ...row.previewProduct,
              images: sanitizeImageList([...uploadedUrls, ...(row.previewProduct.images || [])], { allowRelative: true }),
            }, { rev: 1, importBatchId: batchId }),
          },
        });
      }
    }

    let createdCount = 0;
    let updatedCount = 0;
    let failedCount = 0;
    const failedRowSet = new Set();
    const succeededRowNumbers = [];
    const chunks = chunkOperations(ops, BULK_CHUNK_SIZE);

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      report('database', cIdx + 1, chunks.length, `Saving batch ${cIdx + 1} of ${chunks.length}`);
      for (const op of chunk) {
        const res = op.type === 'update'
          ? await supabase.from('products').update(op.data).eq('id', op.id)
          : await supabase.from('products').insert(op.data);
        if (res.error) {
          failedCount++;
          failedRowSet.add(op.rowNumber);
          errors.push(`Row ${op.rowNumber} (${op.id}): ${res.error.message}`);
        } else {
          if (op.type === 'update') updatedCount++; else createdCount++;
          succeededRowNumbers.push(op.rowNumber);
        }
      }
    }

    await supabase.from('import_logs').insert({
      id: batchId,
      file_name: str(fileName || 'import', 160),
      format: ['csv', 'xlsx', 'xls', 'zip', 'json'].includes(format) ? format : 'csv',
      total_rows: rows.length,
      created_count: createdCount,
      updated_count: updatedCount,
      skipped_count: skippedCount,
      failed_count: failedCount,
      images_uploaded: imagesUploaded,
      errors_sample: errors.slice(0, 20).map((e) => str(e, 240)),
      admin_email: str(currentUser?.email || 'admin', 200),
    });

    const version = (createdCount > 0 || updatedCount > 0) ? await bumpVersion() : Date.now();
    report('done', 1, 1, 'Import complete');
    return {
      batchId, version, totalRows: rows.length, createdCount, updatedCount,
      skippedCount, failedCount, failedRowNumbers: [...failedRowSet],
      succeededRowNumbers, imagesUploaded, errors,
    };
  }

  async function loadImportLogs(maxItems = 25) {
    assertActiveAdmin();
    const { data } = await supabase.from('import_logs').select('*').order('created_at', { ascending: false }).limit(Math.min(100, maxItems));
    return (data || []).map((l) => ({
      id: l.id,
      fileName: l.file_name,
      format: l.format,
      totalRows: Number(l.total_rows) || 0,
      createdCount: Number(l.created_count) || 0,
      updatedCount: Number(l.updated_count) || 0,
      skippedCount: Number(l.skipped_count) || 0,
      failedCount: Number(l.failed_count) || 0,
      imagesUploaded: Number(l.images_uploaded) || 0,
      errorsSample: Array.isArray(l.errors_sample) ? l.errors_sample : [],
      adminEmail: l.admin_email || '',
      createdAt: toMs(l.created_at, Date.now()),
    }));
  }

  /* ---------- Customer Auth & Profile (Login Tracking Included!) ---------- */
  async function syncLoginRecord(name = null, phone = null) {
    if (!currentUser) return null;
    try {
      const { data } = await supabase.rpc('record_customer_login', {
        p_name: name || currentUser.displayName || null,
        p_phone: phone || null,
        p_provider: currentUser.provider || 'email',
      });
      if (data) {
        cachedCustomerProfile = mapCustomerRow(data);
        return cachedCustomerProfile;
      }
    } catch (e) {
      console.warn('Could not record login:', e?.message || e);
    }
    return null;
  }

  async function registerCustomer({ name, email, password, phone }) {
    const cleanName = str(name, 100);
    const cleanEmail = str(email, 200);
    if (cleanName.length < 2) throw new Error('Enter your full name.');
    if (!cleanEmail.includes('@')) throw new Error('Enter a valid email address.');
    if (String(password || '').length < 6) throw new Error('Password must be at least 6 characters.');
    const phoneRes = validateMobile(phone || '');
    if (!phoneRes.ok) throw new Error(phoneRes.error);

    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password: String(password),
      options: { data: { full_name: cleanName, phone: phoneRes.phone } },
    });
    if (error) throw mapAuthError(error);
    if (!data?.session) {
      return {
        user: null,
        profile: null,
        needsEmailConfirm: true,
        message: 'Account created! Please check your email inbox and click the confirmation link to sign in.',
      };
    }
    await applySession(data.session, 'customer_register');
    const profile = await syncLoginRecord(cleanName, phoneRes.phone);
    return { user: currentUser, profile };
  }

  async function loginCustomerEmail({ email, password }) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: str(email, 200),
      password: String(password || ''),
    });
    if (error) throw mapAuthError(error);
    await applySession(data.session, 'customer_login');
    const profile = await syncLoginRecord();
    return { user: currentUser, profile };
  }

  async function loginCustomerGoogle() {
    try { sessionStorage.setItem('yida_post_oauth_tab', 'account/profile'); } catch {}
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) throw mapAuthError(error);
    return { redirecting: true };
  }

  async function resetCustomerPassword(email) {
    const cleanEmail = str(email, 200);
    if (!cleanEmail.includes('@')) throw new Error('Enter your account email address first.');
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: window.location.origin + window.location.pathname + '#account/profile',
    });
    if (error) throw mapAuthError(error);
    return true;
  }

  async function loadCustomerProfile({ forceRefresh = false } = {}) {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    if (!forceRefresh && cachedCustomerProfile && cachedCustomerProfile.uid === user.uid) {
      return cachedCustomerProfile;
    }
    const { data, error } = await supabase.from('customers').select('*').eq('id', user.uid).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      const created = await syncLoginRecord();
      if (created) return created;
    }
    cachedCustomerProfile = data ? mapCustomerRow(data) : {
      uid: user.uid, name: user.displayName, email: user.email, phone: '', addresses: [], wishlist: [], loginCount: 1,
    };
    return cachedCustomerProfile;
  }

  async function saveCustomerProfile({ name, phone, addresses, wishlist }) {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    const existing = await loadCustomerProfile();
    const nextName = str(name ?? existing.name, 100) || existing.name || 'Customer';
    let nextPhone = existing.phone || '';
    if (phone !== undefined && String(phone).trim() !== '') {
      const ph = validateMobile(phone);
      if (!ph.ok) throw new Error(ph.error);
      nextPhone = ph.phone;
    } else if (phone === '') {
      nextPhone = '';
    }
    const rawAddrs = Array.isArray(addresses) ? addresses : existing.addresses;
    const cleanAddrs = rawAddrs.slice(0, 5).map((a) => {
      const res = validateAddress(a);
      if (!res.ok) throw new Error(res.error);
      return { id: safeId(a.id, 'addr_' + makeRand(6)), label: str(a.label || 'Home', 32) || 'Home', ...res.address };
    });
    const rawWish = Array.isArray(wishlist) ? wishlist : existing.wishlist;
    const cleanWish = [...new Set(rawWish.map((x) => safeId(x, '')).filter(Boolean))].slice(0, 100);

    const rpcRes = await supabase.rpc('update_customer_profile', {
      p_name: nextName,
      p_phone: nextPhone,
      p_addresses: cleanAddrs,
      p_wishlist: cleanWish,
    });
    if (!rpcRes.error && rpcRes.data) {
      cachedCustomerProfile = mapCustomerRow(Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data);
      return cachedCustomerProfile;
    }
    const rpcMissing = rpcRes.error && /update_customer_profile|could not find the function|PGRST202/i.test(rpcRes.error.message || '');
    if (!rpcMissing && rpcRes.error) {
      throw new Error(rpcRes.error.message);
    }

    const { data, error } = await supabase.from('customers').update({
      name: nextName,
      phone: nextPhone,
      addresses: cleanAddrs,
      wishlist: cleanWish,
      updated_at: new Date().toISOString(),
    }).eq('id', user.uid).select('*').single();
    if (error) throw new Error(error.message);
    cachedCustomerProfile = mapCustomerRow(data);
    return cachedCustomerProfile;
  }

  async function loadCustomerCart() {
    if (!currentUser) return null;
    const { data } = await supabase.from('carts').select('items').eq('user_id', currentUser.uid).maybeSingle();
    return Array.isArray(data?.items) ? data.items.filter((it) => it && typeof it.id === 'string' && Number(it.qty) >= 1) : [];
  }

  async function saveCustomerCart(items) {
    if (!currentUser) return false;
    const clean = (Array.isArray(items) ? items : [])
      .filter((it) => it && typeof it.id === 'string' && Number(it.qty) >= 1)
      .slice(0, 50)
      .map((it) => ({ id: safeId(it.id, ''), qty: Math.max(1, Math.min(100, Math.floor(Number(it.qty) || 1))) }))
      .filter((it) => Boolean(it.id));
    const { error } = await supabase.from('carts').upsert({ user_id: currentUser.uid, items: clean, updated_at: new Date().toISOString() });
    return !error;
  }

  /* ---------- Coupon Preview, Orders, Private Payment Proof & Tracking ---------- */
  async function previewCoupon(code, subtotal) {
    const { data, error } = await supabase.rpc('preview_coupon', {
      p_code: str(code, 32),
      p_subtotal: Math.max(0, Math.round(Number(subtotal) || 0)),
    });
    if (error) return { ok: false, error: error.message };
    return data;
  }

  async function placeOrder({
    cartItems, deliveryMethod, shippingAddress, customerName, customerPhone,
    utr = '', screenshotFile = null, screenshotUrl = '', couponCode = '',
  }) {
    assertActiveCustomer();
    const mode = deliveryMethod === 'Store pickup' ? 'Store pickup' : 'Home delivery';
    let cleanAddr = null;
    if (mode === 'Home delivery') {
      const addrRes = validateAddress(shippingAddress);
      if (!addrRes.ok) throw new Error(addrRes.error);
      cleanAddr = addrRes.address;
    }
    const phoneRes = validateMobile(customerPhone || cleanAddr?.phone || '');
    if (!phoneRes.ok) throw new Error(phoneRes.error);
    let cleanUtr = '';
    if (String(utr || '').trim()) {
      const utrRes = validateUtr(utr);
      if (!utrRes.ok) throw new Error(utrRes.error);
      cleanUtr = utrRes.utr;
    }
    let sMeta = { status: 'none', screenshotUrl: '', screenshotPath: '', screenshotFileName: '' };
    if (screenshotUrl && String(screenshotUrl).trim()) {
      const ur = validateImageUrl(String(screenshotUrl).trim(), { allowRelative: false });
      if (!ur.ok) throw new Error(ur.error);
      sMeta = { status: 'external_url', screenshotUrl: ur.url, screenshotPath: '', screenshotFileName: '' };
    }
    if (screenshotFile) {
      sMeta = await uploadPaymentScreenshot(screenshotFile, 'ord-' + Date.now().toString(36));
    }
    const { data, error } = await supabase.rpc('place_order', {
      p_cart_items: cartItems.map((x) => ({ id: safeId(x.id, ''), qty: Math.floor(Number(x.qty) || 0) })),
      p_delivery_method: mode,
      p_shipping_address: cleanAddr,
      p_customer_name: str(customerName || cleanAddr?.fullName || currentUser.displayName || 'Customer', 100),
      p_customer_phone: phoneRes.phone,
      p_utr: cleanUtr,
      p_screenshot_url: sMeta.screenshotUrl || '',
      p_screenshot_path: sMeta.screenshotPath || '',
      p_screenshot_file_name: sMeta.screenshotFileName || '',
      p_screenshot_status: sMeta.status || 'none',
      p_coupon_code: str(couponCode || '', 32).toUpperCase(),
    });
    if (error) throw new Error(error.message || 'Could not place order.');
    return data;
  }

  async function loadCustomerOrders() {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    const { data, error } = await supabase.from('orders').select('*').eq('customer_id', user.uid).order('created_at', { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    return (data || []).map(mapOrderRow);
  }

  async function loadOrderBundle(orderId) {
    await initialAuthPromise;
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    if (!oid) throw new Error('Enter a valid Order ID.');
    const [oRes, pRes, tRes] = await Promise.all([
      supabase.from('orders').select('*').eq('order_id', oid).maybeSingle(),
      supabase.from('payments').select('*').eq('order_id', oid).maybeSingle(),
      supabase.from('order_tracking').select('*').eq('order_id', oid).maybeSingle(),
    ]);
    if (oRes.error) throw new Error(oRes.error.message);
    if (!oRes.data) throw new Error(`Order "${oid}" was not found or belongs to another account.`);
    const payment = pRes.data ? mapPaymentRow(pRes.data) : null;
    if (payment && payment.screenshotPath && !payment.screenshotUrl) {
      payment.screenshotUrl = await getPaymentProofSignedUrl(payment.screenshotPath, 900);
    }
    return {
      order: mapOrderRow(oRes.data),
      payment,
      tracking: tRes.data ? mapTrackingRow(tRes.data) : null,
    };
  }

  async function resubmitPaymentProof(orderId, { utr, screenshotFile = null, screenshotUrl = '' }) {
    assertActiveCustomer();
    const oid = safeId(orderId, '');
    const utrRes = validateUtr(utr);
    if (!utrRes.ok) throw new Error(utrRes.error);
    let sMeta = { status: 'none', screenshotUrl: '', screenshotPath: '', screenshotFileName: '' };
    if (screenshotUrl && String(screenshotUrl).trim()) {
      const ur = validateImageUrl(String(screenshotUrl).trim(), { allowRelative: false });
      if (!ur.ok) throw new Error(ur.error);
      sMeta = { status: 'external_url', screenshotUrl: ur.url, screenshotPath: '', screenshotFileName: '' };
    }
    if (screenshotFile) sMeta = await uploadPaymentScreenshot(screenshotFile, oid);
    const { data, error } = await supabase.rpc('resubmit_payment_proof', {
      p_order_id: oid,
      p_utr: utrRes.utr,
      p_screenshot_url: sMeta.screenshotUrl || '',
      p_screenshot_path: sMeta.screenshotPath || '',
      p_screenshot_file_name: sMeta.screenshotFileName || '',
      p_screenshot_status: sMeta.status || 'none',
    });
    if (error) throw new Error(error.message);
    return data;
  }

  async function requestOrderCancel(orderId, reason) {
    assertActiveCustomer();
    const { error } = await supabase.rpc('customer_cancel_order', {
      p_order_id: safeId(orderId, ''),
      p_reason: str(reason || 'Cancelled by customer', 400),
    });
    if (error) throw new Error(error.message);
    return true;
  }

  async function requestOrderReturn(orderId, reason) {
    assertActiveCustomer();
    const { error } = await supabase.rpc('customer_request_return', {
      p_order_id: safeId(orderId, ''),
      p_reason: str(reason || 'Return requested by customer', 400),
    });
    if (error) throw new Error(error.message);
    return true;
  }

  /* ---------- Admin Orders, Metrics, Customers & Support ---------- */
  async function loadAllOrders() {
    assertActiveAdmin();
    const { data, error } = await supabase.from('orders').select('*').order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data || []).map(mapOrderRow);
  }

  async function adminUpdateOrder(payload) {
    assertActiveAdmin();
    const { data, error } = await supabase.rpc('admin_update_order', {
      p_order_id: safeId(payload.orderId, ''),
      p_status: payload.status || null,
      p_cancel_reason: payload.cancelReason ?? null,
      p_admin_note: payload.adminNote ?? null,
      p_courier_name: payload.courierName ?? null,
      p_tracking_number: payload.trackingNumber ?? null,
      p_tracking_url: payload.trackingUrl || '',
      p_estimated_delivery: payload.estimatedDelivery ?? null,
      p_restore_stock: Boolean(payload.restoreStock),
    });
    if (error) throw new Error(error.message);
    return data;
  }

  async function loadPaymentAuditLogs(orderId) {
    assertActiveAdmin();
    const oid = safeId(orderId, '');
    if (!oid) return [];
    const { data, error } = await supabase
      .from('payment_audit_logs')
      .select('id,order_id,previous_payment_status,new_payment_status,previous_order_status,new_order_status,actor_email,actor_role,note,created_at')
      .eq('order_id', oid)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) return [];
    return (data || []).map((r) => ({
      id: r.id,
      orderId: r.order_id,
      prevPay: r.previous_payment_status || '',
      newPay: r.new_payment_status || '',
      prevOrder: r.previous_order_status || '',
      newOrder: r.new_order_status || '',
      actorEmail: r.actor_email || r.actor_role || 'system',
      actorRole: r.actor_role || 'system',
      note: r.note || '',
      at: r.created_at || '',
    }));
  }

  async function adminVerifyPayment({ orderId, decision, adminNote = '' }) {
    assertActiveAdmin();
    const { error } = await supabase.rpc('admin_verify_payment', {
      p_order_id: safeId(orderId, ''),
      p_decision: decision,
      p_admin_note: str(adminNote, 500),
    });
    if (error) throw new Error(error.message);
    return true;
  }

  async function loadDashboardMetrics() {
    assertActiveAdmin();
    const { data, error } = await supabase.rpc('admin_dashboard_metrics');
    if (error) throw new Error(error.message);
    return data;
  }

  async function loadAllCustomers() {
    assertActiveAdmin();
    const { data, error } = await supabase.from('customers').select('*').order('last_login_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data || []).map(mapCustomerRow);
  }

  async function createSupportRequest({ name, email, phone = '', orderId = '', subject, message }) {
    await initialAuthPromise;
    const user = assertActiveCustomer();
    const id = 'sr' + Date.now().toString(36) + makeRand(4);
    const cleanSubject = str(subject, 140);
    const cleanMessage = str(message, 1200);
    if (cleanSubject.length < 2) throw new Error('Please enter a short subject.');
    if (cleanMessage.length < 5) throw new Error('Please describe your request (at least 5 characters).');
    const row = {
      id,
      customer_id: user.uid,
      name: str(name || user.displayName || 'Customer', 100),
      email: str(email || user.email || '', 200),
      phone: str(phone, 20),
      order_id: str(String(orderId || '').replace(/[^a-zA-Z0-9_-]/g, ''), 40),
      subject: cleanSubject,
      message: cleanMessage,
      status: 'Open',
      admin_reply: '',
    };
    const { data, error } = await supabase.from('support_requests').insert(row).select('*').single();
    if (error) throw new Error(error.message);
    return mapSupportRow(data);
  }

  async function loadCustomerSupportRequests() {
    await initialAuthPromise;
    if (!currentUser) return [];
    const { data, error } = await supabase.from('support_requests').select('*').eq('customer_id', currentUser.uid).order('created_at', { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return (data || []).map(mapSupportRow);
  }

  async function loadAllSupportRequests() {
    assertActiveAdmin();
    const { data, error } = await supabase.from('support_requests').select('*').order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data || []).map(mapSupportRow);
  }

  async function adminUpdateSupportRequest({ id, status, adminReply = '' }) {
    assertActiveAdmin();
    const { error } = await supabase.from('support_requests').update({
      status,
      admin_reply: str(adminReply, 1200),
      updated_at: new Date().toISOString(),
    }).eq('id', safeId(id, ''));
    if (error) throw new Error(error.message);
    return true;
  }

  /* ---------- Admin Auth (Email/Password + Google OAuth, verified via public.is_me_admin()) ---------- */
  async function loginAdminEmail({ email, password }) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: str(email, 200),
      password: String(password || ''),
    });
    if (error) throw mapAuthError(error);
    await applySession(data.session, 'admin_login');
    if (!isVerifiedAdmin) {
      await supabase.auth.signOut().catch(() => {});
      currentUser = null;
      isVerifiedAdmin = false;
      notifyAuthListeners('unauthorized');
      const err = new Error(`Account "${email}" is not authorized as a Yida Computers admin.`);
      err.status = 403;
      throw err;
    }
    return { user: currentUser, email: currentUser.email };
  }

  async function loginWithGoogle() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + '/admin.html',
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) throw mapAuthError(error);
    return { redirecting: true };
  }

  async function checkAdminSession() {
    await initialAuthPromise;
    if (!currentUser) return { signedIn: false, authorizedAdmin: false };
    await refreshAdminFlag();
    if (!isVerifiedAdmin) {
      return {
        signedIn: true,
        authorizedAdmin: false,
        error: `Account "${currentUser.email}" is not authorized as a Yida Computers admin. Sign in with an authorized admin email.`,
      };
    }
    return { signedIn: true, authorizedAdmin: true, email: currentUser.email };
  }

  async function logout() {
    await supabase.auth.signOut().catch(() => {});
    currentUser = null;
    isVerifiedAdmin = false;
    cachedCustomerProfile = null;
    if (adminChannel) { supabase.removeChannel(adminChannel); adminChannel = null; }
    notifyAuthListeners('logout');
  }

  return {
    config: { ...cfg, aiAdvisorUrl },
    aiAdvisorUrl,
    supabase,
    waitForAuth: () => initialAuthPromise,
    isAdmin: () => Boolean(currentUser && isVerifiedAdmin),
    currentUser: () => currentUser,
    async getAccessToken() {
      try {
        const { data } = await supabase.auth.getSession();
        return data?.session?.access_token || '';
      } catch {
        return '';
      }
    },
    needsSeed: () => false,
    onAuthChange(fn) {
      authListeners.push(fn);
      if (authReady) fn({ authReady, user: currentUser, isAdmin: isVerifiedAdmin, reason: 'init' });
    },
    load,
    subscribe,
    subscribeAdminAlerts,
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
    loadAdminSettings,
    saveAdminSettings,
    upload,
    uploadStoreAsset,
    uploadPaymentScreenshot,
    getPaymentProofSignedUrl,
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
    previewCoupon,
    placeOrder,
    loadCustomerOrders,
    loadOrderBundle,
    resubmitPaymentProof,
    requestOrderCancel,
    requestOrderReturn,
    loadAllOrders,
    adminUpdateOrder,
    adminVerifyPayment,
    loadPaymentAuditLogs,
    loadDashboardMetrics,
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
    loginAdminEmail,
    loginWithGoogle,
    checkAdminSession,
    logout,
    /* ---------- Live Chat Handover (AI + Human) ---------- */
    async startOrGetChatConversation({ customerName = '', customerPhone = '' } = {}) {
      await initialAuthPromise;
      assertActiveCustomer();
      const { data, error } = await supabase.rpc('start_or_get_chat_conversation', {
        p_customer_name: str(customerName, 100),
        p_customer_phone: str(customerPhone, 20),
      });
      if (error) throw new Error(error.message);
      return data;
    },
    async getCustomerChatMessages(conversationId) {
      await initialAuthPromise;
      assertActiveCustomer();
      const { data, error } = await supabase.rpc('get_customer_chat_messages', {
        p_conversation_id: conversationId,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    async sendCustomerChatMessage({ conversationId, message, clientMsgId = '', customerName = '', customerPhone = '' }) {
      await initialAuthPromise;
      assertActiveCustomer();
      const { data, error } = await supabase.rpc('send_customer_chat_message', {
        p_conversation_id: conversationId,
        p_message: str(message, 2000),
        p_client_msg_id: str(clientMsgId, 80),
        p_customer_name: str(customerName, 100),
        p_customer_phone: str(customerPhone, 20),
      });
      if (error) throw new Error(error.message);
      return data;
    },
    subscribeCustomerChat(conversationId, onUpdate) {
      if (!conversationId || typeof onUpdate !== 'function') return () => {};
      const ch = supabase
        .channel(`cust-chat-${conversationId}-${makeRand(4)}`)
        .on('postgres_changes', {
          event: 'UPDATE',
          schema: 'public',
          table: 'chat_conversations',
          filter: `id=eq.${conversationId}`,
        }, () => onUpdate())
        .subscribe();
      return () => { try { supabase.removeChannel(ch); } catch {} };
    },
    async loadAllChatConversations() {
      assertActiveAdmin();
      const { data, error } = await supabase
        .from('chat_conversations')
        .select('id,customer_id,customer_name,customer_phone,status,chat_mode,mode_version,assigned_admin,unread_for_admin,last_message_preview,last_message_at,created_at,updated_at')
        .order('last_message_at', { ascending: false })
        .limit(200);
      if (error) throw new Error(error.message);
      return (data || []).map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        customerName: r.customer_name || 'Customer',
        customerPhone: r.customer_phone || '',
        status: r.status || 'open',
        chatMode: r.chat_mode || 'AI_ACTIVE',
        modeVersion: Number(r.mode_version) || 1,
        assignedAdmin: r.assigned_admin || null,
        unread: Number(r.unread_for_admin) || 0,
        lastMessagePreview: r.last_message_preview || '',
        lastMessageAt: r.last_message_at || r.updated_at || r.created_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    },
    async loadAdminChatMessages(conversationId) {
      assertActiveAdmin();
      const { data, error } = await supabase
        .from('chat_messages')
        .select('id,conversation_id,sender_type,message,read_status,created_at')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true })
        .limit(250);
      if (error) throw new Error(error.message);
      return (data || []).map((m) => ({
        id: m.id,
        conversationId: m.conversation_id,
        senderType: m.sender_type,
        message: m.message,
        readStatus: Boolean(m.read_status),
        createdAt: m.created_at,
      }));
    },
    async adminSetChatMode(conversationId, mode) {
      assertActiveAdmin();
      const { data, error } = await supabase.rpc('admin_set_chat_mode', {
        p_conversation_id: conversationId,
        p_mode: mode,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    async adminSendChatMessage({ conversationId, message, clientMsgId = '' }) {
      assertActiveAdmin();
      const { data, error } = await supabase.rpc('admin_send_chat_message', {
        p_conversation_id: conversationId,
        p_message: str(message, 2000),
        p_client_msg_id: str(clientMsgId, 80),
      });
      if (error) throw new Error(error.message);
      return data;
    },
    async adminMarkChatRead(conversationId) {
      assertActiveAdmin();
      const { error } = await supabase.rpc('admin_mark_chat_read', {
        p_conversation_id: conversationId,
      });
      if (error) return false;
      return true;
    },
    subscribeAdminLiveChat(onChange) {
      if (typeof onChange !== 'function') return () => {};
      const ch = supabase
        .channel(`admin-live-chat-${makeRand(4)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_conversations' }, (payload) => onChange('conv', payload))
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (payload) => onChange('msg', payload))
        .subscribe();
      return () => { try { supabase.removeChannel(ch); } catch {} };
    },
  };
}

window.supabaseReadyPromise = createSupabaseAdapter()
  .then((adapter) => {
    window.SupabaseStoreAdapter = adapter;
    window.dispatchEvent(new CustomEvent('yida:backend-ready', { detail: adapter }));
    return adapter;
  })
  .catch((err) => {
    console.error('Supabase adapter failed:', err);
    window.dispatchEvent(new CustomEvent('yida:backend-ready', { detail: null }));
    return null;
  });
