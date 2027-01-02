/* store.js — unified data layer for YIDA Computers storefront and admin panel.
 *
 * Uses Supabase (Postgres + RLS + Auth + Storage + Realtime + Edge Functions).
 */
(function () {
  const CONFIG = {
    BACKEND: 'supabase',
  };
  const bc = ('BroadcastChannel' in window) ? new BroadcastChannel('yida-store') : null;
  let data = null, mode = null, listeners = [], version = 0, backend = null;
  const emit = (why) => listeners.forEach((fn) => { try { fn(data, why); } catch (e) { console.error(e); } });

  function waitForBackendModule(timeoutMs = 10000) {
    if (window.supabaseReadyPromise) return window.supabaseReadyPromise;
    if (window.SupabaseStoreAdapter) return Promise.resolve(window.SupabaseStoreAdapter);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('yida:backend-ready', onReady);
        resolve(val);
      };
      const onReady = (ev) => finish(ev.detail || window.SupabaseStoreAdapter || null);
      const timer = setTimeout(() => {
        if (window.supabaseReadyPromise) {
          window.supabaseReadyPromise.then(finish).catch(() => finish(null));
        } else {
          finish(window.SupabaseStoreAdapter || null);
        }
      }, timeoutMs);
      window.addEventListener('yida:backend-ready', onReady, { once: true });
    });
  }

  function startSync() {
    if (bc) bc.onmessage = (ev) => { if (ev.data && ev.data.type === 'changed') refresh('broadcast'); };
    if (backend && typeof backend.subscribe === 'function') {
      backend.subscribe(async (remoteVersion) => {
        if (remoteVersion && remoteVersion !== version) {
          await refresh('realtime');
        }
      });
    }
  }

  async function refresh(why = 'refresh') {
    if (!backend) return data;
    try {
      data = await backend.load();
      version = data.version || 0;
      emit(why);
      return data;
    } catch (e) {
      console.warn('refresh failed', e);
      return data;
    }
  }

  function announce() { if (bc) bc.postMessage({ type: 'changed', at: Date.now() }); }
  function reqB() {
    if (!backend) throw new Error('Supabase backend is not initialized. Check your connection and refresh.');
    return backend;
  }

  const Store = {
    get mode() { return mode; },
    config: CONFIG,
    get aiAdvisorUrl() { return backend?.aiAdvisorUrl || ''; },

    async init() {
      if (data) return data;
      backend = await waitForBackendModule();
      if (!backend) throw new Error('Could not connect to Supabase. Check your network connection and refresh.');
      await backend.waitForAuth();
      data = await backend.load();
      mode = 'supabase';
      version = data.version || 0;
      startSync();
      return data;
    },

    get() { return data; },
    refresh,
    onChange(fn) { listeners.push(fn); },
    onAuthChange(fn) { if (backend) backend.onAuthChange(fn); },
    isAdmin() { return Boolean(backend && backend.isAdmin()); },
    currentUser() { return backend ? backend.currentUser() : null; },
    async getAccessToken() { return backend?.getAccessToken ? backend.getAccessToken() : ''; },
    needsSeed() { return false; },
    subscribeAdminAlerts(fn) { return backend?.subscribeAdminAlerts ? backend.subscribeAdminAlerts(fn) : () => {}; },

    /* ---------- Admin Auth ---------- */
    async loginAdminEmail(payload) { return reqB().loginAdminEmail(payload); },
    async loginWithGoogle() { return reqB().loginWithGoogle(); },
    async checkAdminSession() { return reqB().checkAdminSession(); },
    async logout() {
      try { sessionStorage.removeItem('atoz_admin'); } catch {}
      if (backend) await backend.logout();
    },

    /* ---------- Products CRUD & Atomic Stock ---------- */
    async createProduct(prod) {
      const res = await reqB().createProduct(prod);
      data.products.unshift(res.product);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.product;
    },
    async updateProduct(id, patch, opts = {}) {
      const res = await reqB().updateProduct(id, patch, opts);
      const idx = data.products.findIndex((p) => p.id === id);
      if (idx >= 0) data.products[idx] = res.product; else data.products.unshift(res.product);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.product;
    },
    async deleteProduct(id) {
      const res = await reqB().deleteProduct(id);
      data.products = data.products.filter((p) => p.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },
    async changeStock(id, delta) { return Store._stock(id, { delta }); },
    async setStock(id, value) { return Store._stock(id, { set: value }); },
    async _stock(id, payload) {
      const res = await reqB().updateStock(id, payload);
      const p = data.products.find((x) => x.id === id);
      if (p) { p.stock = res.stock; p.rev = res.rev; }
      data.version = res.version; version = res.version;
      announce(); emit('stock');
      return res.stock;
    },

    /* ---------- Categories, Services, Settings ---------- */
    async saveCategory(cat, isNew = false) {
      const res = await reqB().saveCategory(cat, isNew);
      const idx = data.categories.findIndex((c) => c.id === res.category.id);
      if (idx >= 0) data.categories[idx] = res.category; else data.categories.push(res.category);
      data.categories.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.category;
    },
    async saveCategoriesBatch(categories) {
      const res = await reqB().saveCategoriesBatch(categories);
      data.categories = res.categories;
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.categories;
    },
    async deleteCategory(id) {
      const res = await reqB().deleteCategory(id);
      data.categories = data.categories.filter((c) => c.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },
    async saveService(svc, isNew = false) {
      const res = await reqB().saveService(svc, isNew);
      const idx = data.services.findIndex((s) => s.id === res.service.id);
      if (idx >= 0) data.services[idx] = res.service; else data.services.push(res.service);
      data.services.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.service;
    },
    async deleteService(id) {
      const res = await reqB().deleteService(id);
      data.services = data.services.filter((s) => s.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },
    async saveSettings(settings) {
      const res = await reqB().saveSettings(settings);
      data.settings = res.settings;
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.settings;
    },

    /* ---------- Storage Direct Uploads & Bulk Import ---------- */
    async uploadImage(file, productId) { return reqB().upload(file, productId); },
    async uploadStoreAsset(file, folder) { return reqB().uploadStoreAsset(file, folder); },
    async getPaymentProofSignedUrl(path, sec) { return reqB().getPaymentProofSignedUrl(path, sec); },
    async bulkImportProducts(opts) {
      const res = await reqB().bulkImportProducts(opts);
      await refresh('bulk'); announce();
      return res;
    },
    async loadImportLogs(limitCount = 25) { return reqB().loadImportLogs(limitCount); },

    /* ---------- Payment Settings ---------- */
    async loadPaymentSettings() { return reqB().loadPaymentSettings(); },
    async savePaymentSettings(settings) { return reqB().savePaymentSettings(settings); },

    /* ---------- Customer Auth, Profile & Cart ---------- */
    async registerCustomer(payload) { return reqB().registerCustomer(payload); },
    async loginCustomerEmail(payload) { return reqB().loginCustomerEmail(payload); },
    async loginCustomerGoogle() { return reqB().loginCustomerGoogle(); },
    async resetCustomerPassword(email) { return reqB().resetCustomerPassword(email); },
    async loadCustomerProfile(opts) { return reqB().loadCustomerProfile(opts); },
    async saveCustomerProfile(patch) { return reqB().saveCustomerProfile(patch); },
    async loadCustomerCart() { return reqB().loadCustomerCart(); },
    async saveCustomerCart(items) { return reqB().saveCustomerCart(items); },

    /* ---------- Coupons, Orders, Payments & Tracking ---------- */
    async previewCoupon(code, subtotal) { return reqB().previewCoupon(code, subtotal); },
    async placeOrder(payload) {
      const order = await reqB().placeOrder(payload);
      await refresh('order'); announce();
      return order;
    },
    async loadCustomerOrders() { return reqB().loadCustomerOrders(); },
    async loadOrderBundle(orderId) { return reqB().loadOrderBundle(orderId); },
    async resubmitPaymentProof(orderId, payload) { return reqB().resubmitPaymentProof(orderId, payload); },
    async requestOrderCancel(orderId, reason) { return reqB().requestOrderCancel(orderId, reason); },
    async requestOrderReturn(orderId, reason) { return reqB().requestOrderReturn(orderId, reason); },

    /* ---------- Admin Orders, Metrics & Settings ---------- */
    async loadAllOrders() { return reqB().loadAllOrders(); },
    async adminUpdateOrder(payload) {
      const res = await reqB().adminUpdateOrder(payload);
      if (payload.restoreStock) { await refresh('order'); announce(); }
      return res;
    },
    async adminVerifyPayment(payload) { return reqB().adminVerifyPayment(payload); },
    async loadPaymentAuditLogs(orderId) { return backend?.loadPaymentAuditLogs ? backend.loadPaymentAuditLogs(orderId) : []; },
    async loadDashboardMetrics() { return reqB().loadDashboardMetrics(); },
    async loadAdminSettings() { return reqB().loadAdminSettings(); },
    async saveAdminSettings(settings) { return reqB().saveAdminSettings(settings); },

    /* ---------- Reviews, Banners & Offers ---------- */
    async saveReview(rev, isNew = false) {
      const res = await reqB().saveReview(rev, isNew);
      data.reviews = Array.isArray(data.reviews) ? data.reviews : [];
      const idx = data.reviews.findIndex((r) => r.id === res.review.id);
      if (idx >= 0) data.reviews[idx] = res.review; else data.reviews.unshift(res.review);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.review;
    },
    async deleteReview(id) {
      const res = await reqB().deleteReview(id);
      data.reviews = (data.reviews || []).filter((r) => r.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },
    async saveBanner(bn, isNew = false) {
      const res = await reqB().saveBanner(bn, isNew);
      data.banners = Array.isArray(data.banners) ? data.banners : [];
      const idx = data.banners.findIndex((b) => b.id === res.banner.id);
      if (idx >= 0) data.banners[idx] = res.banner; else data.banners.push(res.banner);
      data.banners.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.banner;
    },
    async deleteBanner(id) {
      const res = await reqB().deleteBanner(id);
      data.banners = (data.banners || []).filter((b) => b.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },
    async saveOffer(of, isNew = false) {
      const res = await reqB().saveOffer(of, isNew);
      data.offers = Array.isArray(data.offers) ? data.offers : [];
      const idx = data.offers.findIndex((o) => o.id === res.offer.id);
      if (idx >= 0) data.offers[idx] = res.offer; else data.offers.push(res.offer);
      data.offers.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res.offer;
    },
    async deleteOffer(id) {
      const res = await reqB().deleteOffer(id);
      data.offers = (data.offers || []).filter((o) => o.id !== id);
      data.version = res.version; version = res.version;
      announce(); emit('save');
      return res;
    },

    /* ---------- Support & Customers ---------- */
    async createSupportRequest(payload) { return reqB().createSupportRequest(payload); },
    async loadCustomerSupportRequests() { return reqB().loadCustomerSupportRequests(); },
    async loadAllSupportRequests() { return reqB().loadAllSupportRequests(); },
    async adminUpdateSupportRequest(payload) { return reqB().adminUpdateSupportRequest(payload); },
    async loadAllCustomers() { return reqB().loadAllCustomers(); },

    /* ---------- Live Chat Handover (AI + Human) ---------- */
    async startOrGetChatConversation(payload) { return reqB().startOrGetChatConversation(payload); },
    async getCustomerChatMessages(conversationId) { return reqB().getCustomerChatMessages(conversationId); },
    async sendCustomerChatMessage(payload) { return reqB().sendCustomerChatMessage(payload); },
    subscribeCustomerChat(conversationId, onUpdate) {
      return backend?.subscribeCustomerChat ? backend.subscribeCustomerChat(conversationId, onUpdate) : () => {};
    },
    async loadAllChatConversations() { return reqB().loadAllChatConversations(); },
    async loadAdminChatMessages(conversationId) { return reqB().loadAdminChatMessages(conversationId); },
    async adminSetChatMode(conversationId, mode) { return reqB().adminSetChatMode(conversationId, mode); },
    async adminSendChatMessage(payload) { return reqB().adminSendChatMessage(payload); },
    async adminMarkChatRead(conversationId) { return reqB().adminMarkChatRead(conversationId); },
    subscribeAdminLiveChat(onChange) {
      return backend?.subscribeAdminLiveChat ? backend.subscribeAdminLiveChat(onChange) : () => {};
    },
  };

  window.Store = Store;
})();
