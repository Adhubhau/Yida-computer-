/* admin.js — YIDA Computers admin panel.
 * Google Sign-In ONLY auth, individual Firestore CRUD with optimistic concurrency,
 * atomic transactional stock updates, pagination, dual manual + bulk catalog import
 * (CSV / Excel .xlsx/.xls / ZIP with images), Firebase Storage uploads, and in-app modals.
 */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const fmt = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const disc = (mrp, price) => (mrp > price && mrp > 0) ? Math.round((mrp - price) / mrp * 100) : 0;
  const safeImg = (u) => (window.YidaImageValidation ? window.YidaImageValidation.safeRenderImageUrl(u) : (u || 'favicon.svg'));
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
    showAuthScreen('google');
    setAuthError(msg);
  }

  function updateModeBadge() {
    const u = Store.currentUser();
    const el = $('#modeBadge');
    if (!el) return;
    el.innerHTML = `<b>● Google Admin Verified</b><br>${esc(u ? u.email : 'Authorized admin')}<br>Live Firestore &amp; Storage sync`;
  }

  function showApp() {
    setAuthError('');
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
    renderNav();
    render();
  }

  $('#googleBtn').addEventListener('click', async () => {
    setAuthError('');
    $('#googleBtn').disabled = true;
    $('#googleBtnText').textContent = 'Signing in with Google…';
    try {
      await Store.loginWithGoogle();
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
    await Store.logout();
    resetAdminUi('You have been logged out safely.');
  }

  $('#logoutBtn').addEventListener('click', doLogout);

  /* ---------- Navigation ---------- */
  const TABS = [
    ['dashboard', 'Dashboard', 'sparkles'],
    ['products', 'Products & stock', 'laptop'],
    ['bulk', 'Bulk import', 'upload'],
    ['categories', 'Categories', 'tag'],
    ['services', 'Services', 'wrench'],
    ['settings', 'Shop info & banner', 'store'],
    ['backup', 'Backup & security', 'shield'],
  ];

  function renderNav() {
    const html = TABS.map(([id, name, ic]) => `<button type="button" class="tab${view === id ? ' active' : ''}" data-view="${id}">${icon(ic)} ${name}</button>`).join('');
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
      products: renderProducts,
      bulk: renderBulk,
      categories: renderCats,
      services: renderServices,
      settings: renderSettings,
      backup: renderBackup,
    })[view](m);
  }

  const top = (title, sub, right = '') => `<div class="top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div style="display:flex;gap:8px;flex-wrap:wrap">${right}</div></div>`;

  /* ---------- Dashboard ---------- */
  function renderDash(m) {
    const P = D.products || [];
    const out = P.filter((p) => p.stock <= 0);
    const low = P.filter((p) => p.stock > 0 && p.stock <= lowAt());
    const value = P.reduce((a, p) => a + (p.price || 0) * Math.max(0, p.stock || 0), 0);
    const units = P.reduce((a, p) => a + Math.max(0, p.stock || 0), 0);
    const needsSeed = Store.mode === 'firebase' && Store.needsSeed();

    m.innerHTML = top(
      'Dashboard',
      'YIDA Computers · Bhushan Computer — live Firestore catalog overview.',
      `<a class="btn btn-sm" href="./" target="_blank" rel="noopener">Open store ↗</a>
       <button type="button" class="btn btn-sm" data-view="bulk">${icon('upload')} Bulk import</button>
       <button type="button" class="btn btn-sm btn-primary" data-new>${icon('plus')} Add product</button>`,
    ) +
      (needsSeed ? `<div class="panel" style="border-color:#fb641b;background:#fff8f5"><h2>Initialize empty Firestore database</h2><p class="hint">Your Firestore database has no storeConfig yet. Publish the initial catalog once using safe chunked writes.</p><button type="button" class="btn btn-primary" id="seedFbBtn" style="margin-top:10px">${icon('database')} Initialize Firestore catalog</button></div>` : '') + `
      <div class="stats">
        <div class="stat">${icon('laptop')}<small>Total products</small><b>${P.length}</b></div>
        <div class="stat bad">${icon('x')}<small>Out of stock</small><b>${out.length}</b></div>
        <div class="stat warn">${icon('bolt')}<small>Low stock (≤${lowAt()})</small><b>${low.length}</b></div>
        <div class="stat">${icon('database')}<small>Stock value</small><b>${fmt(value)}</b><small style="letter-spacing:0;text-transform:none">${units} units</small></div>
      </div>
      <div class="panel"><h2>Low stock &amp; out of stock alerts <small class="hint">Atomic transactional stock updates</small></h2>
        <div class="rows">${[...out, ...low].slice(0, 25).map(rowHTML).join('') || '<p class="hint">All products are well stocked.</p>'}</div></div>
      <div class="panel"><h2>Quick actions</h2><div style="display:flex;gap:10px;flex-wrap:wrap">
        <button type="button" class="btn" data-view="products">${icon('laptop')} Manual catalog</button>
        <button type="button" class="btn" data-view="bulk">${icon('upload')} Bulk CSV / Excel / ZIP import</button>
        <button type="button" class="btn" data-view="settings">${icon('sparkles')} Shop info &amp; banner</button>
        <button type="button" class="btn" data-view="backup">${icon('database')} Export backup</button></div></div>`;

    const seedBtn = $('#seedFbBtn');
    if (seedBtn) {
      seedBtn.addEventListener('click', async () => {
        seedBtn.disabled = true;
        try {
          await Store.seedToFirestore();
          D = Store.get();
          toast('Initial catalog published to Firebase Firestore', false, true);
          render();
        } catch (err) {
          handleErr(err);
          seedBtn.disabled = false;
        }
      });
    }
  }

  /* ---------- Manual Products & Stock (with SKU, filters & pagination) ---------- */
  function rowHTML(p) {
    const s = stockInfo(p.stock);
    const cat = D.categories.find((c) => c.id === p.category);
    const thumb = safeImg((p.images || [])[0] || 'favicon.svg');
    return `<div class="row" data-id="${esc(p.id)}">
      <img src="${esc(thumb)}" alt="" loading="lazy">
      <div>
        <b>${esc(p.name)}${p.sku ? `<span class="sku-chip">SKU: ${esc(p.sku)}</span>` : ''}</b>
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
      `${D.products.length} products in Firestore. Individual edits & transactional stock updates go live immediately.`,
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
        <div class="disc-preview" id="discPrev">Discount: ${disc(p.mrp, p.price)}%</div>
        <label class="field">RAM in GB (for filters)<input name="ram" type="number" min="0" max="4096" inputmode="numeric" value="${esc(p.ram || '')}" placeholder="e.g. 16"></label>
        <label class="field">SSD in GB (for filters)<input name="ssd" type="number" min="0" max="65536" inputmode="numeric" value="${esc(p.ssd || '')}" placeholder="e.g. 512 (1 TB = 1024)"></label>
        <div class="field full">Tags<div class="checks">${TAGS.map(([t, n]) => `<label class="check"><input type="checkbox" name="tag" value="${t}" ${(p.tags || []).includes(t) ? 'checked' : ''}> ${n}</label>`).join('')}</div></div>
        <label class="field full">Key highlights (comma separated)<input name="highlights" value="${esc((p.highlights || []).join(', '))}" placeholder="Ryzen 5, 16GB RAM, 512GB SSD, 15.6&quot; FHD"></label>
        <label class="field full">Full specs (one per line, "Name: value")<textarea name="specs" rows="5" placeholder="Processor: Intel Core i5-12450H&#10;RAM: 16 GB DDR5">${esc(Object.entries(p.specs || {}).map(([k, v]) => k + ': ' + v).join('\n'))}</textarea></label>
        <label class="field full">Description<textarea name="desc" rows="2" maxlength="2000">${esc(p.desc || '')}</textarea></label>
        <div class="field full">Photos (<span id="imgCount">0</span> / 10) <span class="hint">First photo is main. Upload JPEG/PNG/WebP (max 2 MB, permanent Firebase Storage) or paste a safe https:// image link.</span>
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
      toast('Loaded latest version from Firestore', false, true);
    });

    const f = $('#edForm');
    const upd = () => { $('#discPrev').textContent = `Discount: ${disc(Number(f.mrp.value), Number(f.price.value))}%`; };
    f.mrp.addEventListener('input', upd);
    f.price.addEventListener('input', upd);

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
        toast('Uploading photo to Firebase Storage…');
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
      'Import or update products from CSV, Excel (.xlsx/.xls), or ZIP (sheet + product images) into the same live Firebase catalog.',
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
        <h2>Import history <small class="hint">Immutable audit trail stored in Firestore <code>importLogs</code></small></h2>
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
        message: `Import ${selRows.length} selected product(s) from "${bulk.fileName}"?\n\n• New products to create: ${newN}\n• Existing products to merge non-destructively: ${updN}\n• ZIP images to upload to Firebase Storage: ${zipImgCount}\n\nNo existing products will be deleted and blank fields will not overwrite live data.`,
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

  /* ---------- Categories (Individual Firestore CRUD) ---------- */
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

  /* ---------- Services (Individual Firestore CRUD) ---------- */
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

    $('#setForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const next = { ...D.settings };
      ['offerText', 'heroKicker', 'heroTitle', 'heroSub', 'shopName', 'shortName', 'brandSubtitle', 'firmName', 'phone', 'servicePhone', 'whatsappCatalog', 'address', 'mapQuery', 'timing', 'instagram'].forEach((k) => {
        next[k] = f[k].value.trim();
      });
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

  /* ---------- Backup & Security (Non-Destructive JSON Export/Merge) ---------- */
  function renderBackup(m) {
    const u = Store.currentUser();
    m.innerHTML = top('Backup & security', 'Export full snapshots or merge products non-destructively from a JSON backup.') + `
      <div class="panel"><h2>Admin authentication</h2>
        <p class="hint">Signed in via <b>Firebase Google Sign-In</b> (${esc(u ? u.email : 'Authorized admin')}). All catalog writes, bulk imports, and Firebase Storage uploads are strictly authorized by Firestore &amp; Storage security rules.</p></div>
      <div class="panel"><h2>Catalog backup</h2>
        <p class="hint">Download all products, categories, services, and shop info as a JSON snapshot. Importing a JSON backup merges products safely without deleting any existing catalog items.</p>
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

      const rawRows = parsed.products.slice(0, eng.MAX_IMPORT_ROWS || 5000).map((p, idx) => ({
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
          highlights: Array.isArray(p.highlights) ? p.highlights.join(',') : '',
          images: Array.isArray(p.images) ? p.images.join(',') : '',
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
      resetAdminUi((e && e.message) || 'Could not initialize Firebase. Check your connection and refresh.');
      return;
    }

    Store.onAuthChange(({ isAdmin, reason }) => {
      if (!isAdmin && (reason === 'logout' || reason === 'unauthorized') && !$('#appView').hidden) {
        resetAdminUi('Your admin session ended. Sign in with Google again.');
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
