/* store.js — unified data layer for YIDA Computers storefront and admin panel.
 *
 * Uses Firebase Firestore + Firebase Storage + Google Sign-In ONLY admin auth.
 * Supports individual CRUD, atomic transactional stock updates, cursor-paginated
 * product loading, and non-destructive chunked bulk imports.
 */
(function () {
  const CONFIG = {
    BACKEND: 'firebase',
  };
  const bc = ('BroadcastChannel' in window) ? new BroadcastChannel('yida-store') : null;
  let data = null, mode = null, listeners = [], version = 0, fb = null;
  const emit = (why) => listeners.forEach((fn) => { try { fn(data, why); } catch (e) { console.error(e); } });

  function waitForFirebaseModule(timeoutMs = 8000) {
    if (window.firebaseReadyPromise) return window.firebaseReadyPromise;
    if (window.FirebaseStoreAdapter) return Promise.resolve(window.FirebaseStoreAdapter);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('yida:firebase-ready', onReady);
        resolve(val);
      };
      const onReady = (ev) => finish(ev.detail || window.FirebaseStoreAdapter || null);
      const timer = setTimeout(() => {
        if (window.firebaseReadyPromise) {
          window.firebaseReadyPromise.then(finish).catch(() => finish(null));
        } else {
          finish(window.FirebaseStoreAdapter || null);
        }
      }, timeoutMs);
      window.addEventListener('yida:firebase-ready', onReady, { once: true });
    });
  }

  function startSync() {
    if (bc) bc.onmessage = (ev) => { if (ev.data && ev.data.type === 'changed') refresh('broadcast'); };
    if (mode === 'firebase' && fb) {
      fb.subscribe(async (remoteVersion) => {
        if (remoteVersion && remoteVersion !== version) {
          await refresh('firestore');
        }
      });
    }
  }

  async function refresh(why = 'refresh') {
    if (!fb) return data;
    try {
      data = await fb.load();
      version = data.version || 0;
      emit(why);
      return data;
    } catch (e) {
      console.warn('refresh failed', e);
      return data;
    }
  }

  function announce() { if (bc) bc.postMessage({ type: 'changed', at: Date.now() }); }

  function requireFb() {
    if (!fb) throw new Error('Firebase is not initialized.');
    return fb;
  }

  const Store = {
    get mode() { return mode; },
    config: CONFIG,

    async init() {
      if (data) return data;
      fb = await waitForFirebaseModule();
      if (!fb) {
        throw new Error('Firebase could not be initialized. Check your network connection and refresh.');
      }
      await fb.waitForAuth();
      data = await fb.load();
      mode = 'firebase';
      version = data.version || 0;
      startSync();
      return data;
    },

    get() { return data; },
    refresh,
    onChange(fn) { listeners.push(fn); },
    onAuthChange(fn) { if (fb) fb.onAuthChange(fn); },
    isAdmin() { return Boolean(fb && fb.isAdmin()); },
    currentUser() { return fb ? fb.currentUser() : null; },
    needsSeed() { return Boolean(fb && fb.needsSeed()); },

    /* ---------- Google Sign-In ONLY Admin Auth ---------- */
    async loginWithGoogle() {
      return requireFb().loginWithGoogle();
    },
    async checkAdminSession() {
      return requireFb().checkAdminSession();
    },
    async logout() {
      try { sessionStorage.removeItem('atoz_admin'); } catch {}
      if (fb) await fb.logout();
    },

    /* ---------- Initial Non-Destructive Seed ---------- */
    async seedToFirestore() {
      const adapter = requireFb();
      const v = await adapter.seedInitialCatalog(data);
      await refresh('save');
      announce();
      return v;
    },

    /* ---------- Individual Product CRUD ---------- */
    async createProduct(prod) {
      const res = await requireFb().createProduct(prod);
      data.products.unshift(res.product);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.product;
    },
    async updateProduct(id, patch, opts = {}) {
      const res = await requireFb().updateProduct(id, patch, opts);
      const idx = data.products.findIndex((p) => p.id === id);
      if (idx >= 0) data.products[idx] = res.product;
      else data.products.unshift(res.product);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.product;
    },
    async deleteProduct(id) {
      const res = await requireFb().deleteProduct(id);
      data.products = data.products.filter((p) => p.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },

    /* ---------- Transactional Stock Updates ---------- */
    async changeStock(id, delta) { return Store._stock(id, { delta }); },
    async setStock(id, value) { return Store._stock(id, { set: value }); },
    async _stock(id, payload) {
      const res = await requireFb().updateStock(id, payload);
      const p = data.products.find((x) => x.id === id);
      if (p) {
        p.stock = res.stock;
        p.rev = res.rev;
      }
      data.version = res.version;
      version = res.version;
      announce();
      emit('stock');
      return res.stock;
    },

    /* ---------- Categories, Services, Settings CRUD ---------- */
    async saveCategory(cat, isNew = false) {
      const res = await requireFb().saveCategory(cat, isNew);
      const idx = data.categories.findIndex((c) => c.id === res.category.id);
      if (idx >= 0) data.categories[idx] = res.category;
      else data.categories.push(res.category);
      data.categories.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.category;
    },
    async saveCategoriesBatch(categories) {
      const res = await requireFb().saveCategoriesBatch(categories);
      data.categories = res.categories;
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.categories;
    },
    async deleteCategory(id) {
      const res = await requireFb().deleteCategory(id);
      data.categories = data.categories.filter((c) => c.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },
    async saveService(svc, isNew = false) {
      const res = await requireFb().saveService(svc, isNew);
      const idx = data.services.findIndex((s) => s.id === res.service.id);
      if (idx >= 0) data.services[idx] = res.service;
      else data.services.push(res.service);
      data.services.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.service;
    },
    async deleteService(id) {
      const res = await requireFb().deleteService(id);
      data.services = data.services.filter((s) => s.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },
    async saveSettings(settings) {
      const res = await requireFb().saveSettings(settings);
      data.settings = res.settings;
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.settings;
    },

    /* ---------- Storage & Bulk Import ---------- */
    async uploadImage(file, productId) {
      return requireFb().upload(file, productId);
    },
    async bulkImportProducts(opts) {
      const res = await requireFb().bulkImportProducts(opts);
      await refresh('bulk');
      announce();
      return res;
    },
    async loadImportLogs(limitCount = 25) {
      return requireFb().loadImportLogs(limitCount);
    },

    /* ---------- Payment Settings (QR, UPI, Delivery Charges) ---------- */
    async loadPaymentSettings() {
      return requireFb().loadPaymentSettings();
    },
    async savePaymentSettings(settings) {
      return requireFb().savePaymentSettings(settings);
    },

    /* ---------- Customer Auth, Profile & Persistent Cart ---------- */
    async registerCustomer(payload) { return requireFb().registerCustomer(payload); },
    async loginCustomerEmail(payload) { return requireFb().loginCustomerEmail(payload); },
    async loginCustomerGoogle() { return requireFb().loginCustomerGoogle(); },
    async resetCustomerPassword(email) { return requireFb().resetCustomerPassword(email); },
    async loadCustomerProfile() { return requireFb().loadCustomerProfile(); },
    async saveCustomerProfile(patch) { return requireFb().saveCustomerProfile(patch); },
    async loadCustomerCart() { return requireFb().loadCustomerCart(); },
    async saveCustomerCart(items) { return requireFb().saveCustomerCart(items); },

    /* ---------- Orders, Private Payments & Tracking ---------- */
    async placeOrder(payload) {
      const order = await requireFb().placeOrder(payload);
      await refresh('order');
      announce();
      return order;
    },
    async loadCustomerOrders() { return requireFb().loadCustomerOrders(); },
    async loadOrderBundle(orderId) { return requireFb().loadOrderBundle(orderId); },
    async resubmitPaymentProof(orderId, payload) { return requireFb().resubmitPaymentProof(orderId, payload); },
    async requestOrderCancel(orderId, reason) { return requireFb().requestOrderCancel(orderId, reason); },
    async requestOrderReturn(orderId, reason) { return requireFb().requestOrderReturn(orderId, reason); },

    /* ---------- Admin Orders & Verification ---------- */
    async loadAllOrders() { return requireFb().loadAllOrders(); },
    async adminUpdateOrder(payload) {
      const res = await requireFb().adminUpdateOrder(payload);
      if (payload.restoreStock) { await refresh('order'); announce(); }
      return res;
    },
    async adminVerifyPayment(payload) { return requireFb().adminVerifyPayment(payload); },
    async loadAdminSettings() { return requireFb().loadAdminSettings(); },
    async saveAdminSettings(settings) { return requireFb().saveAdminSettings(settings); },

    /* ---------- Reviews, Banners & Offers CRUD ---------- */
    async saveReview(rev, isNew = false) {
      const res = await requireFb().saveReview(rev, isNew);
      data.reviews = Array.isArray(data.reviews) ? data.reviews : [];
      const idx = data.reviews.findIndex((r) => r.id === res.review.id);
      if (idx >= 0) data.reviews[idx] = res.review;
      else data.reviews.unshift(res.review);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.review;
    },
    async deleteReview(id) {
      const res = await requireFb().deleteReview(id);
      data.reviews = (data.reviews || []).filter((r) => r.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },
    async saveBanner(bn, isNew = false) {
      const res = await requireFb().saveBanner(bn, isNew);
      data.banners = Array.isArray(data.banners) ? data.banners : [];
      const idx = data.banners.findIndex((b) => b.id === res.banner.id);
      if (idx >= 0) data.banners[idx] = res.banner;
      else data.banners.push(res.banner);
      data.banners.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.banner;
    },
    async deleteBanner(id) {
      const res = await requireFb().deleteBanner(id);
      data.banners = (data.banners || []).filter((b) => b.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },
    async saveOffer(of, isNew = false) {
      const res = await requireFb().saveOffer(of, isNew);
      data.offers = Array.isArray(data.offers) ? data.offers : [];
      const idx = data.offers.findIndex((o) => o.id === res.offer.id);
      if (idx >= 0) data.offers[idx] = res.offer;
      else data.offers.push(res.offer);
      data.offers.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res.offer;
    },
    async deleteOffer(id) {
      const res = await requireFb().deleteOffer(id);
      data.offers = (data.offers || []).filter((o) => o.id !== id);
      data.version = res.version;
      version = res.version;
      announce();
      emit('save');
      return res;
    },

    /* ---------- Customer Support Requests & Admin Customer Directory ---------- */
    async createSupportRequest(payload) { return requireFb().createSupportRequest(payload); },
    async loadCustomerSupportRequests() { return requireFb().loadCustomerSupportRequests(); },
    async loadAllSupportRequests() { return requireFb().loadAllSupportRequests(); },
    async adminUpdateSupportRequest(payload) { return requireFb().adminUpdateSupportRequest(payload); },
    async loadAllCustomers() { return requireFb().loadAllCustomers(); },
  };

  window.Store = Store;
})();
