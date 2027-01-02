/* admin.js — YIDA Computers admin panel.
 * Supabase Auth (Email/Password + Google OAuth), individual PostgreSQL CRUD with optimistic concurrency,
 * atomic transactional stock updates, pagination, dual manual + bulk catalog import
 * (CSV / Excel .xlsx/.xls / ZIP with images), Supabase Storage uploads, and in-app modals.
 */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const fmt = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const disc = (mrp, price) => (mrp > price && mrp > 0) ? Math.round((mrp - price) / mrp * 100) : 0;
  const safeImg = (u) => {
    if (window.YidaImageValidation) return window.YidaImageValidation.safeRenderImageUrl(u);
    const s = String(u == null ? '' : u).trim();
    if (!s || /^(?:data:|javascript:|vbscript:|blob:|http:\/\/)/i.test(s) || s.includes('..')) return 'favicon.svg';
    return s;
  };
  const ICONS = ['laptop', 'desktop', 'gamepad', 'printer', 'mouse', 'camera', 'recycle', 'wrench', 'shield', 'database', 'disc', 'bolt', 'cpu', 'gpu', 'tag', 'truck', 'store', 'award', 'sparkles'];
  const TAGS = [['featured', 'Featured'], ['new', 'New'], ['hot', 'Hot deal']];

  let D = null;
  let view = 'dashboard';
  let pq = '';
  let pcat = 'all';
  let pbrand = 'all';
  let pstock = 'all';
  let ppage = 1;
  let ppageSize = 25;
  let busy = false;
  let importLogs = [];
  let importLogsLoaded = false;
  let orders = [];
  let ordersLoaded = false;
  let ordersError = '';
  let ordQ = '';
  let ordStatus = 'all';
  let ordPayStatus = 'all';
  let ordDate = '';
  let paymentSettings = null;
  let adminSettings = null;
  let dashMetrics = null;
  let dashMetricsLoaded = false;
  let customers = [];
  let customersLoaded = false;
  let customersError = '';
  let custSearch = '';
  let supportList = [];
  let supportLoaded = false;
  let supportError = '';
  let supportFilter = 'all';
  let unsubAlerts = null;
  let lcConvs = [];
  let lcConvsLoaded = false;
  let lcConvsError = '';
  let lcActiveId = '';
  let lcMsgs = [];
  let lcMsgsLoading = false;
  let lcSearch = '';
  let lcModeFilter = 'all';
  let lcBusy = false;
  let lcMobThreadOpen = false;
  let unsubLiveChat = null;

  const EC = () => window.YidaEcommerce || null;
  const slugCls = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const ordBadge = (s) => `<span class="ord-badge ord-st-${esc(slugCls(s))}">${esc(s || 'Pending')}</span>`;
  const payBadge = (s) => `<span class="ord-badge pay-${esc(slugCls(s))}">${esc(s || 'Pending')}</span>`;
  const fmtDate = (ms) => {
    if (!ms) return '—';
    const d = typeof ms === 'string' ? new Date(ms) : new Date(Number(ms));
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const istDateKey = (ms) => {
    const d = new Date(Number(ms) || 0);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  };
  const safeExternalUrl = (u) => {
    if (window.YidaImageValidation && typeof window.YidaImageValidation.safeUrl === 'function') {
      return window.YidaImageValidation.safeUrl(u, { allowedProtocols: ['https:'], allowRelative: false, fallback: '' });
    }
    const raw = String(u == null ? '' : u).trim();
    return /^https:\/\/[^\s<>"'`]+$/i.test(raw) ? raw : '';
  };

  // Bulk import workbench state
  const emptyBulk = () => ({
    fileName: '',
    format: 'csv',
    rawBytes: null,
    sheetBytes: null,
    sheetNames: [],
    activeSheet: null,
    headers: [],
    rawRows: [],
    mapping: Object.create(null),
    zipImages: new Map(),
    rejectedFiles: [],
    overrides: Object.create(null),
    selectedMap: Object.create(null),
    filter: 'all',
    preview: null,
    running: false,
    progress: null,
    lastResult: null,
  });
  let bulk = emptyBulk();

  // Safe toast (never injects untrusted HTML)
  function toast(msg, bad = false, withCheck = false) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = '';
    if (withCheck) {
      const span = document.createElement('span');
      span.innerHTML = icon('check');
      t.appendChild(span);
      t.appendChild(document.createTextNode(' '));
    }
    t.appendChild(document.createTextNode(String(msg || '')));
    t.style.background = bad ? '#ffd6dd' : '';
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 3200);
  }

  // Safe in-app confirmation modal (replaces unreliable window.confirm)
  let confirmResolver = null;
  function confirmDialog({ title = 'Confirm action', message = '', okText = 'Confirm', danger = false } = {}) {
    return new Promise((resolve) => {
      confirmResolver = resolve;
      $('#confirmTitle').textContent = title;
      $('#confirmBody').textContent = message;
      const okBtn = $('#confirmOk');
      okBtn.textContent = okText;
      okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
      $('#confirmModal').hidden = false;
      setTimeout(() => okBtn.focus(), 40);
    });
  }
  function closeConfirm(result) {
    $('#confirmModal').hidden = true;
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(Boolean(result));
    }
  }
  $('#confirmCancel').addEventListener('click', () => closeConfirm(false));
  $('#confirmOk').addEventListener('click', () => closeConfirm(true));
  $('#confirmModal').addEventListener('click', (e) => {
    if (e.target.id === 'confirmModal') closeConfirm(false);
  });

  const lowAt = () => Number(D?.settings?.lowStockAt || 3);
  function stockInfo(n) {
    n = Number(n) || 0;
    return n <= 0 ? { cls: 'out', text: 'Out of stock' } : n <= lowAt() ? { cls: 'low', text: `Only ${n} left` } : { cls: 'in', text: `In stock: ${n}` };
  }

  function handleErr(e) {
    console.error(e);
    if (e && (e.status === 401 || e.status === 403)) {
      toast(e.message || 'Admin authorization required.', true);
      resetAdminUi(e.message || 'Please sign in with an authorized Google Admin account.');
      return;
    }
    toast(e && e.message ? e.message : 'Action failed. Please try again.', true);
  }

  /* ---------- Google Sign-In ONLY Auth UI & Clean Logout ---------- */
  function setAuthError(msg) {
    $('#lErr').textContent = msg || '';
  }

  function showAuthScreen(step) {
    $('#loginView').hidden = false;
    $('#appView').hidden = true;
    $('#main').textContent = '';
    closeEditor();
    closeConfirm(false);
    $('#stepLoading').hidden = step !== 'loading';
    $('#stepGoogle').hidden = step !== 'google';
  }

  function resetAdminUi(msg = '') {
    pq = '';
    pcat = 'all';
    pbrand = 'all';
    pstock = 'all';
    ppage = 1;
    view = 'dashboard';
    bulk = emptyBulk();
    importLogs = [];
    importLogsLoaded = false;
    orders = [];
    ordersLoaded = false;
    ordersError = '';
    ordQ = '';
    ordStatus = 'all';
    ordPayStatus = 'all';
    ordDate = '';
    paymentSettings = null;
    adminSettings = null;
    customers = [];
    customersLoaded = false;
    customersError = '';
    custSearch = '';
    supportList = [];
    supportLoaded = false;
    supportError = '';
    supportFilter = 'all';
    teardownLiveChat();
    lcConvs = [];
    lcConvsLoaded = false;
    lcConvsError = '';
    lcActiveId = '';
    lcMsgs = [];
    lcMsgsLoading = false;
    lcSearch = '';
    lcModeFilter = 'all';
    lcBusy = false;
    lcMobThreadOpen = false;
    showAuthScreen('google');
    setAuthError(msg);
  }

  function updateModeBadge() {
    const u = Store.currentUser();
    const el = $('#modeBadge');
    if (!el) return;
    el.innerHTML = `<b>● Supabase Admin Verified</b><br>${esc(u ? u.email : 'Authorized admin')}<br>Live Postgres, Storage &amp; Realtime`;
  }

  function teardownLiveChat() {
    if (unsubLiveChat) {
      try { unsubLiveChat(); } catch {}
      unsubLiveChat = null;
    }
  }

  function lcUnreadTotal() {
    return lcConvs.reduce((sum, c) => sum + (Number(c.unread) || 0), 0);
  }

  async function ensureLiveChatLoaded(force = false) {
    if (lcConvsLoaded && !force) return lcConvs;
    if (!Store.loadAllChatConversations) {
      lcConvs = [];
      lcConvsError = 'Live Chat adapter is not ready yet.';
      lcConvsLoaded = true;
      return lcConvs;
    }
    try {
      lcConvs = await Store.loadAllChatConversations();
      lcConvsError = '';
      lcConvsLoaded = true;
    } catch (err) {
      lcConvsError = err?.message || 'Could not load Live Chat conversations.';
      lcConvsLoaded = true;
    }
    return lcConvs;
  }

  async function loadLcMessages(convId, markRead = true) {
    if (!convId || !Store.loadAdminChatMessages) { lcMsgs = []; return; }
    lcMsgsLoading = true;
    try {
      lcMsgs = await Store.loadAdminChatMessages(convId);
      if (markRead && Store.adminMarkChatRead) {
        const target = lcConvs.find((c) => c.id === convId);
        if (target && target.unread > 0) {
          target.unread = 0;
          Store.adminMarkChatRead(convId).catch(() => {});
          renderNav();
        }
      }
    } catch (err) {
      toast(err?.message || 'Could not load messages.', true);
    } finally {
      lcMsgsLoading = false;
    }
  }

  function isLcSoundOn() {
    try { return localStorage.getItem('yida_admin_lc_sound') !== 'off'; } catch { return true; }
  }

  function playLcChime() {
    if (!isLcSoundOn()) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.24);
      setTimeout(() => { try { ctx.close(); } catch {} }, 320);
    } catch {}
  }

  function startLiveChatAlerts() {
    teardownLiveChat();
    if (!Store.subscribeAdminLiveChat) return;
    // Load initial unread count quietly so the sidebar badge stays accurate.
    ensureLiveChatLoaded(true).then(() => { if (!$('#appView').hidden) renderNav(); });
    unsubLiveChat = Store.subscribeAdminLiveChat(async (kind, payload) => {
      const row = payload?.new || null;
      if (kind === 'msg' && row?.sender_type === 'customer' && (view !== 'livechat' || row.conversation_id !== lcActiveId)) {
        toast('New Live Chat message from customer', false, true);
        playLcChime();
      }
      if (kind === 'conv' || kind === 'msg') {
        await ensureLiveChatLoaded(true);
        renderNav();
        if (view === 'livechat') {
          if (kind === 'msg' && row?.conversation_id && row.conversation_id === lcActiveId) {
            await loadLcMessages(lcActiveId, true);
          }
          const activeEl = document.activeElement;
          const typingInComposer = activeEl && activeEl.id === 'lcReplyInput';
          const draft = typingInComposer ? activeEl.value : null;
          render();
          if (draft !== null && $('#lcReplyInput')) {
            const box = $('#lcReplyInput');
            box.value = draft;
            box.focus();
          }
        }
      }
    });
  }

  function startAdminAlerts() {
    if (unsubAlerts) { try { unsubAlerts(); } catch {} unsubAlerts = null; }
    if (!Store.subscribeAdminAlerts) return;
    unsubAlerts = Store.subscribeAdminAlerts((ev) => {
      if (ev.type === 'new_order') {
        toast(`New order received: ${ev.row?.order_id || ''}`, false, true);
        ordersLoaded = false; dashMetricsLoaded = false;
        if (view === 'orders' || view === 'dashboard') { ensureOrdersLoaded(true).then(() => render()); }
      } else if (ev.type === 'payment_submitted') {
        toast(`Payment proof uploaded for ${ev.row?.order_id || ''}`, false, true);
        ordersLoaded = false; dashMetricsLoaded = false;
        if (view === 'orders' || view === 'dashboard') { ensureOrdersLoaded(true).then(() => render()); }
      } else if (ev.type === 'new_ticket') {
        toast('New customer support ticket received', false, true);
        supportLoaded = false; dashMetricsLoaded = false;
        if (view === 'support' || view === 'dashboard') { ensureSupportLoaded(true).then(() => render()); }
      }
    });
  }

  function showApp() {
    setAuthError('');
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
    startAdminAlerts();
    startLiveChatAlerts();
    renderNav();
    render();
  }

  $('#adminEmailForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const btn = $('#admEmailBtn');
    const email = ($('#admEmail')?.value || '').trim();
    const password = $('#admPass')?.value || '';
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      await Store.loginAdminEmail({ email, password });
      D = await Store.refresh('login');
      toast('Signed in to Yida Admin Panel', false, true);
      showApp();
    } catch (err) {
      setAuthError((err && err.message) || 'Admin sign-in failed.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in to Admin Panel';
    }
  });

  $('#googleBtn').addEventListener('click', async () => {
    setAuthError('');
    $('#googleBtn').disabled = true;
    $('#googleBtnText').textContent = 'Redirecting to Google…';
    try {
      const res = await Store.loginWithGoogle();
      if (res?.redirecting) return;
      D = await Store.refresh('login');
      toast('Signed in as authorized admin', false, true);
      showApp();
    } catch (err) {
      setAuthError((err && err.message) || 'Google sign-in failed.');
    } finally {
      $('#googleBtn').disabled = false;
      $('#googleBtnText').textContent = 'Continue with Google';
    }
  });

  async function doLogout() {
    if (unsubAlerts) { try { unsubAlerts(); } catch {} unsubAlerts = null; }
    teardownLiveChat();
    await Store.logout();
    resetAdminUi('You have been logged out safely.');
  }

  $('#logoutBtn').addEventListener('click', doLogout);

  /* ---------- Navigation ---------- */
  const TABS = [
    ['dashboard', 'Dashboard', 'sparkles'],
    ['livechat', 'Live Chat', 'wa'],
    ['orders', 'Orders', 'cart'],
    ['payments', 'Payment & QR', 'check'],
    ['products', 'Products & stock', 'laptop'],
    ['bulk', 'Bulk import', 'upload'],
    ['categories', 'Categories', 'tag'],
    ['banners', 'Banners', 'sparkles'],
    ['offers', 'Offers', 'tag'],
    ['reviews', 'Reviews', 'award'],
    ['customers', 'Customers', 'shield'],
    ['support', 'Support', 'wrench'],
    ['services', 'Services', 'wrench'],
    ['settings', 'Shop info & banner', 'store'],
    ['backup', 'Backup & security', 'shield'],
  ];

  function renderNav() {
    const unread = lcUnreadTotal();
    const html = TABS.map(([id, name, ic]) => {
      const badge = (id === 'livechat' && unread > 0) ? `<span class="lc-tab-badge">${unread > 99 ? '99+' : unread}</span>` : '';
      return `<button type="button" class="tab${view === id ? ' active' : ''}" data-view="${id}">${icon(ic)} ${name}${badge}</button>`;
    }).join('');
    $('#sideTabs').innerHTML = html;
    $('#mobTabs').innerHTML = html + `<button type="button" class="tab" data-logout>Log out</button>`;
    updateModeBadge();
  }

  document.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-view]');
    if (v) {
      view = v.dataset.view;
      renderNav();
      render();
      scrollTo(0, 0);
      return;
    }
    if (e.target.closest('[data-logout]')) {
      await doLogout();
    }
  });

  function render() {
    const m = $('#main');
    if (!m || !D) return;
    ({
      dashboard: renderDash,
      livechat: renderLiveChat,
      orders: renderOrders,
      payments: renderPaymentSettings,
      products: renderProducts,
      bulk: renderBulk,
      categories: renderCats,
      banners: renderBanners,
      offers: renderOffers,
      reviews: renderReviews,
      customers: renderCustomers,
      support: renderSupport,
      services: renderServices,
      settings: renderSettings,
      backup: renderBackup,
    })[view](m);
  }

  const top = (title, sub, right = '') => `<div class="top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div style="display:flex;gap:8px;flex-wrap:wrap">${right}</div></div>`;

  async function ensureOrdersLoaded(force = false) {
    if (ordersLoaded && !force) return orders;
    if (Store.needsSeed && Store.needsSeed()) {
      orders = [];
      ordersError = 'Supabase catalog is not initialized yet. Refresh or check your connection to manage live orders.';
      ordersLoaded = true;
      return orders;
    }
    try {
      orders = await Store.loadAllOrders();
      ordersError = '';
      ordersLoaded = true;
    } catch (err) {
      ordersError = err?.message || 'Could not load orders from Supabase.';
      ordersLoaded = true;
    }
    return orders;
  }

  async function ensureCustomersLoaded(force = false) {
    if (customersLoaded && !force) return customers;
    try {
      customers = await Store.loadAllCustomers();
      customersError = '';
      customersLoaded = true;
    } catch (err) {
      customersError = err?.message || 'Could not load customers from Supabase.';
      customersLoaded = true;
    }
    return customers;
  }

  async function ensureSupportLoaded(force = false) {
    if (supportLoaded && !force) return supportList;
    try {
      supportList = await Store.loadAllSupportRequests();
      supportError = '';
      supportLoaded = true;
    } catch (err) {
      supportError = err?.message || 'Could not load support requests from Supabase.';
      supportLoaded = true;
    }
    return supportList;
  }

  async function ensureDashMetricsLoaded(force = false) {
    if (dashMetricsLoaded && !force) return dashMetrics;
    try {
      dashMetrics = Store.loadDashboardMetrics ? await Store.loadDashboardMetrics() : null;
      dashMetricsLoaded = true;
    } catch {
      dashMetricsLoaded = true;
    }
    return dashMetrics;
  }

  /* ---------- Dashboard ---------- */
  function renderDash(m) {
    const P = D.products || [];
    const out = P.filter((p) => p.stock <= 0);
    const low = P.filter((p) => p.stock > 0 && p.stock <= (Number(p.lowStockAt) || lowAt()));
    const value = P.reduce((a, p) => a + (p.price || 0) * Math.max(0, p.stock || 0), 0);
    const units = P.reduce((a, p) => a + Math.max(0, p.stock || 0), 0);
    const dm = dashMetrics || { totalCustomers: customers.length, activeToday: 0, activeLast7Days: 0, totalLogins: 0, pendingPaymentApprovals: 0, openSupportTickets: 0 };
    const ec = EC();
    const st = ec ? ec.computeOrderStats(orders) : {
      totalOrders: orders.length, newOrders: 0, pendingPayment: 0, confirmed: 0,
      processing: 0, shipped: 0, delivered: 0, cancelled: 0, returnedRefunded: 0, verifiedSales: 0,
    };

    m.innerHTML = top(
      'Dashboard',
      'Yida Computers · By Intus Infotech — live Supabase catalog, customers & orders overview.',
      `<a class="btn btn-sm" href="./" target="_blank" rel="noopener">Open store ↗</a>
       <button type="button" class="btn btn-sm" data-view="orders">${icon('cart')} Orders (${orders.length})</button>
       <button type="button" class="btn btn-sm" data-view="bulk">${icon('upload')} Bulk import</button>
       <button type="button" class="btn btn-sm btn-primary" data-new>${icon('plus')} Add product</button>`,
    ) + `
      <div class="stats">
        <div class="stat">${icon('database')}<small>Total Sales (Verified)</small><b>${fmt(st.verifiedSales)}</b><small style="letter-spacing:0;text-transform:none">From verified payments only</small></div>
        <div class="stat">${icon('shield')}<small>Customers Logged In</small><b>${dm.totalCustomers}</b><small style="letter-spacing:0;text-transform:none">${dm.activeToday} today · ${dm.activeLast7Days} this week · ${dm.totalLogins} logins</small></div>
        <div class="stat warn">${icon('check')}<small>Pending Approvals</small><b>${dm.pendingPaymentApprovals}</b><small style="letter-spacing:0;text-transform:none">Payment proofs to verify</small></div>
        <div class="stat">${icon('laptop')}<small>Products / Low / Out</small><b>${P.length}</b><small style="letter-spacing:0;text-transform:none">${units} units · ${low.length} low · ${out.length} out · ${fmt(value)}</small></div>
      </div>
      <div class="stats-orders">
        <div class="stat-mini"><small>Total Orders</small><b>${st.totalOrders}</b></div>
        <div class="stat-mini warn"><small>New Orders</small><b>${st.newOrders}</b></div>
        <div class="stat-mini warn"><small>Pending Payment</small><b>${st.pendingPayment}</b></div>
        <div class="stat-mini info"><small>Confirmed</small><b>${st.confirmed}</b></div>
        <div class="stat-mini info"><small>Processing / Packed</small><b>${st.processing}</b></div>
        <div class="stat-mini info"><small>Shipped / OFD</small><b>${st.shipped}</b></div>
        <div class="stat-mini ok"><small>Delivered</small><b>${st.delivered}</b></div>
        <div class="stat-mini bad"><small>Cancelled</small><b>${st.cancelled}</b></div>
        <div class="stat-mini bad"><small>Return / Refund</small><b>${st.returnedRefunded}</b></div>
        <div class="stat-mini ok"><small>Open Tickets</small><b>${dm.openSupportTickets}</b></div>
      </div>
      <div class="panel"><h2>Recent orders <button type="button" class="btn btn-sm" data-view="orders" style="margin-left:auto">View all orders</button></h2>
        ${ordersError ? `<p class="hint">${esc(ordersError)}</p>` : (orders.length ? `<div class="table-wrap"><table class="bulk-table"><thead><tr><th>Order ID</th><th>Customer</th><th>Total</th><th>Order Status</th><th>Payment</th><th>Date</th><th></th></tr></thead><tbody>
        ${orders.slice(0, 8).map((o) => `<tr><td><b class="mono">${esc(o.orderId)}</b></td><td>${esc(o.customerName)}<br><small>${esc(o.customerPhone)}</small></td><td><b>${fmt(o.total)}</b></td><td>${ordBadge(o.status)}</td><td>${payBadge(o.paymentStatus)}</td><td>${esc(fmtDate(o.createdAt))}</td><td><button type="button" class="btn btn-sm" data-openorder="${esc(o.orderId)}">Manage</button></td></tr>`).join('')}
        </tbody></table></div>` : `<p class="hint">${ordersLoaded ? 'No customer orders yet.' : 'Loading order metrics…'}</p>`)}
      </div>
      <div class="dash-split">
        <div class="panel"><h2>Best-selling products <small class="hint">From non-cancelled orders</small></h2>
          ${(() => {
            const byProd = new Map();
            orders.forEach((o) => {
              if (!o || ['Cancelled', 'Returned', 'Refunded'].includes(o.status)) return;
              (o.items || []).forEach((it) => {
                const key = it.id || it.name;
                const prev = byProd.get(key) || { name: it.name || key, units: 0, rev: 0 };
                prev.units += Number(it.qty) || 1;
                prev.rev += (Number(it.price) || 0) * (Number(it.qty) || 1);
                byProd.set(key, prev);
              });
            });
            const topSold = [...byProd.values()].sort((a, b) => b.units - a.units || b.rev - a.rev).slice(0, 6);
            return topSold.length
              ? `<div class="table-wrap"><table class="bulk-table"><thead><tr><th>Product</th><th>Units</th><th>Revenue</th></tr></thead><tbody>${topSold.map((x) => `<tr><td>${esc(x.name)}</td><td><b>${x.units}</b></td><td>${fmt(x.rev)}</td></tr>`).join('')}</tbody></table></div>`
              : '<p class="hint">Best-selling analytics appear as soon as orders are placed.</p>';
          })()}
        </div>
        <div class="panel"><h2>Recent support activity <button type="button" class="btn btn-sm" data-view="support" style="margin-left:auto">Open inbox</button></h2>
          ${supportError ? `<p class="hint">${esc(supportError)}</p>` : (supportList.length
            ? supportList.slice(0, 5).map((s) => `<div style="padding:8px 0;border-bottom:1px solid #eef0f3;display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><div><b style="font-size:13px">${esc(s.subject)}</b><br><small style="color:#667085">${esc(s.name)} · ${esc(fmtDate(s.createdAt))}</small></div><span class="sr-badge sr-st-${esc(slugCls(s.status || 'Open'))}">${esc(s.status || 'Open')}</span></div>`).join('')
            : `<p class="hint">${supportLoaded ? 'No customer support tickets yet.' : 'Loading support tickets…'}</p>`)}
        </div>
      </div>
      <div class="panel"><h2>Low stock &amp; out of stock alerts <small class="hint">Atomic Postgres stock updates</small></h2>
        <div class="rows">${[...out, ...low].slice(0, 25).map(rowHTML).join('') || '<p class="hint">All products are well stocked.</p>'}</div></div>
      <div class="panel"><h2>Quick actions</h2><div style="display:flex;gap:10px;flex-wrap:wrap">
        <button type="button" class="btn" data-view="orders">${icon('cart')} Manage orders</button>
        <button type="button" class="btn" data-view="payments">${icon('check')} Upload UPI QR &amp; payment settings</button>
        <button type="button" class="btn" data-view="products">${icon('laptop')} Manual catalog</button>
        <button type="button" class="btn" data-view="bulk">${icon('upload')} Bulk CSV / Excel / ZIP import</button>
        <button type="button" class="btn" data-view="banners">${icon('sparkles')} Banners</button>
        <button type="button" class="btn" data-view="offers">${icon('tag')} Offers &amp; Coupons</button>
        <button type="button" class="btn" data-view="customers">${icon('shield')} Customers (${dm.totalCustomers})</button>
        <button type="button" class="btn" data-view="support">${icon('wrench')} Support inbox</button>
        <button type="button" class="btn" data-view="backup">${icon('database')} Export backup</button></div></div>`;

    if (!ordersLoaded) ensureOrdersLoaded().then(() => { if (view === 'dashboard') renderDash(m); });
    if (!supportLoaded) ensureSupportLoaded().then(() => { if (view === 'dashboard') renderDash(m); });
    if (!dashMetricsLoaded) ensureDashMetricsLoaded().then(() => { if (view === 'dashboard') renderDash(m); });
  }

  /* ---------- Manual Products & Stock (with SKU, filters & pagination) ---------- */
  function rowHTML(p) {
    const s = stockInfo(p.stock);
    const cat = D.categories.find((c) => c.id === p.category);
    const thumb = safeImg((p.images || [])[0] || 'favicon.svg');
    return `<div class="row" data-id="${esc(p.id)}">
      <img src="${esc(thumb)}" alt="" loading="lazy">
      <div>
        <b>${esc(p.name)}${p.active === false ? '<span class="badge-inactive">HIDDEN</span>' : ''}${p.sku ? `<span class="sku-chip">SKU: ${esc(p.sku)}</span>` : ''}</b>
        <small>${esc(p.brand || 'Unbranded')} · ${esc(cat ? cat.name : p.category)} · ${fmt(p.price)} <s style="color:var(--dim)">${p.mrp > p.price ? fmt(p.mrp) : ''}</s> ${disc(p.mrp, p.price) ? `<span style="color:var(--ok)">-${disc(p.mrp, p.price)}%</span>` : ''}</small>
        <div class="tags">${(p.tags || []).map((t) => `<span class="badge ${esc(t)}">${t === 'hot' ? 'Hot deal' : esc(t)}</span>`).join('')}</div>
      </div>
      <div class="stepper">
        <button type="button" data-st="-1" aria-label="Stock minus one">${icon('minus')}</button>
        <input data-stset value="${p.stock}" inputmode="numeric" aria-label="Stock for ${esc(p.name)}">
        <button type="button" data-st="1" aria-label="Stock plus one">${icon('plus')}</button>
        <span class="stock ${s.cls}">${s.text}</span>
      </div>
      <div class="row-actions">
        <button type="button" class="btn btn-sm" data-edit>Edit</button>
        <button type="button" class="btn btn-sm" data-toggle-active="${esc(p.id)}" title="${p.active === false ? 'Show on storefront' : 'Archive / hide from storefront'}">${p.active === false ? 'Restore' : 'Archive'}</button>
        <button type="button" class="btn btn-sm btn-danger" data-del aria-label="Delete ${esc(p.name)}">Delete</button>
      </div>
    </div>`;
  }

  function filteredProducts() {
    const q = pq.trim().toLowerCase();
    return (D.products || []).filter((p) => {
      if (pcat !== 'all' && p.category !== pcat) return false;
      if (pbrand !== 'all' && (p.brand || '') !== pbrand) return false;
      if (pstock === 'in' && p.stock <= 0) return false;
      if (pstock === 'low' && !(p.stock > 0 && p.stock <= lowAt())) return false;
      if (pstock === 'out' && p.stock > 0) return false;
      if (q) {
        const hay = `${p.name} ${p.brand} ${p.sku || ''} ${p.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderProducts(m) {
    const brands = [...new Set((D.products || []).map((p) => p.brand).filter(Boolean))].sort();
    m.innerHTML = top(
      'Products & stock',
      `${D.products.length} products in Supabase. Individual edits & transactional stock updates go live immediately.`,
      `<button type="button" class="btn btn-sm" data-view="bulk">${icon('upload')} Bulk import</button>
       <button type="button" class="btn btn-sm btn-primary" data-new>${icon('plus')} Add product</button>`,
    ) + `
      <div class="filters-row">
        <label class="search">${icon('search')}<input id="pq" type="search" placeholder="Search name, brand, SKU, or ID" value="${esc(pq)}"></label>
        <select class="select" id="pcat" aria-label="Filter by category">
          <option value="all">All categories</option>
          ${D.categories.map((c) => `<option value="${esc(c.id)}" ${pcat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <select class="select" id="pbrand" aria-label="Filter by brand">
          <option value="all">All brands</option>
          ${brands.map((b) => `<option value="${esc(b)}" ${pbrand === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}
        </select>
        <select class="select" id="pstock" aria-label="Filter by stock">
          <option value="all" ${pstock === 'all' ? 'selected' : ''}>All stock</option>
          <option value="in" ${pstock === 'in' ? 'selected' : ''}>In stock</option>
          <option value="low" ${pstock === 'low' ? 'selected' : ''}>Low stock (≤${lowAt()})</option>
          <option value="out" ${pstock === 'out' ? 'selected' : ''}>Out of stock</option>
        </select>
        <select class="select" id="ppageSize" aria-label="Rows per page">
          ${[25, 50, 100].map((n) => `<option value="${n}" ${ppageSize === n ? 'selected' : ''}>${n} / page</option>`).join('')}
        </select>
      </div>
      <div class="rows" id="prodRows"></div>
      <div class="pager" id="prodPager"></div>`;

    fillRows();
    $('#pq').addEventListener('input', (e) => { pq = e.target.value; ppage = 1; fillRows(); });
    $('#pcat').addEventListener('change', (e) => { pcat = e.target.value; ppage = 1; fillRows(); });
    $('#pbrand').addEventListener('change', (e) => { pbrand = e.target.value; ppage = 1; fillRows(); });
    $('#pstock').addEventListener('change', (e) => { pstock = e.target.value; ppage = 1; fillRows(); });
    $('#ppageSize').addEventListener('change', (e) => { ppageSize = Number(e.target.value) || 25; ppage = 1; fillRows(); });
  }

  function fillRows() {
    const list = filteredProducts();
    const totalPages = Math.max(1, Math.ceil(list.length / ppageSize));
    if (ppage > totalPages) ppage = totalPages;
    const startIdx = (ppage - 1) * ppageSize;
    const pageItems = list.slice(startIdx, startIdx + ppageSize);

    const rowsEl = $('#prodRows');
    if (rowsEl) rowsEl.innerHTML = pageItems.map(rowHTML).join('') || '<p class="hint" style="padding:18px">No matching products found.</p>';

    const pagerEl = $('#prodPager');
    if (pagerEl) {
      const from = list.length ? startIdx + 1 : 0;
      const to = Math.min(list.length, startIdx + ppageSize);
      pagerEl.innerHTML = `<span>Showing <b>${from}–${to}</b> of <b>${list.length}</b> matching products</span>
        <div class="pager-btns">
          <button type="button" class="btn btn-sm" id="pgPrev" ${ppage <= 1 ? 'disabled' : ''}>← Prev</button>
          <span>Page ${ppage} / ${totalPages}</span>
          <button type="button" class="btn btn-sm" id="pgNext" ${ppage >= totalPages ? 'disabled' : ''}>Next →</button>
        </div>`;
      $('#pgPrev')?.addEventListener('click', () => { if (ppage > 1) { ppage--; fillRows(); scrollTo(0, 0); } });
      $('#pgNext')?.addEventListener('click', () => { if (ppage < totalPages) { ppage++; fillRows(); scrollTo(0, 0); } });
    }
  }

  async function changeStock(id, delta, set) {
    const row = $(`.row[data-id="${CSS.escape(id)}"]`);
    const p = D.products.find((x) => x.id === id);
    if (!p) return;
    const optimistic = set !== undefined ? Math.max(0, set) : Math.max(0, (p.stock || 0) + delta);
    if (row) {
      $('[data-stset]', row).value = optimistic;
      const s = stockInfo(optimistic);
      const el = $('.stock', row);
      el.className = 'stock ' + s.cls;
      el.textContent = s.text;
    }
    try {
      const v = set !== undefined ? await Store.setStock(id, set) : await Store.changeStock(id, delta);
      D = Store.get();
      if (row) {
        $('[data-stset]', row).value = v;
        const s = stockInfo(v);
        const el = $('.stock', row);
        el.className = 'stock ' + s.cls;
        el.textContent = s.text;
      }
      toast(`${p.name.split('(')[0].trim()}: stock ${v}`, false, true);
      if (view === 'dashboard') render();
    } catch (e) {
      handleErr(e);
      D = Store.get();
      if (Store.isAdmin()) render();
    }
  }

  document.addEventListener('click', async (e) => {
    const st = e.target.closest('[data-st]');
    if (st) { changeStock(st.closest('.row').dataset.id, Number(st.dataset.st)); return; }
    if (e.target.closest('[data-new]')) { openEditor(null); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) { openEditor(ed.closest('.row').dataset.id); return; }
    const tog = e.target.closest('[data-toggle-active]');
    if (tog) {
      const id = tog.dataset.toggleActive;
      const p = D.products.find((x) => x.id === id);
      if (!p) return;
      const nextActive = p.active === false;
      try {
        await Store.updateProduct(id, { ...p, active: nextActive }, { expectedRev: p.rev });
        D = Store.get();
        render();
        toast(nextActive ? 'Product restored to storefront' : 'Product archived (hidden from storefront)', false, true);
      } catch (err) {
        handleErr(err);
      }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      const id = del.closest('.row') ? del.closest('.row').dataset.id : del.dataset.del;
      const p = D.products.find((x) => x.id === id);
      if (!p) return;
      const ok = await confirmDialog({
        title: 'Delete product?',
        message: `Delete "${p.name}" from the live catalog?\n\nThis only removes this single product and cannot be undone.`,
        okText: 'Delete product',
        danger: true,
      });
      if (!ok) return;
      try {
        await Store.deleteProduct(id);
        D = Store.get();
        closeEditor();
        render();
        toast('Product deleted', false, true);
      } catch (err) {
        handleErr(err);
      }
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-stset]')) {
      const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
      changeStock(e.target.closest('.row').dataset.id, 0, v);
    }
  });

  /* ---------- Product Editor Modal (Individual CRUD + Optimistic Concurrency) ---------- */
  let edImgs = [];
  let edId = null;
  let edNewId = null;
  let edRev = null;

  function openEditor(id, conflictMsg = '') {
    edId = id;
    edNewId = id ? null : ('p' + Date.now().toString(36));
    const p = id
      ? D.products.find((x) => x.id === id)
      : { sku: '', name: '', brand: '', category: D.categories[0] ? D.categories[0].id : '', mrp: '', price: '', stock: 1, tags: [], specs: {}, highlights: [], desc: '', images: [], ram: '', ssd: '', rev: 0 };
    if (!p) return;
    edRev = id ? (Number.isInteger(p.rev) ? p.rev : 0) : null;
    edImgs = (p.images || []).slice();

    $('#editor').innerHTML = `
      <h2 id="edTitle">${id ? 'Edit product' : 'Add product'} <button type="button" class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></h2>
      ${conflictMsg ? `<div class="conflict-box"><span>${esc(conflictMsg)}</span><button type="button" class="btn btn-sm" id="reloadConflictBtn">Load latest version</button></div>` : ''}
      <form class="form" id="edForm">
        <label class="field full">Product name *<input name="name" required maxlength="160" value="${esc(p.name)}" placeholder="e.g. HP 15s Laptop (Ryzen 5)"></label>
        <label class="field">SKU (for bulk matching &amp; search)<input name="sku" maxlength="64" value="${esc(p.sku || '')}" placeholder="e.g. HP-15S-R5-16-512"></label>
        <label class="field">Brand<input name="brand" maxlength="80" value="${esc(p.brand || '')}" placeholder="HP, Dell, Lenovo…" list="brandOpts"></label>
        <datalist id="brandOpts">${[...new Set(D.products.map((x) => x.brand).filter(Boolean))].map((b) => `<option value="${esc(b)}">`).join('')}</datalist>
        <label class="field">Category *<select name="category">${D.categories.map((c) => `<option value="${esc(c.id)}" ${p.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field">MRP (₹) *<input name="mrp" type="number" min="0" max="10000000" inputmode="numeric" required value="${esc(p.mrp)}"></label>
        <label class="field">Selling price (₹) *<input name="price" type="number" min="0" max="10000000" inputmode="numeric" required value="${esc(p.price)}"></label>
        <label class="field">Stock (units) *<input name="stock" type="number" min="0" max="100000" inputmode="numeric" required value="${esc(p.stock)}"></label>
        <div class="toggle full" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px">
          <span>Apply discount on this product<small>Turn OFF to sell at MRP (0% off, hides discount badge on storefront)</small></span>
          <label class="switch"><input type="checkbox" name="discountEnabled" id="discToggle" ${Number(p.mrp) > Number(p.price) && Number(p.mrp) > 0 ? 'checked' : ''}><i></i><span class="sr">Apply discount</span></label>
        </div>
        <label class="field" id="discPctWrap">Discount (%)<input name="discountPct" id="discPctInput" type="number" min="0" max="90" step="1" inputmode="numeric" value="${disc(p.mrp, p.price)}" placeholder="e.g. 10"></label>
        <div class="disc-preview" id="discPrev">Discount: ${disc(p.mrp, p.price)}%</div>
        <label class="field">RAM in GB (for filters)<input name="ram" type="number" min="0" max="4096" inputmode="numeric" value="${esc(p.ram || '')}" placeholder="e.g. 16"></label>
        <label class="field">SSD in GB (for filters)<input name="ssd" type="number" min="0" max="65536" inputmode="numeric" value="${esc(p.ssd || '')}" placeholder="e.g. 512 (1 TB = 1024)"></label>
        <label class="field">Low-stock alert threshold<input name="lowStockAt" type="number" min="0" max="1000" inputmode="numeric" value="${esc(p.lowStockAt ?? '')}" placeholder="Default (${lowAt()})"></label>
        <div class="toggle full"><span>Active / visible on storefront<small>Turn off to hide this product from customers without deleting it</small></span><label class="switch"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}><i></i><span class="sr">Active</span></label></div>
        <div class="field full">Tags<div class="checks">${TAGS.map(([t, n]) => `<label class="check"><input type="checkbox" name="tag" value="${t}" ${(p.tags || []).includes(t) ? 'checked' : ''}> ${n}</label>`).join('')}</div></div>
        <label class="field full">Key highlights (comma separated)<input name="highlights" value="${esc((p.highlights || []).join(', '))}" placeholder="Ryzen 5, 16GB RAM, 512GB SSD, 15.6&quot; FHD"></label>
        <label class="field full">Full specs (one per line, "Name: value")<textarea name="specs" rows="5" placeholder="Processor: Intel Core i5-12450H&#10;RAM: 16 GB DDR5">${esc(Object.entries(p.specs || {}).map(([k, v]) => k + ': ' + v).join('\n'))}</textarea></label>
        <label class="field full">Description<textarea name="desc" rows="2" maxlength="2000">${esc(p.desc || '')}</textarea></label>
        <div class="field full">Photos (<span id="imgCount">0</span> / 10) <span class="hint">First photo is main. Upload JPEG/PNG/WebP (max 2 MB, Supabase Storage) or paste a safe https:// image link.</span>
          <div class="img-list" id="imgList"></div>
          <div class="img-add"><button type="button" class="btn btn-sm" id="upBtn">${icon('plus')} Upload photos</button><input type="url" id="imgUrl" placeholder="https://… image link"><button type="button" class="btn btn-sm" id="addUrl">Add link</button></div>
        </div>
        <div class="sticky-save full">${id ? `<button type="button" class="btn btn-danger" data-del="${esc(id)}">Delete</button>` : ''}<button type="button" class="btn" data-edclose>Cancel</button><button type="submit" class="btn btn-primary" id="edSaveBtn">${icon('check')} Save product</button></div>
      </form>`;

    renderImgs();
    $('#editorModal').classList.add('open');
    document.body.style.overflow = 'hidden';

    $('#reloadConflictBtn')?.addEventListener('click', async () => {
      D = await Store.refresh('conflict-reload');
      openEditor(edId);
      toast('Loaded latest version from Supabase', false, true);
    });

    const f = $('#edForm');
    const discToggle = $('#discToggle');
    const discPctIn = $('#discPctInput');
    const discPctWrap = $('#discPctWrap');
    const discPrev = $('#discPrev');
    let syncingDisc = false;

    const renderDiscPreview = () => {
      const mrp = Math.max(0, Math.round(Number(f.mrp.value) || 0));
      const price = Math.max(0, Math.round(Number(f.price.value) || 0));
      const on = Boolean(discToggle?.checked);
      if (discPctIn) discPctIn.disabled = !on;
      if (discPctWrap) discPctWrap.style.opacity = on ? '1' : '0.55';
      if (!discPrev) return;
      if (!on || mrp <= 0 || price >= mrp) {
        discPrev.textContent = mrp > 0 ? `Discount OFF · Selling at MRP ₹${mrp.toLocaleString('en-IN')}` : 'Discount: 0%';
        return;
      }
      const saveAmt = mrp - price;
      const pct = disc(mrp, price);
      discPrev.textContent = `MRP ₹${mrp.toLocaleString('en-IN')} → Save ₹${saveAmt.toLocaleString('en-IN')} (${pct}% OFF) → Final ₹${price.toLocaleString('en-IN')}`;
    };

    const applyPctToPrice = () => {
      if (syncingDisc) return;
      syncingDisc = true;
      const mrp = Math.max(0, Math.round(Number(f.mrp.value) || 0));
      const rawPct = Math.max(0, Math.min(90, Math.round(Number(discPctIn?.value) || 0)));
      if (discPctIn && String(discPctIn.value) !== '' && Number(discPctIn.value) !== rawPct) {
        discPctIn.value = String(rawPct);
      }
      if (discToggle?.checked && mrp > 0) {
        f.price.value = String(Math.max(1, Math.round(mrp * (1 - rawPct / 100))));
      } else if (!discToggle?.checked && mrp > 0) {
        f.price.value = String(mrp);
      }
      renderDiscPreview();
      syncingDisc = false;
    };

    discToggle?.addEventListener('change', () => {
      const mrp = Math.max(0, Math.round(Number(f.mrp.value) || 0));
      if (!discToggle.checked) {
        if (mrp > 0) f.price.value = String(mrp);
        if (discPctIn) discPctIn.value = '0';
      } else if (discPctIn && (Number(discPctIn.value) || 0) === 0) {
        discPctIn.value = '10';
        applyPctToPrice();
        return;
      }
      renderDiscPreview();
    });

    discPctIn?.addEventListener('input', applyPctToPrice);
    f.mrp.addEventListener('input', () => {
      if (discToggle?.checked) applyPctToPrice();
      else {
        const mrp = Math.max(0, Math.round(Number(f.mrp.value) || 0));
        if (mrp > 0) f.price.value = String(mrp);
        renderDiscPreview();
      }
    });
    f.price.addEventListener('input', () => {
      if (syncingDisc) return;
      syncingDisc = true;
      const mrp = Math.max(0, Math.round(Number(f.mrp.value) || 0));
      const price = Math.max(0, Math.round(Number(f.price.value) || 0));
      const pct = disc(mrp, price);
      if (discToggle) discToggle.checked = mrp > 0 && price < mrp && pct > 0;
      if (discPctIn) discPctIn.value = String(Math.min(90, pct));
      renderDiscPreview();
      syncingDisc = false;
    });
    renderDiscPreview();

    $('#upBtn').addEventListener('click', () => {
      if (edImgs.length >= 10) { toast('Maximum 10 photos per product reached.', true); return; }
      $('#imgFile').click();
    });

    $('#addUrl').addEventListener('click', () => {
      if (edImgs.length >= 10) { toast('Maximum 10 photos per product reached.', true); return; }
      const u = $('#imgUrl').value.trim();
      const iv = window.YidaImageValidation;
      const check = iv ? iv.validateImageUrl(u, { allowRelative: false }) : { ok: /^https:\/\/[^\s<>"'`]+$/.test(u), url: u, error: 'Paste a safe https:// image link.' };
      if (!check.ok) { toast(check.error, true); return; }
      if (edImgs.includes(check.url)) { toast('This photo link is already added.', true); return; }
      edImgs.push(check.url);
      $('#imgUrl').value = '';
      renderImgs();
    });

    f.addEventListener('submit', saveEditor);
    setTimeout(() => f.name.focus(), 60);
  }

  function renderImgs() {
    const countEl = $('#imgCount');
    if (countEl) countEl.textContent = String(edImgs.length);
    const atLimit = edImgs.length >= 10;
    const upBtn = $('#upBtn'); if (upBtn) upBtn.disabled = atLimit;
    const addBtn = $('#addUrl'); if (addBtn) addBtn.disabled = atLimit;
    const listEl = $('#imgList');
    if (!listEl) return;
    listEl.innerHTML = edImgs.map((u, i) => `
      <div class="img-item">${i === 0 ? '<span class="first">MAIN</span>' : ''}<img src="${esc(safeImg(u))}" alt="">
        <div class="acts">${i > 0 ? `<button type="button" data-imgmain="${i}">Make main</button>` : '<span></span>'}<button type="button" data-imgdel="${i}">Remove</button></div>
      </div>`).join('') || '<p class="hint">No photos yet.</p>';
  }

  document.addEventListener('click', (e) => {
    const mn = e.target.closest('[data-imgmain]');
    if (mn) { const i = Number(mn.dataset.imgmain); edImgs.unshift(edImgs.splice(i, 1)[0]); renderImgs(); }
    const dl = e.target.closest('[data-imgdel]');
    if (dl) { edImgs.splice(Number(dl.dataset.imgdel), 1); renderImgs(); }
    if (e.target.closest('[data-edclose]') || e.target.id === 'editorModal') closeEditor();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#confirmModal').hidden) closeConfirm(false);
      else if ($('#editorModal').classList.contains('open')) closeEditor();
    }
  });

  function closeEditor() {
    $('#editorModal').classList.remove('open');
    document.body.style.overflow = '';
  }

  function compressToBlob(file, mime = 'image/jpeg', max = 1400, q = 0.85) {
    return new Promise((res, rej) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        const sc = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc));
        c.height = Math.max(1, Math.round(img.height * sc));
        const x = c.getContext('2d');
        if (mime === 'image/jpeg') { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); }
        x.drawImage(img, 0, 0, c.width, c.height);
        const outMime = (mime === 'image/png' || mime === 'image/webp') ? mime : 'image/jpeg';
        c.toBlob((blob) => {
          if (!blob) { rej(new Error('Could not process image file.')); return; }
          if (blob.size > 2 * 1024 * 1024 && outMime === 'image/png') {
            c.toBlob((jb) => (jb ? res(jb) : rej(new Error('Image exceeds 2 MB limit.'))), 'image/jpeg', 0.82);
            return;
          }
          res(blob);
        }, outMime, q);
      };
      img.onerror = () => { URL.revokeObjectURL(objUrl); rej(new Error('File could not be decoded as an image.')); };
      img.src = objUrl;
    });
  }

  $('#imgFile').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    const iv = window.YidaImageValidation;
    for (const f of files) {
      if (edImgs.length >= 10) { toast('Maximum 10 photos per product reached.', true); break; }
      try {
        if (iv) {
          const check = await iv.validateImageFile(f);
          if (!check.ok) { toast(check.error, true); continue; }
        }
        toast('Uploading photo to Supabase Storage…');
        const blob = await compressToBlob(f, f.type);
        if (iv) {
          const blobCheck = await iv.validateImageFile(blob);
          if (!blobCheck.ok) { toast(blobCheck.error, true); continue; }
        }
        const url = await Store.uploadImage(blob, edId || edNewId || ('p' + Date.now().toString(36)));
        edImgs.push(url);
        renderImgs();
        toast('Photo uploaded permanently', false, true);
      } catch (err) {
        handleErr(err);
      }
    }
  });

  async function saveEditor(e) {
    e.preventDefault();
    if (busy) return;
    const f = e.target;
    const mrp = Math.round(Number(f.mrp.value) || 0);
    const price = Math.round(Number(f.price.value) || 0);
    if (price > mrp) {
      const ok = await confirmDialog({
        title: 'Selling price exceeds MRP',
        message: `Selling price (${fmt(price)}) is higher than MRP (${fmt(mrp)}). Save anyway?`,
        okText: 'Save anyway',
      });
      if (!ok) return;
    }

    const iv = window.YidaImageValidation;
    const cleanImgs = iv ? iv.sanitizeImageList(edImgs, { allowRelative: true }) : edImgs.slice(0, 10);
    const specs = {};
    const engRef = window.YidaBulkImport;
    f.specs.value.split('\n').forEach((l) => {
      const i = l.indexOf(':');
      if (i > 0) {
        const k = l.slice(0, i).trim();
        const v = l.slice(i + 1).trim();
        if (k && v && !(engRef && engRef.isUnsafeObjectKey(k))) specs[k] = v;
      }
    });

    const prod = {
      id: edId || edNewId || ('p' + Date.now().toString(36)),
      sku: (f.sku.value || '').trim(),
      name: f.name.value.trim(),
      brand: f.brand.value.trim(),
      category: f.category.value,
      mrp,
      price,
      stock: Math.max(0, Math.floor(Number(f.stock.value) || 0)),
      tags: $$('input[name=tag]:checked', f).map((x) => x.value),
      highlights: f.highlights.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 15),
      specs,
      desc: f.desc.value.trim(),
      ram: f.ram.value ? Math.floor(Number(f.ram.value)) : null,
      ssd: f.ssd.value ? Math.floor(Number(f.ssd.value)) : null,
      lowStockAt: f.lowStockAt && f.lowStockAt.value !== '' ? Math.max(0, Math.floor(Number(f.lowStockAt.value) || 0)) : null,
      active: f.active ? f.active.checked : true,
      images: cleanImgs,
    };

    busy = true;
    const saveBtn = $('#edSaveBtn');
    if (saveBtn) saveBtn.disabled = true;
    try {
      if (edId) {
        await Store.updateProduct(edId, prod, { expectedRev: edRev });
        toast('Product updated live', false, true);
      } else {
        await Store.createProduct(prod);
        toast('Product added live', false, true);
      }
      D = Store.get();
      closeEditor();
      render();
    } catch (err) {
      if (err && err.code === 'CONFLICT') {
        if (err.liveProduct) {
          const idx = D.products.findIndex((x) => x.id === edId);
          if (idx >= 0) D.products[idx] = err.liveProduct;
        }
        openEditor(edId, err.message);
      } else {
        handleErr(err);
      }
    } finally {
      busy = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  /* ---------- Bulk Catalog Import Workbench (CSV / Excel .xlsx/.xls / ZIP) ---------- */
  function recomputeBulkPreview() {
    const eng = window.YidaBulkImport;
    if (!eng || !bulk.rawRows.length) { bulk.preview = null; return; }
    const res = eng.buildImportPreview({
      rawRows: bulk.rawRows,
      mapping: bulk.mapping,
      existingProducts: D.products || [],
      existingCategories: D.categories || [],
      zipImages: bulk.zipImages,
      overrides: bulk.overrides,
    });
    // Preserve admin's manual row selection toggles
    res.rows.forEach((r) => {
      if (r.status === 'invalid' || r.status === 'duplicate') {
        r.selected = false;
      } else if (bulk.selectedMap[r.rowNumber] !== undefined) {
        r.selected = Boolean(bulk.selectedMap[r.rowNumber]);
      } else {
        bulk.selectedMap[r.rowNumber] = r.selected;
      }
    });
    res.summary.selectedCount = res.rows.filter((r) => r.selected).length;
    bulk.preview = res;
  }

  async function handleBulkFile(file) {
    const eng = window.YidaBulkImport;
    if (!eng) { toast('Bulk import engine is still loading. Please retry.', true); return; }
    const name = file.name || 'catalog.csv';
    const lower = name.toLowerCase();

    try {
      const metaCheck = eng.validateBulkUploadFile({ name, size: file.size, type: file.type });
      if (!metaCheck.ok) {
        throw new Error(metaCheck.error);
      }

      const buf = new Uint8Array(await file.arrayBuffer());
      const byteCheck = eng.validateBulkUploadFile({ name, size: buf.byteLength, type: file.type }, buf);
      if (!byteCheck.ok) {
        throw new Error(byteCheck.error);
      }

      bulk = emptyBulk();
      bulk.fileName = name;
      bulk.rawBytes = buf;
      bulk.format = byteCheck.format;

      if (byteCheck.format === 'csv') {
        const parsed = eng.parseCsvText(new TextDecoder('utf-8').decode(buf));
        bulk.headers = parsed.headers;
        bulk.rawRows = parsed.rows;
      } else if (byteCheck.format === 'xlsx' || byteCheck.format === 'xls') {
        if (!window.XLSX) throw new Error('Excel parser did not load. Refresh the page and try again.');
        bulk.sheetBytes = buf;
        const parsed = eng.parseExcelBuffer(buf, window.XLSX);
        bulk.sheetNames = parsed.sheetNames;
        bulk.activeSheet = parsed.activeSheet;
        bulk.headers = parsed.headers;
        bulk.rawRows = parsed.rows;
      } else if (byteCheck.format === 'zip') {
        const fflateMod = await import('./vendor/fflate.browser.js');
        const extracted = eng.extractZipCatalog(buf, { unzipSync: fflateMod.unzipSync, XLSX: window.XLSX });
        bulk.sheetBytes = extracted.sheetBytes || null;
        bulk.sheetNames = extracted.sheetNames || [];
        bulk.activeSheet = extracted.activeSheet || null;
        bulk.headers = extracted.headers;
        bulk.rawRows = extracted.rows;
        bulk.zipImages = extracted.zipImages;
        bulk.rejectedFiles = extracted.rejectedFiles || [];
      } else {
        throw new Error('Unsupported file type. Upload a .csv, .xlsx, .xls, or .zip file.');
      }

      if (!bulk.rawRows.length) {
        throw new Error('The uploaded file contains no product rows.');
      }

      bulk.mapping = eng.autoMapColumns(bulk.headers);
      recomputeBulkPreview();
      toast(`Loaded ${bulk.rawRows.length} row(s) from ${name}`, false, true);
      render();
    } catch (err) {
      bulk = emptyBulk();
      toast(err.message || 'Could not parse uploaded file.', true);
      render();
    }
  }

  $('#bulkFile').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) handleBulkFile(f);
  });

  function downloadSampleCsv() {
    const catId = D.categories[0]?.id || 'laptops';
    const csv = [
      'SKU,Name,Brand,Category,Price,MRP,Stock,Description,RAM,SSD,Highlights,Images',
      `YIDA-SAMPLE-01,"HP 15s Laptop (Ryzen 5 16GB/512GB)",HP,${catId},45990,54990,4,"Everyday thin laptop with SSD",16,512,"Ryzen 5, 16GB RAM, 512GB SSD",`,
      `YIDA-SAMPLE-02,"Dell Inspiron 15 (Core i5 16GB/512GB)",Dell,${catId},49990,59990,3,"Office & study laptop with FHD display",16,512,"Core i5, 16GB RAM, 512GB SSD",`,
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'yida-catalog-template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function openBulkRowEditor(rowNumber) {
    const row = bulk.preview?.rows.find((r) => r.rowNumber === rowNumber);
    if (!row) return;
    const m = row.mapped;
    $('#editor').innerHTML = `
      <h2 id="edTitle">Edit import row #${rowNumber} <button type="button" class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></h2>
      <form class="form" id="bulkRowForm">
        <label class="field">SKU<input name="sku" value="${esc(m.sku)}"></label>
        <label class="field">Product ID<input name="id" value="${esc(m.id)}"></label>
        <label class="field full">Product Name<input name="name" value="${esc(m.name)}"></label>
        <label class="field">Brand<input name="brand" value="${esc(m.brand)}"></label>
        <label class="field">Category<select name="category">
          <option value="">— Keep existing (for updates) —</option>
          ${D.categories.map((c) => `<option value="${esc(c.id)}" ${(row.incoming.category === c.id || m.category.toLowerCase() === c.name.toLowerCase()) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select></label>
        <label class="field">Selling Price (₹)<input name="price" type="number" min="0" value="${esc(m.price)}"></label>
        <label class="field">MRP (₹)<input name="mrp" type="number" min="0" value="${esc(m.mrp)}"></label>
        <label class="field">Stock<input name="stock" type="number" min="0" value="${esc(m.stock)}"></label>
        <label class="field">RAM (GB)<input name="ram" type="number" min="0" value="${esc(m.ram)}"></label>
        <label class="field">SSD (GB)<input name="ssd" type="number" min="0" value="${esc(m.ssd)}"></label>
        <label class="field full">Description<textarea name="desc" rows="2">${esc(m.desc)}</textarea></label>
        <label class="field full">Images (https:// URLs or ZIP filenames, comma-separated)<input name="images" value="${esc(m.images)}"></label>
        <div class="sticky-save full">
          <button type="button" class="btn" data-edclose>Cancel</button>
          <button type="submit" class="btn btn-primary">${icon('check')} Apply row edit</button>
        </div>
      </form>`;
    $('#editorModal').classList.add('open');
    document.body.style.overflow = 'hidden';

    $('#bulkRowForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const f = ev.target;
      bulk.overrides[rowNumber] = {
        sku: f.sku.value.trim(),
        id: f.id.value.trim(),
        name: f.name.value.trim(),
        brand: f.brand.value.trim(),
        category: f.category.value,
        price: f.price.value.trim(),
        mrp: f.mrp.value.trim(),
        stock: f.stock.value.trim(),
        ram: f.ram.value.trim(),
        ssd: f.ssd.value.trim(),
        desc: f.desc.value.trim(),
        images: f.images.value.trim(),
      };
      recomputeBulkPreview();
      closeEditor();
      render();
      toast(`Row #${rowNumber} updated in preview`, false, true);
    });
  }

  async function renderBulk(m) {
    if (!importLogsLoaded && Store.isAdmin()) {
      importLogsLoaded = true;
      Store.loadImportLogs(20).then((logs) => {
        importLogs = logs;
        if (view === 'bulk') render();
      }).catch(() => {});
    }

    const eng = window.YidaBulkImport;
    const fields = eng ? eng.CATALOG_FIELDS : [];
    const prev = bulk.preview;
    const sum = prev?.summary;

    const visibleRows = prev
      ? prev.rows.filter((r) => {
          if (bulk.filter === 'all') return true;
          if (bulk.filter === 'missing') return r.missingImage;
          if (bulk.filter === 'selected') return r.selected;
          return r.status === bulk.filter;
        })
      : [];

    m.innerHTML = top(
      'Bulk Catalog Import',
      'Import or update products from CSV, Excel (.xlsx/.xls), or ZIP (sheet + product images) into the same live Supabase catalog.',
      `<button type="button" class="btn btn-sm" id="dlSampleBtn">${icon('database')} Sample CSV</button>
       ${bulk.fileName ? `<button type="button" class="btn btn-sm" id="clearBulkBtn">Start over</button>` : ''}`,
    ) + `
      <div class="safe-note">
        <b>Non-destructive guarantee:</b> Existing products are matched by SKU or Product ID. Blank cells NEVER overwrite existing product fields, missing products are NEVER auto-deleted, and original <code>createdAt</code> timestamps are preserved.
      </div>

      <div class="panel">
        <div class="dropzone" id="bulkDrop" tabindex="0" role="button" aria-label="Upload CSV, Excel, or ZIP file">
          ${icon('upload')}
          <h3>${bulk.fileName ? `Loaded: ${esc(bulk.fileName)}` : 'Drop CSV, Excel (.xlsx/.xls), or ZIP archive here'}</h3>
          <p>${bulk.fileName
            ? `${bulk.rawRows.length} rows parsed · ${bulk.zipImages.size} valid image(s) extracted from ZIP`
            : 'ZIP files may contain a .csv/.xlsx catalog sheet plus JPEG/PNG/WebP product images named by filename or SKU.'}</p>
          <button type="button" class="btn btn-primary" id="pickBulkBtn">${icon('upload')} ${bulk.fileName ? 'Choose another file' : 'Select file'}</button>
        </div>
        ${bulk.rejectedFiles.length ? `<div class="hint" style="margin-top:10px;color:#9a5800">Ignored ${bulk.rejectedFiles.length} unsupported/unsafe file(s) in ZIP: ${esc(bulk.rejectedFiles.slice(0, 5).map((x) => `${x.name} (${x.reason})`).join('; '))}</div>` : ''}
      </div>

      ${bulk.fileName && bulk.headers.length ? `
        <div class="panel">
          <h2>Column mapping ${bulk.sheetNames.length > 1 ? `<select class="select" id="sheetSelect" style="height:36px">${bulk.sheetNames.map((s) => `<option value="${esc(s)}" ${s === bulk.activeSheet ? 'selected' : ''}>Sheet: ${esc(s)}</option>`).join('')}</select>` : ''}</h2>
          <p class="hint">Map each file column to a YIDA catalog field. Unmapped columns are safely ignored.</p>
          <div class="map-grid">
            ${bulk.headers.map((h) => `
              <div class="map-item">
                <label title="${esc(h)}">${esc(h)}</label>
                <select data-mapcol="${esc(h)}">
                  ${fields.map((f) => `<option value="${esc(f.key)}" ${bulk.mapping[h] === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
                </select>
              </div>`).join('')}
          </div>
        </div>` : ''}

      ${prev ? `
        <div class="panel">
          <h2>Preview &amp; validation
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" id="selValidBtn">Select all valid</button>
              <button type="button" class="btn btn-sm" id="selNoneBtn">Deselect all</button>
              <button type="button" class="btn btn-primary" id="runImportBtn" ${(bulk.running || sum.selectedCount === 0) ? 'disabled' : ''}>${icon('check')} Import ${sum.selectedCount} selected</button>
            </div>
          </h2>

          <div class="bulk-kpis">
            <button type="button" class="kpi-btn${bulk.filter === 'all' ? ' active' : ''}" data-bflt="all">All <b>${sum.total}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'new' ? ' active' : ''}" data-bflt="new">New <b>${sum.newCount}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'update' ? ' active' : ''}" data-bflt="update">Updated <b>${sum.updateCount}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'duplicate' ? ' active' : ''}" data-bflt="duplicate">Duplicate <b>${sum.duplicateCount}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'invalid' ? ' active' : ''}" data-bflt="invalid">Invalid <b>${sum.invalidCount}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'missing' ? ' active' : ''}" data-bflt="missing">Missing image <b>${sum.missingImageCount}</b></button>
            <button type="button" class="kpi-btn${bulk.filter === 'selected' ? ' active' : ''}" data-bflt="selected">Selected <b>${sum.selectedCount}</b></button>
          </div>

          ${bulk.progress ? `
            <div class="prog-wrap">
              <b>${esc(bulk.progress.detail || 'Importing…')}</b>
              <div class="prog-bar"><i style="width:${Math.min(100, Math.round((bulk.progress.done / Math.max(1, bulk.progress.total)) * 100))}%"></i></div>
              <small class="hint">${bulk.progress.done} / ${bulk.progress.total} (${esc(bulk.progress.phase)})</small>
            </div>` : ''}

          ${bulk.lastResult ? `
            <div class="safe-note" style="margin-top:10px">
              <b>Last import finished (${esc(bulk.lastResult.batchId)}):</b>
              Created ${bulk.lastResult.createdCount}, Updated ${bulk.lastResult.updatedCount}, Skipped ${bulk.lastResult.skippedCount}, Failed ${bulk.lastResult.failedCount}, Images uploaded ${bulk.lastResult.imagesUploaded}.
              ${bulk.lastResult.failedRowNumbers && bulk.lastResult.failedRowNumbers.length ? `<div style="margin-top:8px"><button type="button" class="btn btn-sm btn-primary" id="retryFailedBtn">Select ${bulk.lastResult.failedRowNumbers.length} failed row(s) for safe retry</button></div>` : ''}
              ${bulk.lastResult.errors.length ? `<ul class="msg-list">${bulk.lastResult.errors.slice(0, 10).map((er) => `<li>${esc(er)}</li>`).join('')}</ul>` : ''}
            </div>` : ''}

          <div class="table-wrap">
            <table class="bulk-table">
              <thead>
                <tr>
                  <th>Use</th>
                  <th>Row</th>
                  <th>Status</th>
                  <th>SKU / ID</th>
                  <th>Product</th>
                  <th>Category</th>
                  <th>Price / MRP</th>
                  <th>Stock</th>
                  <th>Images</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${visibleRows.slice(0, 200).map((r) => {
                  const p = r.previewProduct;
                  const canSelect = r.status === 'new' || r.status === 'update';
                  const rowCls = r.status === 'invalid' ? 'row-invalid' : (r.status === 'duplicate' ? 'row-dup' : '');
                  return `<tr class="${rowCls}">
                    <td><input type="checkbox" data-bsel="${r.rowNumber}" ${r.selected ? 'checked' : ''} ${canSelect ? '' : 'disabled'}></td>
                    <td>#${r.rowNumber}</td>
                    <td>
                      <span class="st-pill st-${esc(r.status)}">${esc(r.status)}</span>
                      ${r.missingImage ? '<div class="st-pill st-warn">No image</div>' : ''}
                    </td>
                    <td><b>${esc(p.sku || '—')}</b><br><span class="hint">${esc(p.id)}</span></td>
                    <td>
                      <b>${esc(p.name || '—')}</b><br><span class="hint">${esc(p.brand || '')}</span>
                      ${r.errors.length ? `<ul class="msg-list">${r.errors.map((er) => `<li>${esc(er)}</li>`).join('')}</ul>` : ''}
                      ${r.warnings.length ? `<ul class="warn-list">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
                    </td>
                    <td>${esc(p.category || '—')}</td>
                    <td>${fmt(p.price)}<br><span class="hint">MRP ${fmt(p.mrp)}</span></td>
                    <td>${p.stock}</td>
                    <td>${p.images.length} URL${r.matchedZipImages.length ? ` + <b>${r.matchedZipImages.length} ZIP</b>` : ''}</td>
                    <td><button type="button" class="btn btn-sm" data-bedit="${r.rowNumber}">Edit</button></td>
                  </tr>`;
                }).join('') || '<tr><td colspan="10" style="text-align:center;padding:18px;color:var(--muted)">No rows in this filter.</td></tr>'}
              </tbody>
            </table>
          </div>
          ${visibleRows.length > 200 ? `<p class="hint" style="margin-top:8px">Showing first 200 of ${visibleRows.length} rows in preview. All selected rows will be imported.</p>` : ''}
        </div>` : ''}

      <div class="panel">
        <h2>Import history <small class="hint">Immutable audit trail stored in Supabase <code>import_logs</code></small></h2>
        <div class="table-wrap">
          <table class="bulk-table" style="min-width:640px">
            <thead>
              <tr><th>Date</th><th>File</th><th>Format</th><th>Created</th><th>Updated</th><th>Skipped</th><th>Failed</th><th>Images</th><th>Admin</th></tr>
            </thead>
            <tbody>
              ${importLogs.map((l) => `<tr>
                <td>${esc(new Date(l.createdAt).toLocaleString('en-IN'))}</td>
                <td><b>${esc(l.fileName)}</b></td>
                <td>${esc(l.format.toUpperCase())}</td>
                <td>${l.createdCount}</td>
                <td>${l.updatedCount}</td>
                <td>${l.skippedCount}</td>
                <td>${l.failedCount}</td>
                <td>${l.imagesUploaded}</td>
                <td>${esc(l.adminEmail)}</td>
              </tr>`).join('') || '<tr><td colspan="9" style="text-align:center;padding:16px;color:var(--muted)">No bulk imports recorded yet.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;

    // Wire bulk UI handlers
    $('#dlSampleBtn')?.addEventListener('click', downloadSampleCsv);
    $('#clearBulkBtn')?.addEventListener('click', () => { bulk = emptyBulk(); render(); });
    $('#pickBulkBtn')?.addEventListener('click', (ev) => { ev.stopPropagation(); $('#bulkFile').click(); });

    const drop = $('#bulkDrop');
    if (drop) {
      drop.addEventListener('click', () => $('#bulkFile').click());
      drop.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); $('#bulkFile').click(); }
      });
      drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('drag'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
      drop.addEventListener('drop', (ev) => {
        ev.preventDefault();
        drop.classList.remove('drag');
        const f = ev.dataTransfer?.files?.[0];
        if (f) handleBulkFile(f);
      });
    }

    $('#retryFailedBtn')?.addEventListener('click', () => {
      const failedSet = new Set(bulk.lastResult?.failedRowNumbers || []);
      if (!failedSet.size || !bulk.preview) return;
      bulk.preview.rows.forEach((r) => {
        bulk.selectedMap[r.rowNumber] = failedSet.has(r.rowNumber);
      });
      bulk.filter = 'selected';
      recomputeBulkPreview();
      render();
      toast(`Selected ${failedSet.size} failed row(s) for safe retry.`, false, true);
    });

    $('#sheetSelect')?.addEventListener('change', (ev) => {
      const excelBytes = bulk.sheetBytes || bulk.rawBytes;
      if (!excelBytes || !window.XLSX || !window.YidaBulkImport) return;
      const parsed = window.YidaBulkImport.parseExcelBuffer(excelBytes, window.XLSX, { sheetName: ev.target.value });
      bulk.activeSheet = parsed.activeSheet;
      bulk.headers = parsed.headers;
      bulk.rawRows = parsed.rows;
      bulk.mapping = window.YidaBulkImport.autoMapColumns(bulk.headers);
      bulk.overrides = Object.create(null);
      bulk.selectedMap = Object.create(null);
      recomputeBulkPreview();
      render();
    });

    $$('[data-mapcol]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const colKey = sel.dataset.mapcol;
        if (!colKey || window.YidaBulkImport?.isUnsafeObjectKey(colKey)) return;
        bulk.mapping[colKey] = sel.value;
        recomputeBulkPreview();
        render();
      });
    });

    $$('[data-bflt]').forEach((btn) => {
      btn.addEventListener('click', () => { bulk.filter = btn.dataset.bflt; render(); });
    });

    $$('[data-bsel]').forEach((cb) => {
      cb.addEventListener('change', () => {
        bulk.selectedMap[Number(cb.dataset.bsel)] = cb.checked;
        recomputeBulkPreview();
        render();
      });
    });

    $$('[data-bedit]').forEach((btn) => {
      btn.addEventListener('click', () => openBulkRowEditor(Number(btn.dataset.bedit)));
    });

    $('#selValidBtn')?.addEventListener('click', () => {
      bulk.preview?.rows.forEach((r) => {
        if (r.status === 'new' || r.status === 'update') bulk.selectedMap[r.rowNumber] = true;
      });
      recomputeBulkPreview();
      render();
    });

    $('#selNoneBtn')?.addEventListener('click', () => {
      bulk.preview?.rows.forEach((r) => { bulk.selectedMap[r.rowNumber] = false; });
      recomputeBulkPreview();
      render();
    });

    $('#runImportBtn')?.addEventListener('click', async () => {
      if (!bulk.preview || bulk.running) return;
      const selRows = bulk.preview.rows.filter((r) => r.selected);
      const newN = selRows.filter((r) => r.status === 'new').length;
      const updN = selRows.filter((r) => r.status === 'update').length;
      const zipImgCount = selRows.reduce((a, r) => a + r.matchedZipImages.length, 0);

      const ok = await confirmDialog({
        title: 'Confirm bulk catalog import',
        message: `Import ${selRows.length} selected product(s) from "${bulk.fileName}"?\n\n• New products to create: ${newN}\n• Existing products to merge non-destructively: ${updN}\n• ZIP images to upload to Supabase Storage: ${zipImgCount}\n\nNo existing products will be deleted and blank fields will not overwrite live data.`,
        okText: `Import ${selRows.length} products`,
      });
      if (!ok) return;

      bulk.running = true;
      bulk.progress = { phase: 'starting', done: 0, total: selRows.length, detail: 'Preparing import…' };
      render();

      try {
        const result = await Store.bulkImportProducts({
          rows: bulk.preview.rows,
          fileName: bulk.fileName,
          format: bulk.format,
          onProgress: (p) => {
            bulk.progress = p;
            const bar = $('.prog-bar i');
            const label = $('.prog-wrap b');
            if (bar) bar.style.width = `${Math.min(100, Math.round((p.done / Math.max(1, p.total)) * 100))}%`;
            if (label) label.textContent = p.detail || 'Importing…';
          },
        });
        D = Store.get();
        bulk.lastResult = result;
        bulk.running = false;
        bulk.progress = null;
        importLogs = await Store.loadImportLogs(20);
        recomputeBulkPreview();
        render();
        toast(`Imported: ${result.createdCount} new, ${result.updatedCount} updated`, false, true);
      } catch (err) {
        bulk.running = false;
        bulk.progress = null;
        handleErr(err);
        render();
      }
    });
  }

  /* ---------- Categories (Individual Supabase CRUD) ---------- */
  function renderCats(m) {
    const count = (id) => D.products.filter((p) => p.category === id).length;
    m.innerHTML = top(
      'Categories',
      'Shown on the storefront and used by both Manual and Bulk Catalog management.',
      `<button type="button" class="btn btn-sm btn-primary" id="addCat">${icon('plus')} Add category</button>`,
    ) + `
      <div class="rows" id="catRows">${D.categories.map((c, i) => `
        <div class="cat-row" data-cid="${esc(c.id)}" data-i="${i}">
          <input data-k="name" value="${esc(c.name)}" aria-label="Category name" maxlength="80">
          <select data-k="icon" aria-label="Icon">${ICONS.map((n) => `<option ${c.icon === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <div class="row-actions">
            <button type="button" class="btn btn-sm" data-cup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
            <button type="button" class="btn btn-sm btn-danger" data-cdel="${esc(c.id)}">Delete <small>(${count(c.id)})</small></button>
          </div>
        </div>`).join('')}</div>
      <div class="sticky-save"><button type="button" class="btn btn-primary" id="saveCats">${icon('check')} Save category changes</button></div>`;

    $('#addCat').addEventListener('click', async () => {
      const id = 'c' + Date.now().toString(36);
      try {
        await Store.saveCategory({ id, name: 'New category', icon: 'tag', sortOrder: D.categories.length }, true);
        D = Store.get();
        renderCats(m);
        toast('Category added', false, true);
      } catch (err) {
        handleErr(err);
      }
    });

    $('#saveCats').addEventListener('click', async () => {
      const updated = $$('#catRows .cat-row').map((r, idx) => ({
        id: r.dataset.cid,
        name: $('[data-k=name]', r).value.trim() || r.dataset.cid,
        icon: $('[data-k=icon]', r).value,
        sortOrder: idx,
      }));
      try {
        await Store.saveCategoriesBatch(updated);
        D = Store.get();
        renderCats(m);
        toast('Categories saved', false, true);
      } catch (err) {
        handleErr(err);
      }
    });

    $$('[data-cup]').forEach((b) => b.addEventListener('click', async () => {
      const i = Number(b.dataset.cup);
      const list = D.categories.map((c) => ({ ...c }));
      [list[i - 1], list[i]] = [list[i], list[i - 1]];
      try {
        await Store.saveCategoriesBatch(list);
        D = Store.get();
        renderCats(m);
      } catch (err) {
        handleErr(err);
      }
    }));

    $$('[data-cdel]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.cdel;
      const c = D.categories.find((x) => x.id === id);
      if (!c) return;
      const eng = window.YidaBulkImport;
      const check = eng && typeof eng.checkCategoryDeletionSafety === 'function'
        ? eng.checkCategoryDeletionSafety(c.id, D.products || [])
        : { canDelete: count(c.id) === 0, referencingCount: count(c.id), message: '' };
      if (!check.canDelete) {
        toast(`Cannot delete "${c.name}": ${check.referencingCount} product(s) still reference it. Reassign those products first.`, true);
        return;
      }
      const ok = await confirmDialog({
        title: 'Delete category?',
        message: `Delete empty category "${c.name}"?`,
        okText: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await Store.deleteCategory(id);
        D = Store.get();
        renderCats(m);
        toast('Category deleted', false, true);
      } catch (err) {
        if (err && err.code === 'CATEGORY_IN_USE') {
          toast(err.message, true);
        } else {
          handleErr(err);
        }
      }
    }));
  }

  /* ---------- Services (Individual Supabase CRUD) ---------- */
  function renderServices(m) {
    m.innerHTML = top(
      'Services',
      'Each service gets a “Book on WhatsApp” button. Charges are optional; leave empty to hide.',
      `<button type="button" class="btn btn-sm btn-primary" id="addSvc">${icon('plus')} Add service</button>`,
    ) + `
      <div class="rows" id="svcRows">${D.services.map((s, i) => `
        <div class="svc-row" data-sid="${esc(s.id)}" data-i="${i}">
          <div class="two">
            <input data-k="name" value="${esc(s.name)}" aria-label="Service name" placeholder="Service name" maxlength="120">
            <input data-k="price" value="${esc(s.price || '')}" aria-label="Charges" placeholder="Charges (optional) e.g. From ₹299" maxlength="80">
            <select data-k="icon" aria-label="Icon">${ICONS.map((n) => `<option ${s.icon === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
            <div style="display:flex;gap:6px">
              <button type="button" class="btn btn-sm btn-primary" data-ssave="${esc(s.id)}">Save</button>
              <button type="button" class="btn btn-sm btn-danger" data-sdel="${esc(s.id)}">Delete</button>
            </div>
          </div>
          <textarea data-k="desc" rows="2" aria-label="Description" maxlength="600">${esc(s.desc)}</textarea>
        </div>`).join('')}</div>`;

    $('#addSvc').addEventListener('click', async () => {
      const id = 's' + Date.now().toString(36);
      try {
        await Store.saveService({ id, name: 'New service', desc: 'Describe the service', price: '', icon: 'wrench', sortOrder: D.services.length }, true);
        D = Store.get();
        renderServices(m);
        toast('Service added', false, true);
      } catch (err) {
        handleErr(err);
      }
    });

    $$('[data-ssave]').forEach((b) => b.addEventListener('click', async () => {
      const r = b.closest('.svc-row');
      const id = b.dataset.ssave;
      const idx = Number(r.dataset.i);
      try {
        await Store.saveService({
          id,
          name: $('[data-k=name]', r).value.trim() || 'Service',
          price: $('[data-k=price]', r).value.trim(),
          icon: $('[data-k=icon]', r).value,
          desc: $('[data-k=desc]', r).value.trim(),
          sortOrder: idx,
        }, false);
        D = Store.get();
        toast('Service saved', false, true);
      } catch (err) {
        handleErr(err);
      }
    }));

    $$('[data-sdel]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.sdel;
      const s = D.services.find((x) => x.id === id);
      const ok = await confirmDialog({
        title: 'Delete service?',
        message: `Remove service "${s ? s.name : id}" from the website?`,
        okText: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await Store.deleteService(id);
        D = Store.get();
        renderServices(m);
        toast('Service deleted', false, true);
      } catch (err) {
        handleErr(err);
      }
    }));
  }

  /* ---------- Settings ---------- */
  function renderSettings(m) {
    const s = {
      shopName: 'Yida Computers',
      shortName: 'Yida Computers',
      brandSubtitle: 'Yida · By Intus Infotech',
      firmName: 'Intus Infotech',
      gstin: '27ADEPW8378E1ZY',
      phone: '9921949444',
      servicePhone: '9607949444',
      whatsapp: '919921949444',
      whatsappCatalog: 'https://wa.me/c/919921949444',
      ...(D.settings || {}),
    };
    const F = (k, label, type = 'text', extra = '') => `<label class="field${extra}">${label}<input name="${k}" type="${type}" value="${esc(s[k] == null ? '' : s[k])}"></label>`;
    const T = (k, label) => `<label class="field full">${label}<textarea name="${k}" rows="2">${esc(s[k] || '')}</textarea></label>`;
    const SW = (k, label, sub) => `<div class="toggle full"><span>${label}<small>${sub}</small></span><label class="switch"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}><i></i><span class="sr">${label}</span></label></div>`;

    m.innerHTML = top('Business info & banner', 'Official Yida Computers details shown on the storefront.') + `
      <form class="panel form" id="setForm">
        <h2 class="full">Offer banner &amp; hero</h2>
        ${SW('offerActive', 'Show offer banner', 'The announcement strip at the top of the website')}
        ${T('offerText', 'Offer banner text')}
        ${F('heroKicker', 'Hero small line', 'text', ' full')}
        ${F('heroTitle', 'Hero headline (big text)', 'text', ' full')}
        ${T('heroSub', 'Hero sub-text')}
        <h2 class="full" style="margin-top:10px">Official business identity &amp; legal</h2>
        ${F('shopName', 'Business name')}${F('shortName', 'Short name (header)')}
        ${F('brandSubtitle', 'Brand subtitle')}${F('firmName', 'Firm name')}
        ${F('gstin', 'GSTIN (shown in business/legal sections)', 'text', ' full')}
        <div class="field full">Shop Logo (optional — uploaded directly to Supabase Storage)
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:4px">
            <input name="logoUrl" id="logoUrlInput" type="url" value="${esc(s.logoUrl || '')}" placeholder="https://... or upload logo image" style="flex:1;min-width:220px">
            <button type="button" class="btn btn-sm" id="logoUploadBtn">${icon('upload')} Upload logo</button>
            ${s.logoUrl ? `<button type="button" class="btn btn-sm" id="logoClearBtn">Clear</button>` : ''}
          </div>
          <div id="logoPrevBox" style="margin-top:8px">${s.logoUrl ? `<img src="${esc(safeImg(s.logoUrl))}" alt="Shop logo preview" style="max-height:48px;max-width:180px;object-fit:contain;border:1px solid #e0e0e0;border-radius:6px;padding:4px;background:#fff">` : '<span class="hint">No custom logo uploaded (using header text mark).</span>'}</div>
        </div>
        <h2 class="full" style="margin-top:10px">Sales, Service &amp; WhatsApp contacts</h2>
        ${F('phone', 'Sales phone number', 'tel')}${F('servicePhone', 'Service phone number', 'tel')}
        ${F('whatsapp', 'Sales WhatsApp number (country code, digits only)', 'tel')}${F('whatsappCatalog', 'Official WhatsApp Catalog URL (https://wa.me/c/...)', 'url')}
        <h2 class="full" style="margin-top:10px">Optional store details (leave blank to hide)</h2>
        ${F('address', 'Store address (optional)')}${F('mapQuery', 'Google Maps search query (optional)')}
        ${F('timing', 'Opening hours (optional)', 'text', ' full')}
        ${F('instagram', 'Official Instagram link (optional, https://)', 'url', ' full')}
        <h2 class="full" style="margin-top:10px">Stock display</h2>
        ${SW('showOutOfStock', 'Show out-of-stock products', 'Off = sold-out items are hidden from customers')}
        ${F('lowStockAt', '“Only N left!” warning when stock is at or below', 'number')}
        <div class="sticky-save full"><button class="btn btn-primary" type="submit">${icon('check')} Save business info</button></div>
      </form>`;

    const updateLogoPreview = (url) => {
      const box = $('#logoPrevBox');
      if (!box) return;
      if (!url) { box.innerHTML = '<span class="hint">No custom logo uploaded (using header text mark).</span>'; return; }
      const iv = window.YidaImageValidation;
      const check = iv ? iv.validateImageUrl(url, { allowRelative: false }) : { ok: /^https:\/\/[^\s<>"'`]+$/.test(url), url };
      if (!check.ok) { box.innerHTML = `<span class="hint">${esc(check.error || 'Enter a valid https:// logo URL.')}</span>`; return; }
      box.innerHTML = `<img src="${esc(check.url)}" alt="Shop logo preview" style="max-height:48px;max-width:180px;object-fit:contain;border:1px solid #e0e0e0;border-radius:6px;padding:4px;background:#fff">`;
    };
    $('#logoUrlInput')?.addEventListener('input', (e) => updateLogoPreview(e.target.value.trim()));
    $('#logoClearBtn')?.addEventListener('click', () => {
      if ($('#logoUrlInput')) $('#logoUrlInput').value = '';
      updateLogoPreview('');
    });
    $('#logoUploadBtn')?.addEventListener('click', () => {
      const fi = $('#logoFile');
      if (!fi) return;
      fi.onchange = async () => {
        const file = fi.files && fi.files[0];
        fi.value = '';
        if (!file) return;
        const btn = $('#logoUploadBtn');
        const old = btn.innerHTML;
        btn.disabled = true;
        btn.textContent = 'Uploading…';
        try {
          const uploaded = await Store.uploadStoreAsset(file, 'logo');
          if ($('#logoUrlInput')) $('#logoUrlInput').value = uploaded.url;
          updateLogoPreview(uploaded.url);
          toast('Logo uploaded — click "Save business info" to apply live', false, true);
        } catch (err) {
          handleErr(err);
        } finally {
          btn.disabled = false;
          btn.innerHTML = old;
        }
      };
      fi.click();
    });

    $('#setForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const next = { ...D.settings };
      ['offerText', 'heroKicker', 'heroTitle', 'heroSub', 'shopName', 'shortName', 'brandSubtitle', 'firmName', 'phone', 'servicePhone', 'whatsappCatalog', 'address', 'mapQuery', 'timing', 'instagram'].forEach((k) => {
        next[k] = f[k].value.trim();
      });
      const rawLogo = f.logoUrl ? f.logoUrl.value.trim() : '';
      if (rawLogo) {
        const iv = window.YidaImageValidation;
        const check = iv ? iv.validateImageUrl(rawLogo, { allowRelative: false }) : { ok: /^https:\/\/[^\s<>"'`]+$/.test(rawLogo), url: rawLogo, error: 'Enter a valid https:// logo URL.' };
        if (!check.ok) { toast(check.error || 'Enter a valid https:// logo URL.', true); return; }
        next.logoUrl = check.url;
      } else {
        next.logoUrl = '';
      }
      next.gstin = f.gstin.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
      next.whatsapp = f.whatsapp.value.replace(/\D/g, '');
      if (next.whatsapp.length < 11) {
        toast('Sales WhatsApp number needs the country code, e.g. 919921949444', true);
        return;
      }
      if (next.whatsappCatalog && !/^https:\/\/wa\.me\/[^\s<>"'`]+$/.test(next.whatsappCatalog)) {
        toast('Enter a valid https://wa.me/... WhatsApp Catalog URL.', true);
        return;
      }
      if (next.instagram && window.YidaImageValidation) {
        const cleanIg = window.YidaImageValidation.safeUrl(next.instagram, { allowedProtocols: ['https:', 'http:'], allowRelative: false, fallback: '' });
        if (!cleanIg) {
          toast('Enter a valid https:// Instagram link.', true);
          return;
        }
        next.instagram = cleanIg;
      }
      next.offerActive = f.offerActive.checked;
      next.showOutOfStock = f.showOutOfStock.checked;
      next.lowStockAt = Math.max(0, Math.floor(Number(f.lowStockAt.value) || 0));

      try {
        await Store.saveSettings(next);
        D = Store.get();
        toast('Business info saved live', false, true);
      } catch (err) {
        handleErr(err);
      }
    });
  }

  /* ---------- Orders Management & Manual Payment Verification ---------- */
  function filteredOrders() {
    const q = ordQ.trim().toLowerCase();
    return orders.filter((o) => {
      if (ordStatus !== 'all' && o.status !== ordStatus) return false;
      if (ordPayStatus !== 'all' && o.paymentStatus !== ordPayStatus) return false;
      if (ordDate) {
        if (istDateKey(o.createdAt) !== ordDate) return false;
      }
      if (!q) return true;
      return [o.orderId, o.customerName, o.customerEmail, o.customerPhone, o.trackingNumber].join(' ').toLowerCase().includes(q);
    });
  }

  function orderRowsHtml(list) {
    return list.map((o) => `<tr>
      <td><b class="mono">${esc(o.orderId)}</b></td>
      <td>${esc(o.customerName)}<br><small>${esc(o.customerPhone)} · ${esc(o.customerEmail)}</small></td>
      <td>${(o.items || []).reduce((a, x) => a + (Number(x.qty) || 1), 0)} item(s)</td>
      <td><b>${fmt(o.total)}</b></td>
      <td>${esc(o.deliveryMethod)}</td>
      <td>${ordBadge(o.status)}</td>
      <td>${payBadge(o.paymentStatus)}</td>
      <td>${esc(fmtDate(o.createdAt))}</td>
      <td><button type="button" class="btn btn-sm btn-primary" data-openorder="${esc(o.orderId)}">Manage</button></td>
    </tr>`).join('') || `<tr><td colspan="9" style="text-align:center;color:#667085;padding:24px">${ordersLoaded ? 'No orders match your filters.' : 'Loading orders…'}</td></tr>`;
  }

  function renderOrders(m) {
    const ec = EC();
    const orderStatuses = ec ? ec.ORDER_STATUSES : ['Pending', 'Payment Verification', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled', 'Return Requested', 'Returned', 'Refund Pending', 'Refunded'];
    const payStatuses = ec ? ec.PAYMENT_STATUSES : ['Pending', 'Submitted', 'Verified', 'Rejected', 'Refunded'];
    const list = filteredOrders();

    m.innerHTML = top(
      'Orders',
      'Review customer orders, view private UPI payment screenshots, approve/reject payments, ship, or cancel with auto stock restore.',
      `<button type="button" class="btn btn-sm" id="ordRefreshBtn">Refresh Orders</button>`,
    ) + `
      <div class="panel">
        ${ordersError ? `<div class="safe-note" style="background:#fff4e5;border-color:#f5b971;color:#7a4100">${esc(ordersError)}</div>` : ''}
        <div class="ord-filters">
          <input id="ordSearch" type="search" placeholder="Search Order ID, name, email, phone, tracking #" value="${esc(ordQ)}">
          <select id="ordStatusF"><option value="all">All Order Statuses</option>${orderStatuses.map((s) => `<option value="${esc(s)}" ${ordStatus === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          <select id="ordPayF"><option value="all">All Payment Statuses</option>${payStatuses.map((s) => `<option value="${esc(s)}" ${ordPayStatus === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          <input id="ordDateF" type="date" value="${esc(ordDate)}" aria-label="Filter by IST date">
        </div>
        <div class="table-wrap">
          <table class="bulk-table">
            <thead><tr><th>Order ID</th><th>Customer</th><th>Items</th><th>Total</th><th>Method</th><th>Order Status</th><th>Payment</th><th>Date</th><th></th></tr></thead>
            <tbody id="ordTableBody">${orderRowsHtml(list)}</tbody>
          </table>
        </div>
      </div>`;

    if (!ordersLoaded) {
      ensureOrdersLoaded().then(() => { if (view === 'orders') renderOrders(m); });
    }
    const refill = () => { const tb = $('#ordTableBody'); if (tb) tb.innerHTML = orderRowsHtml(filteredOrders()); };
    $('#ordRefreshBtn')?.addEventListener('click', async () => {
      await ensureOrdersLoaded(true);
      toast('Orders refreshed', false, true);
      renderOrders(m);
    });
    $('#ordSearch')?.addEventListener('input', (e) => { ordQ = e.target.value; refill(); });
    $('#ordStatusF')?.addEventListener('change', (e) => { ordStatus = e.target.value; refill(); });
    $('#ordPayF')?.addEventListener('change', (e) => { ordPayStatus = e.target.value; refill(); });
    $('#ordDateF')?.addEventListener('change', (e) => { ordDate = e.target.value; refill(); });
  }

  async function openOrderModal(orderId) {
    $('#editor').innerHTML = `<h2 id="edTitle">Order ${esc(orderId)} <button type="button" class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></h2><p class="hint">Loading order, payment proof, and timeline…</p>`;
    $('#editorModal').classList.add('open');
    document.body.style.overflow = 'hidden';

    let bundle;
    try {
      bundle = await Store.loadOrderBundle(orderId);
    } catch (err) {
      $('#editor').innerHTML = `<h2 id="edTitle">Order Error <button type="button" class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></h2><p class="hint">${esc(err?.message || 'Could not load order details.')}</p>`;
      return;
    }

    const o = bundle.order;
    const p = bundle.payment || { status: o.paymentStatus, utr: '', screenshotUrl: '', screenshotStatus: 'none', adminNote: '' };
    const t = bundle.tracking || { events: [] };
    const ec = EC();
    const orderStatuses = ec ? ec.ORDER_STATUSES : ['Pending', 'Payment Verification', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Out for Delivery', 'Delivered', 'Cancelled', 'Return Requested', 'Returned', 'Refund Pending', 'Refunded'];
    const allowedNext = orderStatuses.filter((s) => !ec || ec.canTransitionOrderStatus(o.status, s));
    const events = Array.isArray(t.events) ? t.events.slice().reverse() : [];
    const safeProofUrl = p.screenshotUrl ? safeImg(p.screenshotUrl) : '';
    const hasProofImg = Boolean(p.screenshotUrl && safeProofUrl && safeProofUrl !== 'favicon.svg');

    $('#editor').innerHTML = `
      <h2 id="edTitle">Order ${esc(o.orderId)} <span style="display:inline-flex;gap:8px;align-items:center"><button type="button" class="btn btn-sm" id="ordPrintBtn">Print GST Receipt</button><button type="button" class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></span></h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">${ordBadge(o.status)} ${payBadge(p.status)} <span class="badge">${esc(o.deliveryMethod)}</span>${o.stockRestored ? ' <span class="badge">Stock Restored</span>' : ''}</div>
      <div class="ord-grid">
        <div class="ord-box">
          <h3>Customer &amp; Delivery</h3>
          <p><b>${esc(o.customerName)}</b></p>
          <p>Email: ${esc(o.customerEmail)}</p>
          <p>Mobile: ${esc(o.customerPhone)}</p>
          ${o.shippingAddress ? `<p style="margin-top:6px"><b>Address:</b><br>${esc(o.shippingAddress.line1)}${o.shippingAddress.landmark ? `, ${esc(o.shippingAddress.landmark)}` : ''}<br>${esc(o.shippingAddress.city)}, ${esc(o.shippingAddress.state)} — <b>${esc(o.shippingAddress.pincode)}</b></p>` : '<p style="margin-top:6px"><b>Store Pickup</b></p>'}
          ${o.cancelReason ? `<p style="color:#b91c1c;margin-top:6px"><b>Cancel Reason:</b> ${esc(o.cancelReason)}</p>` : ''}
          ${o.returnReason ? `<p style="color:#b45309;margin-top:6px"><b>Return Reason:</b> ${esc(o.returnReason)}</p>` : ''}
        </div>
        <div class="ord-box">
          <h3>UPI Payment Verification</h3>
          <p><b>Amount:</b> ${fmt(o.total)} · <b>UPI ID:</b> ${esc(p.upiId || '-')}</p>
          <p><b>UTR / Ref:</b> <span class="mono">${esc(p.utr || 'Not submitted')}</span></p>
          <p><b>Proof Status:</b> ${esc(p.screenshotStatus || 'none')}${p.verifiedBy ? ` · Verified by ${esc(p.verifiedBy)}` : ''}</p>
          ${hasProofImg ? `<a href="${esc(safeExternalUrl(p.screenshotUrl))}" target="_blank" rel="noopener"><img src="${esc(safeProofUrl)}" alt="Payment screenshot" class="ord-proof-img"></a><div style="margin-top:6px"><a class="btn btn-sm" href="${esc(safeExternalUrl(p.screenshotUrl))}" target="_blank" rel="noopener">Open full screenshot</a></div>` : '<p class="hint">No private screenshot uploaded.</p>'}
          <label class="field" style="margin-top:8px">Verification Note<input id="payVerifyNote" value="${esc(p.adminNote || '')}" placeholder="e.g. Credited in bank statement"></label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <button type="button" class="btn btn-sm btn-primary" data-payact="Verified" ${p.status === 'Verified' || p.status === 'Refunded' ? 'disabled' : ''}>Verify Payment</button>
            <button type="button" class="btn btn-sm btn-danger" data-payact="Rejected" ${p.status === 'Verified' || p.status === 'Refunded' ? 'disabled' : ''}>Reject Payment</button>
            <button type="button" class="btn btn-sm" data-payact="Refunded" ${p.status !== 'Verified' ? 'disabled' : ''}>Mark Refunded</button>
          </div>
        </div>
      </div>

      <div class="ord-box" style="margin-bottom:14px">
        <h3>Ordered Items</h3>
        <table class="ord-items-tbl"><thead><tr><th>Product</th><th>SKU</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>
          ${(o.items || []).map((it) => `<tr><td>${esc(it.name)}</td><td>${esc(it.sku || '-')}</td><td>${it.qty}</td><td>${fmt(it.price)}</td><td><b>${fmt(it.lineTotal || it.price * it.qty)}</b></td></tr>`).join('')}
        </tbody></table>
        <p style="text-align:right;margin-top:6px">Subtotal: ${fmt(o.subtotal)}${Number(o.couponDiscount) > 0 ? ` · Coupon (${esc(o.couponCode || '')}): − ${fmt(o.couponDiscount)}` : ''} · Delivery: ${fmt(o.deliveryCharge)} · <b>Grand Total: ${fmt(o.total)}</b></p>
      </div>

      <form class="form ord-box" id="ordUpdateForm" style="margin-bottom:14px">
        <h3 class="full">Status, Shipping &amp; Internal Notes</h3>
        <label class="field">Order Status<select name="status">${allowedNext.map((s) => `<option value="${esc(s)}" ${o.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
        <label class="field">Estimated Delivery<input name="estimatedDelivery" value="${esc(o.estimatedDelivery || '')}" placeholder="e.g. 28 Dec 2026"></label>
        <label class="field">Courier Name<input name="courierName" value="${esc(o.courierName || '')}" placeholder="e.g. BlueDart / DTDC"></label>
        <label class="field">Tracking Number<input name="trackingNumber" value="${esc(o.trackingNumber || '')}" placeholder="AWB / Tracking #"></label>
        <label class="field full">Courier Tracking URL (https://)<input name="trackingUrl" type="url" value="${esc(o.trackingUrl || '')}" placeholder="https://..."></label>
        <label class="field full">Cancel Reason (if setting Cancelled)<input name="cancelReason" value="${esc(o.cancelReason || '')}" placeholder="Optional reason"></label>
        <label class="field full">Admin Internal Note<textarea name="adminNote" rows="2">${esc(o.adminNote || '')}</textarea></label>
        <label class="check full"><input type="checkbox" name="restoreStock" ${o.stockRestored ? 'disabled' : ''}> ${o.stockRestored ? 'Ordered item stock was already restored once.' : 'Restore ordered item stock to catalog when cancelling'}</label>
        <div class="full" style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" class="btn" data-edclose>Close</button>
          <button type="submit" class="btn btn-primary" id="ordSaveBtn">${icon('check')} Save Order Updates</button>
        </div>
      </form>

      <div class="ord-box">
        <h3>Order History Timeline</h3>
        <div class="ord-timeline">${events.map((ev) => `<div class="ord-tl-it"><b>${esc(ev.status)}</b><p>${esc(ev.note || '')}</p><small>${esc(fmtDate(ev.at))} · ${esc(ev.by || '')}</small></div>`).join('') || '<p class="hint">No history yet.</p>'}</div>
      </div>

      <div class="ord-box" style="margin-top:14px">
        <h3>Payment Audit Trail</h3>
        <div id="ordPayAuditLogs" class="ord-timeline"><p class="hint">Loading payment audit logs…</p></div>
      </div>`;

    Store.loadPaymentAuditLogs?.(o.orderId).then((logs) => {
      const box = $('#ordPayAuditLogs');
      if (!box) return;
      if (!Array.isArray(logs) || !logs.length) {
        box.innerHTML = '<p class="hint">No payment audit events recorded yet.</p>';
        return;
      }
      box.innerHTML = logs.map((l) => `<div class="ord-tl-it"><b>${esc(l.prevPay)} → ${esc(l.newPay)}</b><p>Order: ${esc(l.prevOrder)} → ${esc(l.newOrder)}${l.note ? ` · ${esc(l.note)}` : ''}</p><small>${esc(fmtDate(l.at))} · ${esc(l.actorEmail)} (${esc(l.actorRole)})</small></div>`).join('');
    }).catch(() => {
      const box = $('#ordPayAuditLogs');
      if (box) box.innerHTML = '<p class="hint">Audit logs unavailable.</p>';
    });

    $('#ordPrintBtn')?.addEventListener('click', () => {
      const s = D.settings || {};
      const w = window.open('', '_blank', 'width=820,height=900');
      if (!w) { toast('Allow pop-ups to print GST receipt.', true); return; }
      const rows = (o.items || []).map((it) => `<tr><td>${esc(it.name)}</td><td>${esc(it.sku || '-')}</td><td style="text-align:center">${Number(it.qty) || 1}</td><td style="text-align:right">${fmt(it.price)}</td><td style="text-align:right">${fmt(it.lineTotal || it.price * it.qty)}</td></tr>`).join('');
      w.document.write(`<!doctype html><html><head><title>Invoice ${esc(o.orderId)}</title><style>body{font-family:Arial,sans-serif;padding:28px;color:#111;max-width:780px;margin:0 auto}h1{margin:0;font-size:22px}.top{display:flex;justify-content:space-between;border-bottom:2px solid #000;padding-bottom:12px;margin-bottom:18px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #ddd;padding:8px;font-size:13px}th{background:#f5f6f8;text-align:left}.tot{text-align:right;font-size:14px;line-height:1.7}.print-btn{margin-top:20px;padding:10px 16px;background:#2874f0;color:#fff;border:0;border-radius:6px;cursor:pointer}@media print{.print-btn{display:none}}</style></head><body>
        <div class="top"><div><h1>${esc(s.shopName || 'Yida Computers')}</h1><div>${esc(s.brandSubtitle || 'Yida · By Intus Infotech')}</div><div>Firm: <b>${esc(s.firmName || 'Intus Infotech')}</b> · GSTIN: <b>${esc(s.gstin || '27ADEPW8378E1ZY')}</b></div><div>Sales: ${esc(s.phone || '9921949444')} · Service: ${esc(s.servicePhone || '9607949444')}</div>${s.address ? `<div>${esc(s.address)}</div>` : ''}</div><div style="text-align:right"><b>ORDER RECEIPT</b><div>Order ID: <b>${esc(o.orderId)}</b></div><div>Date: ${esc(fmtDate(o.createdAt))}</div><div>Status: ${esc(o.status)}</div><div>Payment: ${esc(p.status || o.paymentStatus)}</div>${p.utr ? `<div>UTR: <b>${esc(p.utr)}</b></div>` : ''}</div></div>
        <div><b>Customer:</b> ${esc(o.customerName)} (${esc(o.customerPhone)}) ${o.customerEmail ? `· ${esc(o.customerEmail)}` : ''}<br><b>Method:</b> ${esc(o.deliveryMethod)}${o.shippingAddress ? `<br><b>Address:</b> ${esc(o.shippingAddress.line1)}${o.shippingAddress.landmark ? `, ${esc(o.shippingAddress.landmark)}` : ''}, ${esc(o.shippingAddress.city)}, ${esc(o.shippingAddress.state)} — ${esc(o.shippingAddress.pincode)}` : ''}</div>
        <table><thead><tr><th>Product</th><th>SKU</th><th style="text-align:center">Qty</th><th style="text-align:right">Unit Price</th><th style="text-align:right">Amount</th></tr></thead><tbody>${rows}</tbody></table>
        <div class="tot">Subtotal: ${fmt(o.subtotal)}${Number(o.couponDiscount) > 0 ? `<br>Coupon (${esc(o.couponCode || '')}): − ${fmt(o.couponDiscount)}` : ''}<br>Delivery: ${Number(o.deliveryCharge) > 0 ? fmt(o.deliveryCharge) : 'Free'}<br><b style="font-size:17px">Grand Total: ${fmt(o.total)}</b></div>
        <p style="font-size:11.5px;color:#555;margin-top:24px">Computer-generated order receipt from ${esc(s.shopName || 'Yida Computers')} (${esc(s.firmName || 'Intus Infotech')}, GSTIN ${esc(s.gstin || '27ADEPW8378E1ZY')}).</p>
        <button class="print-btn" onclick="window.print()">Print / Save as PDF</button></body></html>`);
      w.document.close();
    });

    $$('[data-payact]').forEach((b) => b.addEventListener('click', async () => {
      if (b.disabled) return;
      const decision = b.dataset.payact;
      const refundMsg = decision === 'Refunded'
        ? `Confirm that you have MANUALLY refunded the UPI payment for ${o.orderId}? (No automatic bank transfer is performed.)`
        : decision === 'Refund Pending'
          ? `Mark payment for ${o.orderId} as Refund Pending (manual refund awaiting completion)?`
          : `Update payment status for ${o.orderId} to ${decision}?`;
      const ok = await confirmDialog({
        title: `Mark payment as ${decision}?`,
        message: refundMsg,
        okText: `Mark ${decision}`,
        danger: decision === 'Rejected',
      });
      if (!ok) return;
      const allBtns = $$('[data-payact]');
      allBtns.forEach((x) => { x.disabled = true; });
      try {
        await Store.adminVerifyPayment({ orderId: o.orderId, decision, adminNote: ($('#payVerifyNote')?.value || '').trim() });
        await ensureOrdersLoaded(true);
        toast(`Payment marked ${decision}`, false, true);
        openOrderModal(o.orderId);
        if (view === 'orders' || view === 'dashboard') render();
      } catch (err) {
        allBtns.forEach((x) => { x.disabled = false; });
        handleErr(err);
      }
    }));

    $('#ordUpdateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = $('#ordSaveBtn');
      btn.disabled = true;
      try {
        await Store.adminUpdateOrder({
          orderId: o.orderId,
          status: f.status.value,
          estimatedDelivery: f.estimatedDelivery.value.trim(),
          courierName: f.courierName.value.trim(),
          trackingNumber: f.trackingNumber.value.trim(),
          trackingUrl: f.trackingUrl.value.trim(),
          cancelReason: f.cancelReason.value.trim(),
          adminNote: f.adminNote.value.trim(),
          restoreStock: f.restoreStock.checked,
        });
        await ensureOrdersLoaded(true);
        D = Store.get();
        toast('Order updated live', false, true);
        openOrderModal(o.orderId);
        if (view === 'orders' || view === 'dashboard') render();
      } catch (err) {
        handleErr(err);
        btn.disabled = false;
      }
    });
  }

  document.addEventListener('click', (e) => {
    const ob = e.target.closest('[data-openorder]');
    if (ob) openOrderModal(ob.dataset.openorder);
  });

  /* ---------- Payment & UPI QR Settings (/payment_settings) ---------- */
  async function renderPaymentSettings(m) {
    if (!paymentSettings) {
      m.innerHTML = top('Payment & QR settings', 'Loading payment configuration…');
      try { paymentSettings = await Store.loadPaymentSettings(); }
      catch { paymentSettings = { enabled: false, upiId: '', payeeName: 'Yida Computers', qrImageUrl: '', qrImagePath: '', instructions: '', deliveryCharge: 0, freeDeliveryAbove: 0, pickupInstructions: '' }; }
    }
    const ps = paymentSettings;
    const qrSafe = ps.qrImageUrl ? safeImg(ps.qrImageUrl) : '';
    const hasQr = Boolean(ps.qrImageUrl && qrSafe && qrSafe !== 'favicon.svg');

    m.innerHTML = top('Payment & UPI QR settings', 'Upload your UPI QR code directly, configure payee details, delivery fee, and pickup instructions shown at checkout.') + `
      <div class="safe-note" style="background:#f0f6ff;border-color:#bfdbfe;color:#1e40af">
        <b>Supabase Private Proof Storage:</b> Customer UPI payment screenshots are stored privately in Supabase Storage (<code>payment-proofs/{uid}/{orderId}/...</code>) and can only be viewed by the order owner and verified admins via short-lived signed URLs.
      </div>
      <form class="panel form" id="paySetForm">
        <div class="toggle full"><span>Enable Online UPI Checkout<small>When enabled, customers see your UPI QR code and UTR submission form at checkout</small></span><label class="switch"><input type="checkbox" name="enabled" ${ps.enabled ? 'checked' : ''}><i></i><span class="sr">Enable UPI Checkout</span></label></div>
        <label class="field">UPI ID (VPA)<input name="upiId" value="${esc(ps.upiId || '')}" placeholder="e.g. yidacomputers@okaxis"></label>
        <label class="field">Payee Name<input name="payeeName" value="${esc(ps.payeeName || 'Yida Computers')}" placeholder="Yida Computers"></label>
        <div class="field full">UPI QR Code Image (Upload JPEG/PNG/WebP directly or paste HTTPS URL)
          <input type="hidden" name="qrImagePath" id="qrPathInput" value="${esc(ps.qrImagePath || '')}">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:4px">
            <input name="qrImageUrl" type="url" id="qrUrlInput" value="${esc(ps.qrImageUrl || '')}" placeholder="https://... or click Upload QR" style="flex:1;min-width:220px">
            <button type="button" class="btn btn-sm" id="qrUploadBtn">${icon('upload')} Upload QR image</button>
            ${ps.qrImageUrl ? `<button type="button" class="btn btn-sm" id="qrClearBtn">Clear</button>` : ''}
          </div>
        </div>
        <div class="field full">Live QR Preview<div class="qr-prev-box" id="qrPrevBox">${hasQr ? `<img src="${esc(qrSafe)}" alt="UPI QR Preview">` : 'Upload a QR image or paste a valid https:// URL above to preview'}</div></div>
        <label class="field full">Customer Payment Instructions<textarea name="instructions" rows="2" placeholder="Scan the QR, pay the exact order total, and enter your 12-digit UTR number.">${esc(ps.instructions || '')}</textarea></label>
        <label class="field">Home Delivery Charge (₹)<input name="deliveryCharge" type="number" min="0" max="50000" value="${esc(ps.deliveryCharge ?? 0)}"></label>
        <label class="field">Free Delivery Above (₹, 0 = disabled)<input name="freeDeliveryAbove" type="number" min="0" max="10000000" value="${esc(ps.freeDeliveryAbove ?? 0)}"></label>
        <label class="field">Unpaid Order Auto-Expire (minutes, 15–10080)<input name="unpaidOrderTimeoutMinutes" type="number" min="15" max="10080" value="${esc(ps.unpaidOrderTimeoutMinutes ?? 60)}"></label>
        <label class="field full">Store Pickup Instructions<textarea name="pickupInstructions" rows="2" placeholder="Pick up your order after payment verification. Call Sales 9921949444 for pickup hours.">${esc(ps.pickupInstructions || '')}</textarea></label>
        <div class="sticky-save full"><button type="submit" class="btn btn-primary" id="paySetSaveBtn">${icon('check')} Save Payment &amp; QR Settings</button></div>
      </form>`;

    const updateQrPreview = (val) => {
      const box = $('#qrPrevBox');
      if (!box) return;
      if (!val) { box.textContent = 'Upload a QR image or paste a valid https:// URL above to preview'; return; }
      const iv = window.YidaImageValidation;
      const check = iv ? iv.validateImageUrl(val, { allowRelative: false }) : { ok: /^https:\/\/[^\s<>"'`]+$/.test(val), url: val };
      if (!check.ok) { box.textContent = check.error || 'Enter a safe https:// QR image URL.'; return; }
      box.innerHTML = `<img src="${esc(check.url)}" alt="UPI QR Preview">`;
    };
    $('#qrUrlInput')?.addEventListener('input', (e) => {
      if ($('#qrPathInput')) $('#qrPathInput').value = '';
      updateQrPreview(e.target.value.trim());
    });
    $('#qrClearBtn')?.addEventListener('click', () => {
      if ($('#qrUrlInput')) $('#qrUrlInput').value = '';
      if ($('#qrPathInput')) $('#qrPathInput').value = '';
      updateQrPreview('');
    });
    $('#qrUploadBtn')?.addEventListener('click', () => {
      const fi = $('#qrFile');
      if (!fi) return;
      fi.onchange = async () => {
        const file = fi.files && fi.files[0];
        fi.value = '';
        if (!file) return;
        const btn = $('#qrUploadBtn');
        const old = btn.innerHTML;
        btn.disabled = true;
        btn.textContent = 'Uploading…';
        try {
          const uploaded = await Store.uploadStoreAsset(file, 'upi-qr');
          if ($('#qrUrlInput')) $('#qrUrlInput').value = uploaded.url;
          if ($('#qrPathInput')) $('#qrPathInput').value = uploaded.path || '';
          updateQrPreview(uploaded.url);
          toast('UPI QR uploaded — click "Save Payment & QR Settings" to apply live', false, true);
        } catch (err) {
          handleErr(err);
        } finally {
          btn.disabled = false;
          btn.innerHTML = old;
        }
      };
      fi.click();
    });

    $('#paySetForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const ec = EC();
      const upiCheck = ec ? ec.validateUpiId(f.upiId.value.trim()) : { ok: true, upiId: f.upiId.value.trim() };
      if (!upiCheck.ok) { toast(upiCheck.error, true); return; }
      const rawQr = f.qrImageUrl.value.trim();
      let cleanQr = '';
      if (rawQr) {
        const iv = window.YidaImageValidation;
        const qrCheck = iv ? iv.validateImageUrl(rawQr, { allowRelative: false }) : { ok: /^https:\/\/[^\s<>"'`]+$/.test(rawQr), url: rawQr, error: 'Enter a valid https:// image URL.' };
        if (!qrCheck.ok) { toast(qrCheck.error, true); return; }
        cleanQr = qrCheck.url;
      }
      const btn = $('#paySetSaveBtn');
      btn.disabled = true;
      try {
        paymentSettings = await Store.savePaymentSettings({
          enabled: f.enabled.checked,
          upiId: upiCheck.upiId,
          payeeName: f.payeeName.value.trim() || 'Yida Computers',
          qrImageUrl: cleanQr,
          qrImagePath: cleanQr ? (f.qrImagePath?.value.trim() || '') : '',
          instructions: f.instructions.value.trim(),
          deliveryCharge: Math.max(0, Math.round(Number(f.deliveryCharge.value) || 0)),
          freeDeliveryAbove: Math.max(0, Math.round(Number(f.freeDeliveryAbove.value) || 0)),
          unpaidOrderTimeoutMinutes: Math.max(15, Math.min(10080, Math.round(Number(f.unpaidOrderTimeoutMinutes?.value) || 60))),
          pickupInstructions: f.pickupInstructions.value.trim(),
        });
        toast('Payment & QR settings saved live', false, true);
        renderPaymentSettings(m);
      } catch (err) {
        handleErr(err);
        btn.disabled = false;
      }
    });
  }

  /* ---------- Banners CRUD ---------- */
  function renderBanners(m) {
    const list = (D.banners || []).slice().sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    m.innerHTML = top('Banners', 'Upload promotional hero banner images directly or manage hero carousel slides.') + `
      <div class="panel"><h2>Add new banner</h2>
        <form id="bnAddForm" class="adm-inline-form">
          <label class="field">Title *<input name="title" required maxlength="120" placeholder="Festive Laptop Sale"></label>
          <label class="field">Kicker / Tag<input name="kicker" maxlength="60" placeholder="LIMITED OFFER"></label>
          <label class="field full">Subtitle<input name="subtitle" maxlength="240" placeholder="Up to 25% off gaming & business laptops."></label>
          <div class="field full">Banner Image (upload directly or paste HTTPS / img/... URL)
            <input type="hidden" name="imagePath" id="bnImagePath" value="">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:4px">
              <input name="imageUrl" id="bnImageUrl" maxlength="1000" placeholder="https://... or click Upload banner" style="flex:1;min-width:220px">
              <button type="button" class="btn btn-sm" id="bnUploadBtn">${icon('upload')} Upload banner</button>
            </div>
            <div id="bnPrevBox" style="margin-top:6px"></div>
          </div>
          <label class="field">Link URL (#shop, #deals, https://...)<input name="ctaHref" maxlength="300" value="#shop"></label>
          <label class="field">Button text<input name="ctaLabel" maxlength="40" value="Shop now"></label>
          <label class="field">Background hex color<input name="bgColor" maxlength="20" value="#0f4cc4"></label>
          <label class="field">Sort order<input name="sortOrder" type="number" min="0" value="${list.length}"></label>
          <label class="field" style="flex-direction:row;align-items:center;gap:8px;padding-top:18px"><input name="active" type="checkbox" checked> Active on storefront</label>
          <div class="full"><button type="submit" class="btn btn-primary">${icon('plus')} Save banner</button></div>
        </form>
      </div>
      <div class="panel"><h2>Active &amp; saved banners (${list.length})</h2>
        <div class="adm-grid-cards">${list.map((b) => {
          const img = b.imageUrl || b.image || '';
          const href = b.ctaHref || b.href || '#shop';
          const cta = b.ctaLabel || b.cta || 'Shop now';
          return `<div class="adm-item-card">
          ${img ? `<img class="adm-bn-thumb" src="${esc(safeImg(img))}" alt="">` : `<div class="adm-bn-thumb" style="background:${esc(b.bgColor || '#0f4cc4')};display:grid;place-items:center;color:#fff;font-size:12px;font-weight:700">Hero Video Slide</div>`}
          <div class="adm-card-head"><h3>${esc(b.title)}</h3><span class="sr-badge ${b.active === false ? 'sr-st-closed' : 'sr-st-resolved'}">${b.active === false ? 'Hidden' : 'Active'}</span></div>
          <p>${esc(b.subtitle || '')}</p>
          <small style="color:#667085">CTA: ${esc(cta)} · Link: ${esc(href)} · Order: ${Number(b.sortOrder) || 0}</small>
          <div class="adm-card-acts">
            <button type="button" class="btn btn-sm" data-bntog="${esc(b.id)}">${b.active === false ? 'Activate' : 'Hide'}</button>
            <button type="button" class="btn btn-sm btn-danger" data-bndel="${esc(b.id)}">Delete</button>
          </div>
        </div>`;
        }).join('') || '<p class="hint">No custom banners yet. The storefront currently displays the default hero video slide.</p>'}</div>
      </div>`;

    const updateBnPrev = (url) => {
      const box = $('#bnPrevBox');
      if (!box) return;
      if (!url) { box.innerHTML = ''; return; }
      box.innerHTML = `<img src="${esc(safeImg(url))}" alt="Banner preview" style="max-height:90px;max-width:100%;object-fit:cover;border-radius:6px;border:1px solid #e0e0e0">`;
    };
    $('#bnImageUrl')?.addEventListener('input', (e) => {
      if ($('#bnImagePath')) $('#bnImagePath').value = '';
      updateBnPrev(e.target.value.trim());
    });
    $('#bnUploadBtn')?.addEventListener('click', () => {
      const fi = $('#bannerFile');
      if (!fi) return;
      fi.onchange = async () => {
        const file = fi.files && fi.files[0];
        fi.value = '';
        if (!file) return;
        const btn = $('#bnUploadBtn');
        const old = btn.innerHTML;
        btn.disabled = true;
        btn.textContent = 'Uploading…';
        try {
          const uploaded = await Store.uploadStoreAsset(file, 'banners');
          if ($('#bnImageUrl')) $('#bnImageUrl').value = uploaded.url;
          if ($('#bnImagePath')) $('#bnImagePath').value = uploaded.path || '';
          updateBnPrev(uploaded.url);
          toast('Banner image uploaded — click "Save banner" to publish', false, true);
        } catch (err) {
          handleErr(err);
        } finally {
          btn.disabled = false;
          btn.innerHTML = old;
        }
      };
      fi.click();
    });

    $('#bnAddForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const imageUrl = f.imageUrl.value.trim();
      try {
        await Store.saveBanner({
          title: f.title.value.trim(),
          kicker: f.kicker.value.trim(),
          subtitle: f.subtitle.value.trim(),
          imageUrl,
          imagePath: imageUrl ? (f.imagePath?.value.trim() || '') : '',
          ctaHref: f.ctaHref.value.trim() || '#shop',
          ctaLabel: f.ctaLabel.value.trim() || 'Shop now',
          bgColor: f.bgColor.value.trim() || '#0f4cc4',
          sortOrder: Number(f.sortOrder.value) || 0,
          active: f.active.checked,
        }, true);
        D = Store.get();
        renderBanners(m);
        toast('Banner saved live', false, true);
      } catch (err) { handleErr(err); }
    });
    $$('[data-bntog]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const b = (D.banners || []).find((x) => x.id === btn.dataset.bntog);
      if (!b) return;
      try {
        await Store.saveBanner({ ...b, active: b.active === false }, false);
        D = Store.get();
        renderBanners(m);
        toast('Banner status updated', false, true);
      } catch (err) { handleErr(err); }
    }));
    $$('[data-bndel]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Delete banner?', message: 'Remove this banner from Supabase?', okText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await Store.deleteBanner(btn.dataset.bndel);
        D = Store.get();
        renderBanners(m);
        toast('Banner deleted', false, true);
      } catch (err) { handleErr(err); }
    }));
  }

  /* ---------- Offers CRUD ---------- */
  function renderOffers(m) {
    const list = (D.offers || []).slice().sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    m.innerHTML = top('Offers & campaigns', 'Create and manage promotional offers displayed on the homepage.') + `
      <div class="panel"><h2>Add new offer</h2>
        <form id="ofAddForm" class="adm-inline-form">
          <label class="field">Title *<input name="title" required maxlength="120" placeholder="Student Laptop Discount"></label>
          <label class="field">Coupon / Promo Code<input name="code" maxlength="32" placeholder="YIDA5"></label>
          <label class="field">Badge text<input name="badge" maxlength="40" placeholder="HOT OFFER"></label>
          <label class="field">Discount %<input name="discountPercent" type="number" min="0" max="95" value="0"></label>
          <label class="field">Minimum order (₹)<input name="minOrder" type="number" min="0" value="0"></label>
          <label class="field">Valid from<input name="validFrom" type="date"></label>
          <label class="field">Valid until<input name="validUntil" type="date"></label>
          <label class="field full">Description<textarea name="desc" rows="2" maxlength="300" placeholder="Short explanation shown on the offer card"></textarea></label>
          <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input name="active" type="checkbox" checked> Active on storefront</label>
          <div><button type="submit" class="btn btn-primary">${icon('plus')} Save offer</button></div>
        </form>
      </div>
      <div class="panel"><h2>Saved offers (${list.length})</h2>
        <div class="adm-grid-cards">${list.map((o) => `<div class="adm-item-card">
          <div class="adm-card-head"><h3>${esc(o.title)}</h3><span class="sr-badge ${o.active === false ? 'sr-st-closed' : 'sr-st-resolved'}">${o.active === false ? 'Hidden' : 'Active'}</span></div>
          <p>${esc(o.desc || '')}</p>
          <small style="color:#667085">${o.code ? `Code: <b>${esc(o.code)}</b> · ` : ''}${Number(o.discountPercent) > 0 ? `${Number(o.discountPercent)}% off` : 'Special'}${Number(o.minOrder) > 0 ? ` · Min ${fmt(o.minOrder)}` : ''}${o.validFrom ? ` · From ${esc(o.validFrom)}` : ''}${o.validUntil ? ` · Till ${esc(o.validUntil)}` : ''}</small>
          <div class="adm-card-acts">
            <button type="button" class="btn btn-sm" data-oftog="${esc(o.id)}">${o.active === false ? 'Activate' : 'Hide'}</button>
            <button type="button" class="btn btn-sm btn-danger" data-ofdel="${esc(o.id)}">Delete</button>
          </div>
        </div>`).join('') || '<p class="hint">No offer cards created yet.</p>'}</div>
      </div>`;
    $('#ofAddForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await Store.saveOffer({
          title: f.title.value.trim(),
          code: f.code.value.trim().toUpperCase(),
          badge: f.badge.value.trim(),
          discountPercent: Number(f.discountPercent.value) || 0,
          minOrder: Number(f.minOrder.value) || 0,
          validFrom: f.validFrom.value.trim(),
          validUntil: f.validUntil.value.trim(),
          desc: f.desc.value.trim(),
          active: f.active.checked,
          sortOrder: list.length,
        }, true);
        D = Store.get();
        renderOffers(m);
        toast('Offer saved live', false, true);
      } catch (err) { handleErr(err); }
    });
    $$('[data-oftog]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const o = (D.offers || []).find((x) => x.id === btn.dataset.oftog);
      if (!o) return;
      try {
        await Store.saveOffer({ ...o, active: o.active === false }, false);
        D = Store.get();
        renderOffers(m);
        toast('Offer status updated', false, true);
      } catch (err) { handleErr(err); }
    }));
    $$('[data-ofdel]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Delete offer?', message: 'Remove this offer card from Supabase?', okText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await Store.deleteOffer(btn.dataset.ofdel);
        D = Store.get();
        renderOffers(m);
        toast('Offer deleted', false, true);
      } catch (err) { handleErr(err); }
    }));
  }

  /* ---------- Reviews CRUD ---------- */
  function renderReviews(m) {
    const list = D.reviews || [];
    m.innerHTML = top('Customer reviews', 'Publish verified customer feedback shown on the homepage.') + `
      <div class="panel"><h2>Add customer review</h2>
        <form id="revAddForm" class="adm-inline-form">
          <label class="field">Customer name *<input name="name" required maxlength="80" placeholder="Rohan Kulkarni"></label>
          <label class="field">Rating (1–5)<select name="stars"><option value="5">5 Stars</option><option value="4">4 Stars</option><option value="3">3 Stars</option><option value="2">2 Stars</option><option value="1">1 Star</option></select></label>
          <label class="field full">Review text *<textarea name="text" required rows="2" maxlength="600" placeholder="Share the customer feedback"></textarea></label>
          <div class="full"><button type="submit" class="btn btn-primary">${icon('plus')} Publish review</button></div>
        </form>
      </div>
      <div class="panel"><h2>Published reviews (${list.length})</h2>
        <div class="adm-grid-cards">${list.map((r) => `<div class="adm-item-card">
          <div class="adm-card-head"><h3>${esc(r.name)}</h3><span class="sr-badge sr-st-resolved">${Number(r.stars) || 5} ★</span></div>
          <p>${esc(r.text)}</p>
          <div class="adm-card-acts"><button type="button" class="btn btn-sm btn-danger" data-revdel="${esc(r.id)}">Delete</button></div>
        </div>`).join('') || '<p class="hint">No customer reviews yet.</p>'}</div>
      </div>`;
    $('#revAddForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await Store.saveReview({ name: f.name.value.trim(), stars: Number(f.stars.value) || 5, text: f.text.value.trim() }, true);
        D = Store.get();
        renderReviews(m);
        toast('Review published live', false, true);
      } catch (err) { handleErr(err); }
    });
    $$('[data-revdel]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'Delete review?', message: 'Delete this review permanently?', okText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await Store.deleteReview(btn.dataset.revdel);
        D = Store.get();
        renderReviews(m);
        toast('Review deleted', false, true);
      } catch (err) { handleErr(err); }
    }));
  }

  /* ---------- Customers Directory ---------- */
  async function renderCustomers(m) {
    if (!customersLoaded || !ordersLoaded) {
      m.innerHTML = top('Customers', 'Customer accounts, login counts, and purchase history.') + '<div class="panel"><p class="hint">Loading customers…</p></div>';
      await Promise.all([ensureCustomersLoaded(), ensureOrdersLoaded()]);
    }
    const ordersByCust = new Map();
    orders.forEach((o) => {
      if (!o || !o.customerId) return;
      if (!ordersByCust.has(o.customerId)) ordersByCust.set(o.customerId, []);
      ordersByCust.get(o.customerId).push(o);
    });
    const totalLogins = customers.reduce((sum, c) => sum + (Number(c.loginCount) || 1), 0);
    const buildRowsHtml = () => {
      const q = custSearch.trim().toLowerCase();
      const rows = customers.filter((c) => !q || `${c.name || ''} ${c.email || ''} ${c.phone || ''}`.toLowerCase().includes(q));
      if (!rows.length) return `<tr><td colspan="7" style="text-align:center;color:#667085;padding:24px">No matching customers found.</td></tr>`;
      return rows.map((c) => {
        const co = ordersByCust.get(c.uid) || [];
        const spend = co.filter((o) => !['Cancelled', 'Refunded'].includes(o.status)).reduce((sum, o) => sum + (Number(o.total) || 0), 0);
        return `<tr><td><b>${esc(c.name || 'Customer')}</b><br><small>${esc(c.email || '')}</small></td><td>${esc(c.phone || '—')}</td><td><b>${Number(c.loginCount) || 1}</b></td><td>${esc(fmtDate(c.lastLoginAt || c.updatedAt))}</td><td>${co.length}</td><td><b>${fmt(spend)}</b></td><td><button type="button" class="btn btn-sm" data-custhist="${esc(c.uid)}">History</button></td></tr>`;
      }).join('');
    };

    m.innerHTML = top('Customers', `${customers.length} registered customer(s) in Supabase · ${totalLogins} total login(s).`, `<button type="button" class="btn btn-sm" id="custRefreshBtn">Refresh</button>`) + `
      <div class="filters-row"><label class="search">${icon('search')}<input id="custQ" type="search" placeholder="Search name, email, or phone" value="${esc(custSearch)}"></label></div>
      <div class="panel">
        ${customersError ? `<p class="hint">${esc(customersError)}</p>` : `<div class="table-wrap"><table class="bulk-table"><thead><tr><th>Customer</th><th>Phone</th><th>Logins</th><th>Last Login</th><th>Orders</th><th>Total Spend</th><th></th></tr></thead><tbody id="custTableBody">${buildRowsHtml()}</tbody></table></div>`}
      </div>`;

    $('#custRefreshBtn')?.addEventListener('click', async () => { await Promise.all([ensureCustomersLoaded(true), ensureOrdersLoaded(true)]); renderCustomers(m); });
    $('#custQ')?.addEventListener('input', (e) => {
      custSearch = e.target.value;
      const tb = $('#custTableBody');
      if (tb) tb.innerHTML = buildRowsHtml();
    });
    $('#custTableBody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-custhist]');
      if (!btn) return;
      const c = customers.find((x) => x.uid === btn.dataset.custhist);
      const co = ordersByCust.get(btn.dataset.custhist) || [];
      if (!c) return;
      const ov = document.createElement('div');
      ov.className = 'cust-hist-modal';
      ov.innerHTML = `<div class="cust-hist-card">
        <div class="adm-card-head"><h2 style="margin:0">${esc(c.name || 'Customer')}</h2><button type="button" class="btn btn-sm" data-chclose>Close</button></div>
        <p class="hint" style="margin:6px 0 12px">${esc(c.email || '')} ${c.phone ? `· ${esc(c.phone)}` : ''} · <b>${Number(c.loginCount) || 1} login(s)</b> · Last login: ${esc(fmtDate(c.lastLoginAt || c.updatedAt))}</p>
        ${co.length ? `<table class="ord-items-tbl"><thead><tr><th>Order</th><th>Total</th><th>Status</th><th>Payment</th><th>Date</th></tr></thead><tbody>${co.map((o) => `<tr><td><b class="mono">${esc(o.orderId)}</b></td><td>${fmt(o.total)}</td><td>${ordBadge(o.status)}</td><td>${payBadge(o.paymentStatus)}</td><td>${esc(fmtDate(o.createdAt))}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">No orders placed by this customer yet.</p>'}
      </div>`;
      ov.addEventListener('click', (ev) => { if (ev.target === ov || ev.target.closest('[data-chclose]')) ov.remove(); });
      document.body.appendChild(ov);
    });
  }

  /* ---------- Live Chat Handover Inbox (AI + Human) ---------- */
  function fmtChatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
      ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  }

  function lcModeLabel(mode) {
    if (mode === 'HUMAN_ACTIVE') return 'HUMAN ACTIVE';
    if (mode === 'CLOSED') return 'CLOSED';
    return 'AI ACTIVE';
  }

  function lcSenderLabel(st) {
    if (st === 'admin') return 'Owner (You)';
    if (st === 'ai') return 'Yida Expert (AI)';
    return 'Customer';
  }

  async function renderLiveChat(m) {
    if (!lcConvsLoaded) {
      m.innerHTML = top('Live Chat Inbox', 'Monitor Yida Expert chats, take over seamlessly, or resume AI anytime.') + '<div class="panel"><p class="hint">Loading live conversations…</p></div>';
      await ensureLiveChatLoaded();
      if (view !== 'livechat') return;
    }

    const q = lcSearch.trim().toLowerCase();
    const filtered = lcConvs.filter((c) => {
      if (lcModeFilter !== 'all' && c.chatMode !== lcModeFilter) return false;
      if (!q) return true;
      return [c.customerName, c.customerPhone, c.lastMessagePreview, c.chatMode].some((v) => String(v || '').toLowerCase().includes(q));
    });

    if (!lcActiveId && filtered.length && window.innerWidth > 900) {
      lcActiveId = filtered[0].id;
      await loadLcMessages(lcActiveId, true);
      if (view !== 'livechat') return;
    }

    const active = lcConvs.find((c) => c.id === lcActiveId) || null;
    const mode = active ? active.chatMode : 'AI_ACTIVE';
    const modeSlug = String(mode || 'AI_ACTIVE').toLowerCase();
    const unreadTotal = lcUnreadTotal();

    const listHtml = filtered.length
      ? filtered.map((c) => {
        const ms = String(c.chatMode || 'AI_ACTIVE').toLowerCase();
        return `<button type="button" class="lc-conv-item${c.id === lcActiveId ? ' active' : ''}" data-lcconv="${esc(c.id)}">
          <div class="lc-conv-row">
            <span class="lc-conv-name">${esc(c.customerName || 'Customer')}</span>
            <span class="lc-conv-time">${esc(fmtChatTime(c.lastMessageAt))}</span>
          </div>
          <div class="lc-conv-prev">${esc(c.lastMessagePreview || 'No messages yet')}</div>
          <div class="lc-conv-row" style="margin-top:2px">
            <span class="lc-mode-pill lc-mode-${esc(ms)}">${esc(lcModeLabel(c.chatMode))}</span>
            ${c.unread > 0 ? `<span class="lc-unread">${c.unread > 99 ? '99+' : c.unread}</span>` : `<span class="lc-conv-time">${esc(c.customerPhone || '')}</span>`}
          </div>
        </button>`;
      }).join('')
      : `<div class="lc-empty">${lcConvsError ? esc(lcConvsError) : 'No live conversations match this filter.'}</div>`;

    let threadHtml = '<div class="lc-empty">Select a conversation on the left to view full history, take over chat, or reply live.</div>';
    if (active) {
      const noticeCls = mode === 'HUMAN_ACTIVE' ? 'human' : (mode === 'CLOSED' ? 'closed' : 'ai');
      const noticeText = mode === 'HUMAN_ACTIVE'
        ? 'You have taken over — AI replies are STOPPED on the server.'
        : (mode === 'CLOSED'
          ? 'Conversation is closed (history preserved). Click Resume AI or Take Over to reopen.'
          : 'AI is replying automatically. Click "Take Over Chat" or send a message to jump in.');

      const msgsHtml = lcMsgsLoading
        ? '<div class="lc-empty">Loading conversation history…</div>'
        : (lcMsgs.length
          ? lcMsgs.map((msg) => `<div class="lc-msg ${esc(msg.senderType || 'customer')}"><div class="lc-msg-meta"><span>${esc(lcSenderLabel(msg.senderType))}</span><span>·</span><span>${esc(fmtChatTime(msg.createdAt))}</span></div><div class="lc-msg-text">${esc(msg.message)}</div></div>`).join('')
          : '<div class="lc-empty">No messages in this thread yet.</div>');

      const quickReplies = [
        ['Stock available ✅', 'Ho, ha model stock madhe available aahe!'],
        ['Best offer & call 📞', 'Best offer sathi call/WhatsApp kara: 9921949444'],
        ['UPI QR / Payment', 'UPI QR / order payment checkout page vr available aahe.'],
        ['Shop timing 🕒', 'Shop timing: Mon–Sat 10 AM to 8 PM. Yida Computers.'],
      ];

      threadHtml = `
        <div class="lc-thread-head">
          <div class="lc-head-info">
            <button type="button" class="btn btn-sm lc-back-btn" id="lcBackBtn">← Back</button>
            <div style="min-width:0">
              <h3>${esc(active.customerName || 'Customer')} <span class="lc-mode-pill lc-mode-${esc(modeSlug)}">${esc(lcModeLabel(mode))}</span></h3>
              <small>${active.customerPhone ? esc(active.customerPhone) : 'No phone provided'} · Customer sees only "Yida Expert"</small>
            </div>
          </div>
          <div class="lc-head-acts">
            ${mode !== 'HUMAN_ACTIVE' ? `<button type="button" class="btn btn-sm lc-btn-takeover" id="lcTakeOverBtn"${lcBusy ? ' disabled' : ''}>Take Over Chat</button>` : ''}
            ${mode !== 'AI_ACTIVE' ? `<button type="button" class="btn btn-sm lc-btn-resume" id="lcResumeAiBtn"${lcBusy ? ' disabled' : ''}>Resume AI</button>` : ''}
            ${mode !== 'CLOSED' ? `<button type="button" class="btn btn-sm" id="lcCloseBtn"${lcBusy ? ' disabled' : ''}>Close</button>` : ''}
          </div>
        </div>
        <div class="lc-notice ${noticeCls}">
          <span>${esc(noticeText)}</span>
          <span style="opacity:.78">Privacy mask ON</span>
        </div>
        <div class="lc-msgs" id="lcMsgsList">${msgsHtml}</div>
        <div class="lc-quick-row">${quickReplies.map(([lbl, txt]) => `<button type="button" class="lc-qchip" data-lcquick="${esc(txt)}">${esc(lbl)}</button>`).join('')}</div>
        <form class="lc-composer" id="lcReplyForm">
          <textarea id="lcReplyInput" rows="1" maxlength="2000" placeholder="Type reply here (Enter to send — auto-stops AI)…"${lcBusy ? ' disabled' : ''}></textarea>
          <button type="submit" class="btn btn-primary" id="lcSendBtn"${lcBusy ? ' disabled' : ''}>Send</button>
        </form>`;
    }

    const soundOn = isLcSoundOn();
    m.innerHTML = top(
      'Live Chat Inbox',
      `${lcConvs.length} conversation(s)${unreadTotal > 0 ? ` · ${unreadTotal} unread` : ''} · Seamless AI & Owner handover`,
      `<button type="button" class="btn btn-sm lc-sound-btn${soundOn ? ' on' : ''}" id="lcSoundToggleBtn">${soundOn ? 'Sound ON' : 'Sound OFF'}</button><button type="button" class="btn btn-sm" id="lcRefreshBtn">Refresh</button>`,
    ) + `
      <div class="lc-shell${lcMobThreadOpen && active ? ' mob-thread' : ''}">
        <div class="lc-sidebar">
          <div class="lc-side-top">
            <input type="search" id="lcSearchInput" value="${esc(lcSearch)}" placeholder="Search customer, phone, message…" aria-label="Search conversations">
            <select id="lcModeSelect" aria-label="Filter chat mode">
              ${[
                ['all', 'All conversations'],
                ['AI_ACTIVE', 'AI Active'],
                ['HUMAN_ACTIVE', 'Human Active (Owner)'],
                ['CLOSED', 'Closed'],
              ].map(([val, label]) => `<option value="${val}"${lcModeFilter === val ? ' selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
          <div class="lc-conv-list">${listHtml}</div>
        </div>
        <div class="lc-thread">${threadHtml}</div>
      </div>`;

    const msgsEl = $('#lcMsgsList', m);
    if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;

    $('#lcSoundToggleBtn', m)?.addEventListener('click', () => {
      const next = !isLcSoundOn();
      try { localStorage.setItem('yida_admin_lc_sound', next ? 'on' : 'off'); } catch {}
      if (next) playLcChime();
      renderLiveChat(m);
    });

    $$('[data-lcquick]', m).forEach((chip) => chip.addEventListener('click', () => {
      const box = $('#lcReplyInput', m);
      if (!box || box.disabled) return;
      box.value = chip.dataset.lcquick || '';
      box.focus();
    }));

    $('#lcRefreshBtn', m)?.addEventListener('click', async () => {
      await ensureLiveChatLoaded(true);
      if (lcActiveId) await loadLcMessages(lcActiveId, true);
      renderNav();
      renderLiveChat(m);
    });

    $('#lcSearchInput', m)?.addEventListener('input', (e) => {
      lcSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderLiveChat(m);
      const inp = $('#lcSearchInput', m);
      if (inp) { inp.focus(); if (pos != null) inp.setSelectionRange(pos, pos); }
    });

    $('#lcModeSelect', m)?.addEventListener('change', (e) => {
      lcModeFilter = e.target.value;
      renderLiveChat(m);
    });

    $('#lcBackBtn', m)?.addEventListener('click', () => {
      lcMobThreadOpen = false;
      renderLiveChat(m);
    });

    $$('[data-lcconv]', m).forEach((btn) => btn.addEventListener('click', async () => {
      lcActiveId = btn.dataset.lcconv;
      lcMobThreadOpen = true;
      await loadLcMessages(lcActiveId, true);
      renderNav();
      renderLiveChat(m);
    }));

    const changeMode = async (nextMode, msg) => {
      if (!active || lcBusy) return;
      lcBusy = true;
      try {
        await Store.adminSetChatMode(active.id, nextMode);
        active.chatMode = nextMode;
        toast(msg, false, true);
        await ensureLiveChatLoaded(true);
        await loadLcMessages(active.id, false);
        renderNav();
      } catch (err) {
        handleErr(err);
      } finally {
        lcBusy = false;
        renderLiveChat(m);
      }
    };

    $('#lcTakeOverBtn', m)?.addEventListener('click', () => changeMode('HUMAN_ACTIVE', 'Chat taken over — AI stopped'));
    $('#lcResumeAiBtn', m)?.addEventListener('click', () => changeMode('AI_ACTIVE', 'AI resumed with full history'));
    $('#lcCloseBtn', m)?.addEventListener('click', () => changeMode('CLOSED', 'Conversation closed'));

    const replyInput = $('#lcReplyInput', m);
    replyInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        $('#lcReplyForm', m)?.requestSubmit();
      }
    });

    $('#lcReplyForm', m)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!active || lcBusy) return;
      const text = ($('#lcReplyInput', m)?.value || '').trim();
      if (!text) return;
      lcBusy = true;
      try {
        const clientMsgId = `adm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await Store.adminSendChatMessage({ conversationId: active.id, message: text, clientMsgId });
        active.chatMode = 'HUMAN_ACTIVE';
        active.lastMessagePreview = text.slice(0, 120);
        active.unread = 0;
        await ensureLiveChatLoaded(true);
        await loadLcMessages(active.id, true);
        renderNav();
      } catch (err) {
        handleErr(err);
      } finally {
        lcBusy = false;
        renderLiveChat(m);
        $('#lcReplyInput', m)?.focus();
      }
    });
  }

  /* ---------- Support Requests Inbox ---------- */
  async function renderSupport(m) {
    if (!supportLoaded) {
      m.innerHTML = top('Support inbox', 'Respond to customer inquiries, warranty questions, and order issues.') + '<div class="panel"><p class="hint">Loading support tickets…</p></div>';
      await ensureSupportLoaded();
    }
    const rows = supportList.filter((s) => supportFilter === 'all' || s.status === supportFilter);
    m.innerHTML = top('Support inbox', `${supportList.length} total ticket(s).`, `<button type="button" class="btn btn-sm" id="srRefreshBtn">Refresh</button>`) + `
      <div class="filters-row">
        <select class="select" id="srStatusFilter" aria-label="Filter ticket status">
          ${['all', 'Open', 'In Progress', 'Resolved', 'Closed'].map((st) => `<option value="${st}" ${supportFilter === st ? 'selected' : ''}>${st === 'all' ? 'All statuses' : st}</option>`).join('')}
        </select>
      </div>
      <div class="panel">
        ${supportError ? `<p class="hint">${esc(supportError)}</p>` : (rows.length ? `<div class="adm-grid-cards">${rows.map((s) => `<div class="adm-item-card" data-srid="${esc(s.id)}">
          <div class="adm-card-head"><h3>${esc(s.subject)}</h3><span class="sr-badge sr-st-${esc(slugCls(s.status || 'Open'))}">${esc(s.status || 'Open')}</span></div>
          <small style="color:#667085">${esc(s.name)} · ${esc(s.email || '')}${s.phone ? ` · ${esc(s.phone)}` : ''}${s.orderId ? ` · Order: <b>${esc(s.orderId)}</b>` : ''}</small>
          <p>${esc(s.message)}</p>
          <label class="field">Status<select data-srstat>${['Open', 'In Progress', 'Resolved', 'Closed'].map((opt) => `<option value="${opt}" ${s.status === opt ? 'selected' : ''}>${opt}</option>`).join('')}</select></label>
          <label class="field">Admin reply (visible to customer)<textarea rows="2" maxlength="1200" data-srreply placeholder="Write your response…">${esc(s.adminReply || '')}</textarea></label>
          <div class="adm-card-acts"><button type="button" class="btn btn-sm btn-primary" data-srsave="${esc(s.id)}">Save update</button></div>
        </div>`).join('')}</div>` : '<p class="hint">No support tickets match this filter.</p>')}
      </div>`;
    $('#srRefreshBtn')?.addEventListener('click', async () => { await ensureSupportLoaded(true); renderSupport(m); });
    $('#srStatusFilter')?.addEventListener('change', (e) => { supportFilter = e.target.value; renderSupport(m); });
    $$('[data-srsave]', m).forEach((btn) => btn.addEventListener('click', async () => {
      const card = btn.closest('[data-srid]');
      const id = btn.dataset.srsave;
      const status = $('[data-srstat]', card).value;
      const adminReply = $('[data-srreply]', card).value.trim();
      btn.disabled = true;
      try {
        await Store.adminUpdateSupportRequest({ id, status, adminReply });
        const target = supportList.find((x) => x.id === id);
        if (target) { target.status = status; target.adminReply = adminReply; }
        toast('Support ticket updated', false, true);
        renderSupport(m);
      } catch (err) {
        handleErr(err);
        btn.disabled = false;
      }
    }));
  }

  /* ---------- Backup & Security (Non-Destructive JSON Export/Merge) ---------- */
  function renderBackup(m) {
    const u = Store.currentUser();
    m.innerHTML = top('Backup & security', 'Export full snapshots and merge products non-destructively.') + `
      <div class="panel"><h2>Admin authentication</h2>
        <p class="hint">Signed in via <b>Supabase Auth</b> (${esc(u ? u.email : 'Authorized admin')}). Admin privileges are strictly verified in PostgreSQL (<code>public.admins</code> + confirmed email) via Row Level Security and private Storage policies. Customers can never access Admin operations.</p></div>
      <div class="panel"><h2>Catalog backup</h2>
        <p class="hint">Download all products, categories, services, banners, offers, reviews, and shop info as a JSON snapshot. Importing a JSON backup merges products safely without deleting any existing catalog items, and preserves specs, highlights, images, low-stock alerts, and active visibility flags.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
          <button type="button" class="btn btn-primary" id="exportBtn">${icon('database')} Export backup (.json)</button>
          <button type="button" class="btn" id="importBtn">${icon('upload')} Merge products from JSON backup</button>
        </div></div>`;

    $('#exportBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(D, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `yida-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
    $('#importBtn').addEventListener('click', () => $('#importFile').click());
  }

  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const eng = window.YidaBulkImport;
      if (!eng) throw new Error('Import engine unavailable.');
      if (!String(f.name || '').toLowerCase().endsWith('.json')) {
        throw new Error('Please choose a .json catalog backup file.');
      }
      if (!f.size || f.size > (eng.MAX_CSV_BYTES || 10 * 1024 * 1024)) {
        throw new Error('JSON backup file is empty or exceeds the 10 MB limit.');
      }
      const parsed = JSON.parse(await f.text(), (k, v) => (k && eng.isUnsafeObjectKey(k) ? undefined : v));
      if (!parsed || !Array.isArray(parsed.products)) {
        throw new Error('This file is not a valid YIDA Computers backup JSON.');
      }

      const srcList = parsed.products.slice(0, eng.MAX_IMPORT_ROWS || 5000);
      const rawRows = srcList.map((p, idx) => ({
        rowNumber: idx + 1,
        cells: {
          id: p.id || '',
          sku: p.sku || '',
          name: p.name || '',
          brand: p.brand || '',
          category: p.category || '',
          price: p.price ?? '',
          mrp: p.mrp ?? '',
          stock: p.stock ?? '',
          desc: p.desc || '',
          ram: p.ram ?? '',
          ssd: p.ssd ?? '',
          tags: Array.isArray(p.tags) ? p.tags.join(',') : '',
          highlights: Array.isArray(p.highlights) ? p.highlights.join('||') : '',
          images: Array.isArray(p.images) ? p.images.join('||') : '',
        },
      }));
      const mapping = {
        id: 'id', sku: 'sku', name: 'name', brand: 'brand', category: 'category',
        price: 'price', mrp: 'mrp', stock: 'stock', desc: 'desc', ram: 'ram',
        ssd: 'ssd', tags: 'tags', highlights: 'highlights', images: 'images',
      };
      const preview = eng.buildImportPreview({
        rawRows,
        mapping,
        existingProducts: D.products || [],
        existingCategories: D.categories || [],
      });

      // Preserve exact arrays/objects lost by flat spreadsheet parsing (specs, highlights, images, lowStockAt, active)
      preview.rows.forEach((row) => {
        const orig = srcList[row.rowNumber - 1];
        if (!orig || !row.product) return;
        if (orig.specs && typeof orig.specs === 'object' && !Array.isArray(orig.specs)) {
          row.product.specs = { ...orig.specs };
        }
        if (Array.isArray(orig.highlights)) {
          row.product.highlights = orig.highlights.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20);
        }
        if (Array.isArray(orig.images)) {
          const iv = window.YidaImageValidation;
          row.product.images = orig.images
            .map((u) => String(u || '').trim())
            .filter(Boolean)
            .map((u) => (iv ? iv.validateImageUrl(u, { allowRelative: true }) : { ok: true, url: u }))
            .filter((r) => r.ok)
            .map((r) => r.url)
            .slice(0, 10);
        }
        if (orig.lowStockAt != null && Number.isFinite(Number(orig.lowStockAt))) {
          row.product.lowStockAt = Math.max(0, Math.floor(Number(orig.lowStockAt)));
        }
        if (typeof orig.active === 'boolean') {
          row.product.active = orig.active;
        }
      });

      const ok = await confirmDialog({
        title: 'Merge products from JSON backup?',
        message: `Preview found ${preview.summary.newCount} new and ${preview.summary.updateCount} existing product(s) (${preview.summary.invalidCount} invalid skipped).\n\nExisting catalog products not in this file will be preserved.`,
        okText: 'Merge safely',
      });
      if (!ok) return;

      const res = await Store.bulkImportProducts({
        rows: preview.rows,
        fileName: f.name,
        format: 'json',
      });
      D = Store.get();
      importLogsLoaded = false;
      render();
      toast(`Merged JSON backup: ${res.createdCount} created, ${res.updatedCount} updated`, false, true);
    } catch (err) {
      toast(err.message || 'Could not import JSON backup.', true);
    }
  });

  /* ---------- Boot & Safe Session Verification ---------- */
  (async function start() {
    showAuthScreen('loading');
    try {
      D = await Store.init();
    } catch (e) {
      resetAdminUi((e && e.message) || 'Could not initialize Supabase. Check your connection and refresh.');
      return;
    }

    Store.onAuthChange(({ isAdmin, reason }) => {
      if (isAdmin && $('#appView').hidden && (reason === 'SIGNED_IN' || reason === 'admin_login' || reason === 'TOKEN_REFRESHED')) {
        showApp();
        return;
      }
      if (!isAdmin && (reason === 'logout' || reason === 'unauthorized') && !$('#appView').hidden) {
        resetAdminUi('Your admin session ended. Please sign in again.');
      }
    });

    Store.onChange((d, why) => {
      D = d;
      if (!$('#appView').hidden && !$('#editorModal').classList.contains('open') && why !== 'stock' && why !== 'save' && why !== 'bulk') {
        render();
        toast('Catalog synced from another device');
      }
    });

    try {
      const sess = await Store.checkAdminSession();
      if (sess.authorizedAdmin) {
        showApp();
      } else {
        resetAdminUi(sess.error || '');
      }
    } catch (err) {
      resetAdminUi((err && err.message) || 'Unable to verify admin session.');
    }
  })();
})();
