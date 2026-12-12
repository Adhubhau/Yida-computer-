/* admin.js — owner panel. All reads/writes go through Store (store.js). */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const fmt = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const disc = (mrp, price) => (mrp > price && mrp > 0) ? Math.round((mrp - price) / mrp * 100) : 0;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const ICONS = ["laptop", "desktop", "gamepad", "printer", "mouse", "camera", "recycle", "wrench", "shield", "database", "disc", "bolt", "cpu", "gpu", "tag", "truck", "store", "award", "sparkles"];
  const TAGS = [['featured', 'Featured'], ['new', 'New'], ['hot', 'Hot deal']];
  let D = null, view = 'dashboard', pq = '', pcat = 'all', busy = false;

  function toast(msg, bad) {
    const t = $('#toast'); t.innerHTML = msg; t.style.background = bad ? '#ffd6dd' : ''; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }
  const lowAt = () => Number(D.settings.lowStockAt || 3);
  function stockInfo(n) { n = Number(n) || 0; return n <= 0 ? { cls: 'out', text: 'Out of stock' } : n <= lowAt() ? { cls: 'low', text: `Only ${n} left` } : { cls: 'in', text: `In stock: ${n}` }; }
  async function persist(next, msg) {
    if (busy) return false; busy = true;
    try { await Store.save(next); D = Store.get(); toast(`${icon('check')} ${msg || 'Saved. Live on the website.'}`); return true; }
    catch (e) { handleErr(e); return false; } finally { busy = false; }
  }
  function handleErr(e) {
    console.error(e);
    if (e && (e.status === 401 || e.status === 429)) { toast(esc(e.message), true); Store.logout(); showLogin(); return; }
    toast('Could not save: ' + esc(e && e.message || e), true);
  }

  /* ---------- login ---------- */
  function showLogin() {
    $('#loginView').hidden = false; $('#appView').hidden = true;
    const isFb = Store.mode === 'firebase';
    $('#googleAuthBox').hidden = !isFb;
    $('#pinAuthBox').hidden = isFb;
    if (!isFb) setTimeout(() => $('#lPin').focus(), 50);
  }
  function showApp() { $('#loginView').hidden = true; $('#appView').hidden = false; renderNav(); render(); }
  $('#googleBtn').addEventListener('click', async () => {
    $('#lErr').textContent = ''; $('#googleBtn').disabled = true;
    try { await Store.loginWithGoogle(); showApp(); }
    catch (err) { $('#lErr').textContent = (err && err.message) || 'Google sign-in failed'; }
    finally { $('#googleBtn').disabled = false; }
  });
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (Store.mode === 'firebase') return;
    $('#lErr').textContent = ''; $('#lBtn').disabled = true;
    try { await Store.login($('#lEmail').value, $('#lPin').value); $('#lPin').value = ''; showApp(); }
    catch (err) { $('#lErr').textContent = err.message || 'Login failed'; }
    finally { $('#lBtn').disabled = false; }
  });
  $('#logoutBtn').addEventListener('click', async () => { await Store.logout(); showLogin(); });

  /* ---------- nav ---------- */
  const TABS = [['dashboard', 'Dashboard', 'sparkles'], ['products', 'Products & stock', 'laptop'], ['categories', 'Categories', 'tag'], ['services', 'Services', 'wrench'], ['settings', 'Shop info & banner', 'store'], ['backup', 'Backup & security', 'shield']];
  function renderNav() {
    const html = TABS.map(([id, name, ic]) => `<button class="tab${view === id ? ' active' : ''}" data-view="${id}">${icon(ic)} ${name}</button>`).join('');
    $('#sideTabs').innerHTML = html;
    $('#mobTabs').innerHTML = html + `<button class="tab" data-logout>Log out</button>`;
    const u = Store.currentUser();
    $('#modeBadge').innerHTML = Store.mode === 'firebase'
      ? `<b>● Firebase Firestore</b><br>${esc(u ? u.email : 'Connected')}<br>Live sync across all devices.`
      : Store.mode === 'cloud'
        ? `<b>● Live database</b><br>Changes show on every phone and computer within seconds.`
        : `<b style="color:var(--warn)">● Demo mode (this browser)</b><br>Server not reachable. Changes stay on this device only.`;
  }
  document.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-view]'); if (v) { view = v.dataset.view; renderNav(); render(); scrollTo(0, 0); }
    if (e.target.closest('[data-logout]')) { await Store.logout(); showLogin(); }
  });

  function render() {
    const m = $('#main');
    ({ dashboard: renderDash, products: renderProducts, categories: renderCats, services: renderServices, settings: renderSettings, backup: renderBackup })[view](m);
  }
  const top = (title, sub, right = '') => `<div class="top"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div style="display:flex;gap:8px;flex-wrap:wrap">${right}</div></div>`;

  /* ---------- dashboard ---------- */
  function renderDash(m) {
    const P = D.products, out = P.filter(p => p.stock <= 0), low = P.filter(p => p.stock > 0 && p.stock <= lowAt());
    const value = P.reduce((a, p) => a + (p.price || 0) * Math.max(0, p.stock || 0), 0), units = P.reduce((a, p) => a + Math.max(0, p.stock || 0), 0);
    const needsSeed = Store.mode === 'firebase' && Store.needsSeed();
    m.innerHTML = top('Dashboard', `Hello! Here is your shop at a glance.`, `<a class="btn btn-sm" href="./" target="_blank" rel="noopener">Open store ↗</a><button class="btn btn-sm btn-primary" data-new>${icon('plus')} Add product</button>`) +
      (needsSeed ? `<div class="panel" style="border-color:var(--accent);background:var(--accent-soft)"><h2>Sync initial catalog to Firebase Firestore</h2><p class="hint">Your Firestore database is connected and empty. Publish the initial catalog once so every device reads live from Firestore.</p><button class="btn btn-primary" id="seedFbBtn" style="margin-top:10px">${icon('database')} Initialize Firestore catalog</button></div>` : '') + `
      <div class="stats">
        <div class="stat">${icon('laptop')}<small>Total products</small><b>${P.length}</b></div>
        <div class="stat bad">${icon('x')}<small>Out of stock</small><b>${out.length}</b></div>
        <div class="stat warn">${icon('bolt')}<small>Low stock (≤${lowAt()})</small><b>${low.length}</b></div>
        <div class="stat">${icon('database')}<small>Stock value</small><b>${fmt(value)}</b><small style="letter-spacing:0;text-transform:none">${units} units</small></div>
      </div>
      <div class="panel"><h2>Low stock & out of stock alerts <small class="hint">Tap + when new stock arrives</small></h2>
        <div class="rows">${[...out, ...low].map(rowHTML).join('') || '<p class="hint">All products are well stocked. 🎉</p>'}</div></div>
      <div class="panel"><h2>Quick actions</h2><div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" data-view="settings">${icon('sparkles')} Edit offer banner</button>
        <button class="btn" data-view="products">${icon('laptop')} Manage all products</button>
        <button class="btn" data-view="backup">${icon('database')} Backup data</button></div></div>`;
    const seedBtn = $('#seedFbBtn');
    if (seedBtn) {
      seedBtn.addEventListener('click', async () => {
        seedBtn.disabled = true;
        try { await Store.seedToFirestore(); D = Store.get(); toast(`${icon('check')} Catalog published to Firebase Firestore!`); render(); }
        catch (err) { handleErr(err); seedBtn.disabled = false; }
      });
    }
  }

  /* ---------- products ---------- */
  function rowHTML(p) {
    const s = stockInfo(p.stock), cat = D.categories.find(c => c.id === p.category);
    return `<div class="row" data-id="${esc(p.id)}">
      <img src="${esc((p.images || [])[0] || 'favicon.svg')}" alt="" loading="lazy">
      <div><b>${esc(p.name)}</b><small>${esc(p.brand)} · ${esc(cat ? cat.name : p.category)} · ${fmt(p.price)} <s style="color:var(--dim)">${p.mrp > p.price ? fmt(p.mrp) : ''}</s> ${disc(p.mrp, p.price) ? `<span style="color:var(--ok)">-${disc(p.mrp, p.price)}%</span>` : ''}</small>
        <div class="tags">${(p.tags || []).map(t => `<span class="badge ${t}">${t === 'hot' ? 'Hot deal' : t}</span>`).join('')}</div></div>
      <div class="stepper"><button data-st="-1" aria-label="Stock minus one">${icon('minus')}</button><input data-stset value="${p.stock}" inputmode="numeric" aria-label="Stock for ${esc(p.name)}"><button data-st="1" aria-label="Stock plus one">${icon('plus')}</button><span class="stock ${s.cls}">${s.text}</span></div>
      <div class="row-actions"><button class="btn btn-sm" data-edit>Edit</button><button class="btn btn-sm btn-danger" data-del aria-label="Delete ${esc(p.name)}">Delete</button></div>
    </div>`;
  }
  function renderProducts(m) {
    m.innerHTML = top('Products & stock', `${D.products.length} products. Use + / − for stock. Customers see it live.`, `<button class="btn btn-sm btn-primary" data-new>${icon('plus')} Add product</button>`) + `
      <div class="filters-row"><label class="search">${icon('search')}<input id="pq" type="search" placeholder="Search products" value="${esc(pq)}"></label>
      <select class="select" id="pcat"><option value="all">All categories</option>${D.categories.map(c => `<option value="${esc(c.id)}" ${pcat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__out" ${pcat === '__out' ? 'selected' : ''}>Only out of stock</option></select></div>
      <div class="rows" id="prodRows"></div>`;
    fillRows();
    $('#pq').addEventListener('input', (e) => { pq = e.target.value; fillRows(); });
    $('#pcat').addEventListener('change', (e) => { pcat = e.target.value; fillRows(); });
  }
  function fillRows() {
    const q = pq.trim().toLowerCase();
    const list = D.products.filter(p => (pcat === 'all' || p.category === pcat || (pcat === '__out' && p.stock <= 0)) && (!q || (p.name + ' ' + p.brand).toLowerCase().includes(q)));
    $('#prodRows').innerHTML = list.map(rowHTML).join('') || '<p class="hint">No products found.</p>';
  }
  async function changeStock(id, delta, set) {
    const row = $(`.row[data-id="${CSS.escape(id)}"]`);
    const p = D.products.find(x => x.id === id);
    // optimistic UI
    const next = set !== undefined ? Math.max(0, set) : Math.max(0, (p.stock || 0) + delta);
    if (row) { $('[data-stset]', row).value = next; const s = stockInfo(next); const el = $('.stock', row); el.className = 'stock ' + s.cls; el.textContent = s.text; }
    try { const v = set !== undefined ? await Store.setStock(id, set) : await Store.changeStock(id, delta); D = Store.get(); toast(`${icon('check')} ${esc(p.name.split('(')[0].trim())}: stock ${v}`); if (view === 'dashboard') render(); }
    catch (e) { handleErr(e); D = Store.get(); render(); }
  }
  document.addEventListener('click', async (e) => {
    const st = e.target.closest('[data-st]'); if (st) { changeStock(st.closest('.row').dataset.id, Number(st.dataset.st)); return; }
    if (e.target.closest('[data-new]')) { openEditor(null); return; }
    const ed = e.target.closest('[data-edit]'); if (ed) { openEditor(ed.closest('.row').dataset.id); return; }
    const del = e.target.closest('[data-del]');
    if (del) {
      const id = del.closest('.row') ? del.closest('.row').dataset.id : del.dataset.del;
      const p = D.products.find(x => x.id === id);
      if (!confirm(`Delete "${p.name}"? This cannot be undone (export a backup first if unsure).`)) return;
      const next = clone(D); next.products = next.products.filter(x => x.id !== id);
      if (await persist(next, 'Product deleted')) { closeEditor(); render(); }
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-stset]')) { const v = Math.max(0, Math.floor(Number(e.target.value) || 0)); changeStock(e.target.closest('.row').dataset.id, 0, v); }
  });

  /* ---------- product editor ---------- */
  let edImgs = [], edId = null;
  function openEditor(id) {
    edId = id; const p = id ? D.products.find(x => x.id === id) : { name: '', brand: '', category: D.categories[0] ? D.categories[0].id : '', mrp: '', price: '', stock: 1, tags: [], specs: {}, highlights: [], desc: '', images: [], ram: '', ssd: '' };
    edImgs = (p.images || []).slice();
    $('#editor').innerHTML = `
      <h2 id="edTitle">${id ? 'Edit product' : 'Add product'} <button class="btn btn-icon" data-edclose aria-label="Close">${icon('x')}</button></h2>
      <form class="form" id="edForm">
        <label class="field full">Product name<input name="name" required value="${esc(p.name)}" placeholder="e.g. HP 15s Laptop (Ryzen 5)"></label>
        <label class="field">Brand<input name="brand" required value="${esc(p.brand)}" placeholder="HP, Dell, Lenovo…" list="brandOpts"></label>
        <datalist id="brandOpts">${[...new Set(D.products.map(x => x.brand))].map(b => `<option value="${esc(b)}">`).join('')}</datalist>
        <label class="field">Category<select name="category">${D.categories.map(c => `<option value="${esc(c.id)}" ${p.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field">MRP (₹)<input name="mrp" type="number" min="0" inputmode="numeric" required value="${esc(p.mrp)}"></label>
        <label class="field">Selling price (₹)<input name="price" type="number" min="0" inputmode="numeric" required value="${esc(p.price)}"></label>
        <label class="field">Stock (units)<input name="stock" type="number" min="0" inputmode="numeric" required value="${esc(p.stock)}"></label>
        <div class="disc-preview" id="discPrev">Discount: ${disc(p.mrp, p.price)}%</div>
        <label class="field">RAM in GB (for filters)<input name="ram" type="number" min="0" inputmode="numeric" value="${esc(p.ram || '')}" placeholder="e.g. 16"></label>
        <label class="field">SSD in GB (for filters)<input name="ssd" type="number" min="0" inputmode="numeric" value="${esc(p.ssd || '')}" placeholder="e.g. 512 (1 TB = 1024)"></label>
        <div class="field full">Tags<div class="checks">${TAGS.map(([t, n]) => `<label class="check"><input type="checkbox" name="tag" value="${t}" ${(p.tags || []).includes(t) ? 'checked' : ''}> ${n}</label>`).join('')}</div></div>
        <label class="field full">Key highlights (shown on card, comma separated)<input name="highlights" value="${esc((p.highlights || []).join(', '))}" placeholder="Ryzen 5, 16GB RAM, 512GB SSD, 15.6&quot; FHD"></label>
        <label class="field full">Full specs (one per line, "Name: value")<textarea name="specs" rows="6" placeholder="Processor: Intel Core i5-12450H&#10;RAM: 16 GB DDR5">${esc(Object.entries(p.specs || {}).map(([k, v]) => k + ': ' + v).join('\n'))}</textarea></label>
        <label class="field full">Short description<textarea name="desc" rows="2">${esc(p.desc || '')}</textarea></label>
        <div class="field full">Photos <span class="hint">First photo is the main one. Upload from phone/computer (auto-compressed) or paste an image link.</span>
          <div class="img-list" id="imgList"></div>
          <div class="img-add"><button type="button" class="btn btn-sm" id="upBtn">${icon('plus')} Upload photos</button><input type="url" id="imgUrl" placeholder="https://… image link"><button type="button" class="btn btn-sm" id="addUrl">Add link</button></div>
        </div>
        <div class="sticky-save full">${id ? `<button type="button" class="btn btn-danger" data-del="${esc(id)}">Delete</button>` : ''}<button type="button" class="btn" data-edclose>Cancel</button><button type="submit" class="btn btn-primary">${icon('check')} Save product</button></div>
      </form>`;
    renderImgs();
    $('#editorModal').classList.add('open'); document.body.style.overflow = 'hidden';
    const f = $('#edForm');
    const upd = () => { $('#discPrev').textContent = `Discount: ${disc(Number(f.mrp.value), Number(f.price.value))}%`; };
    f.mrp.addEventListener('input', upd); f.price.addEventListener('input', upd);
    $('#upBtn').addEventListener('click', () => $('#imgFile').click());
    $('#addUrl').addEventListener('click', () => { const u = $('#imgUrl').value.trim(); if (!/^https?:\/\//.test(u)) { toast('Paste a full image link starting with https://', true); return; } edImgs.push(u); $('#imgUrl').value = ''; renderImgs(); });
    f.addEventListener('submit', saveEditor);
    setTimeout(() => f.name.focus(), 60);
  }
  function renderImgs() {
    $('#imgList').innerHTML = edImgs.map((u, i) => `<div class="img-item">${i === 0 ? '<span class="first">MAIN</span>' : ''}<img src="${esc(u)}" alt="">
      <div class="acts">${i > 0 ? `<button type="button" data-imgmain="${i}">Make main</button>` : '<span></span>'}<button type="button" data-imgdel="${i}">Remove</button></div></div>`).join('') || '<p class="hint">No photos yet.</p>';
  }
  document.addEventListener('click', (e) => {
    const mn = e.target.closest('[data-imgmain]'); if (mn) { const i = Number(mn.dataset.imgmain); edImgs.unshift(edImgs.splice(i, 1)[0]); renderImgs(); }
    const dl = e.target.closest('[data-imgdel]'); if (dl) { edImgs.splice(Number(dl.dataset.imgdel), 1); renderImgs(); }
    if (e.target.closest('[data-edclose]') || e.target.id === 'editorModal') closeEditor();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#editorModal').classList.contains('open')) closeEditor(); });
  function closeEditor() { $('#editorModal').classList.remove('open'); document.body.style.overflow = ''; }
  function compress(file, max = 1000, q = 0.8) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => { const img = new Image(); img.onload = () => {
        const sc = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas');
        c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', q)); }; img.onerror = () => rej(new Error('Not an image')); img.src = r.result; };
      r.onerror = () => rej(r.error); r.readAsDataURL(file);
    });
  }
  $('#imgFile').addEventListener('change', async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) {
      try { toast('Uploading photo…'); const dataUrl = await compress(f); const url = await Store.uploadImage(dataUrl); edImgs.push(url); renderImgs(); toast(`${icon('check')} Photo added`); }
      catch (err) { handleErr(err); }
    }
  });
  async function saveEditor(e) {
    e.preventDefault(); const f = e.target;
    const mrp = Math.round(Number(f.mrp.value) || 0), price = Math.round(Number(f.price.value) || 0);
    if (price > mrp) { if (!confirm('Selling price is higher than MRP. Save anyway?')) return; }
    const specs = {}; f.specs.value.split('\n').forEach(l => { const i = l.indexOf(':'); if (i > 0) { const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim(); if (k && v) specs[k] = v; } });
    const prod = {
      id: edId || ('p' + Date.now().toString(36)), name: f.name.value.trim(), brand: f.brand.value.trim(), category: f.category.value,
      mrp, price, stock: Math.max(0, Math.floor(Number(f.stock.value) || 0)), tags: $$('input[name=tag]:checked', f).map(x => x.value),
      highlights: f.highlights.value.split(',').map(s => s.trim()).filter(Boolean).slice(0, 6), specs, desc: f.desc.value.trim(),
      ram: Number(f.ram.value) || null, ssd: Number(f.ssd.value) || null, images: edImgs.slice(),
    };
    const next = clone(D);
    if (edId) { const i = next.products.findIndex(x => x.id === edId); prod.createdAt = next.products[i].createdAt; next.products[i] = prod; }
    else { prod.createdAt = Date.now(); next.products.unshift(prod); }
    if (await persist(next, edId ? 'Product updated. Live now.' : 'Product added. Live now.')) { closeEditor(); render(); }
  }

  /* ---------- categories ---------- */
  function renderCats(m) {
    const count = (id) => D.products.filter(p => p.category === id).length;
    m.innerHTML = top('Categories', 'Shown as chips on the shop. Rename, change icon, reorder or add new ones.', `<button class="btn btn-sm btn-primary" id="addCat">${icon('plus')} Add category</button>`) + `
      <div class="rows" id="catRows">${D.categories.map((c, i) => `<div class="cat-row" data-i="${i}">
        <input data-k="name" value="${esc(c.name)}" aria-label="Category name">
        <select data-k="icon" aria-label="Icon">${ICONS.map(n => `<option ${c.icon === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <div class="row-actions"><button class="btn btn-sm" data-cup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button><button class="btn btn-sm" data-cdel="${i}">Delete <small>(${count(c.id)})</small></button></div></div>`).join('')}</div>
      <div class="sticky-save"><button class="btn btn-primary" id="saveCats">${icon('check')} Save categories</button></div>`;
    $('#addCat').addEventListener('click', () => { const next = clone(D); readCats(next); next.categories.push({ id: 'c' + Date.now().toString(36), name: 'New category', icon: 'tag' }); D = next; renderCats(m); });
    $('#saveCats').addEventListener('click', async () => { const next = clone(D); readCats(next); if (await persist(next, 'Categories saved')) renderCats(m); });
    $$('[data-cup]').forEach(b => b.addEventListener('click', () => { const i = Number(b.dataset.cup); const next = clone(D); readCats(next); [next.categories[i - 1], next.categories[i]] = [next.categories[i], next.categories[i - 1]]; D = next; renderCats(m); }));
    $$('[data-cdel]').forEach(b => b.addEventListener('click', () => {
      const i = Number(b.dataset.cdel), c = D.categories[i];
      if (count(c.id)) { toast(`Move or delete the ${count(c.id)} product(s) in "${esc(c.name)}" first`, true); return; }
      const next = clone(D); readCats(next); next.categories.splice(i, 1); D = next; renderCats(m); toast('Removed. Press Save to apply.');
    }));
  }
  function readCats(next) { $$('#catRows .cat-row').forEach(r => { const c = next.categories[Number(r.dataset.i)]; if (!c) return; c.name = $('[data-k=name]', r).value.trim() || c.name; c.icon = $('[data-k=icon]', r).value; }); }

  /* ---------- services ---------- */
  function renderServices(m) {
    m.innerHTML = top('Services', 'Each service gets a “Book on WhatsApp” button. Charges are optional; leave empty to hide.', `<button class="btn btn-sm btn-primary" id="addSvc">${icon('plus')} Add service</button>`) + `
      <div class="rows" id="svcRows">${D.services.map((s, i) => `<div class="svc-row" data-i="${i}">
        <div class="two"><input data-k="name" value="${esc(s.name)}" aria-label="Service name" placeholder="Service name"><input data-k="price" value="${esc(s.price || '')}" aria-label="Charges" placeholder="Charges (optional) e.g. From ₹299">
        <select data-k="icon" aria-label="Icon">${ICONS.map(n => `<option ${s.icon === n ? 'selected' : ''}>${n}</option>`).join('')}</select><button class="btn btn-sm btn-danger" data-sdel="${i}">Delete</button></div>
        <textarea data-k="desc" rows="2" aria-label="Description">${esc(s.desc)}</textarea></div>`).join('')}</div>
      <div class="sticky-save"><button class="btn btn-primary" id="saveSvc">${icon('check')} Save services</button></div>`;
    const read = (next) => $$('#svcRows .svc-row').forEach(r => { const s = next.services[Number(r.dataset.i)]; ['name', 'price', 'icon', 'desc'].forEach(k => s[k] = $(`[data-k=${k}]`, r).value.trim()); });
    $('#addSvc').addEventListener('click', () => { const next = clone(D); read(next); next.services.push({ id: 's' + Date.now().toString(36), name: 'New service', desc: 'Describe the service', price: '', icon: 'wrench' }); D = next; renderServices(m); });
    $$('[data-sdel]').forEach(b => b.addEventListener('click', () => { const next = clone(D); read(next); next.services.splice(Number(b.dataset.sdel), 1); D = next; renderServices(m); toast('Removed. Press Save to apply.'); }));
    $('#saveSvc').addEventListener('click', async () => { const next = clone(D); read(next); if (await persist(next, 'Services saved')) renderServices(m); });
  }

  /* ---------- settings ---------- */
  function renderSettings(m) {
    const s = D.settings;
    const F = (k, label, type = 'text', extra = '') => `<label class="field${extra}">${label}<input name="${k}" type="${type}" value="${esc(s[k] == null ? '' : s[k])}"></label>`;
    const T = (k, label) => `<label class="field full">${label}<textarea name="${k}" rows="2">${esc(s[k] || '')}</textarea></label>`;
    const SW = (k, label, sub) => `<div class="toggle full"><span>${label}<small>${sub}</small></span><label class="switch"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}><i></i><span class="sr">${label}</span></label></div>`;
    m.innerHTML = top('Shop info & banner', 'Everything customers read on the website.') + `
      <form class="panel form" id="setForm">
        <h2 class="full">Offer banner & hero</h2>
        ${SW('offerActive', 'Show offer banner', 'The scrolling strip at the top of the website')}
        ${T('offerText', 'Offer banner text')}
        ${F('heroKicker', 'Hero small line', 'text', ' full')}
        ${F('heroTitle', 'Hero headline (big text)', 'text', ' full')}
        ${T('heroSub', 'Hero sub-text')}
        <h2 class="full" style="margin-top:10px">Shop details</h2>
        ${F('shopName', 'Shop name')}${F('shortName', 'Short name (header)')}
        ${F('phone', 'Call number (shown)', 'tel')}${F('whatsapp', 'WhatsApp number (country code, digits only)', 'tel')}
        ${F('address', 'Address')}${F('mapQuery', 'Google Maps search (shop name + area)')}
        ${F('timing', 'Timing', 'text', ' full')}
        ${F('instagram', 'Instagram link', 'url', ' full')}
        <h2 class="full" style="margin-top:10px">Stock display</h2>
        ${SW('showOutOfStock', 'Show out-of-stock products', 'Off = sold-out items are hidden from customers')}
        ${F('lowStockAt', '“Only N left!” warning when stock is at or below', 'number')}
        <div class="sticky-save full"><button class="btn btn-primary" type="submit">${icon('check')} Save shop info</button></div>
      </form>`;
    $('#setForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target; const next = clone(D);
      ['offerText', 'heroKicker', 'heroTitle', 'heroSub', 'shopName', 'shortName', 'phone', 'address', 'mapQuery', 'timing', 'instagram'].forEach(k => next.settings[k] = f[k].value.trim());
      next.settings.whatsapp = f.whatsapp.value.replace(/\D/g, '');
      if (next.settings.whatsapp.length < 11) { toast('WhatsApp number needs the country code, e.g. 919307643461', true); return; }
      next.settings.offerActive = f.offerActive.checked; next.settings.showOutOfStock = f.showOutOfStock.checked;
      next.settings.lowStockAt = Math.max(0, Math.floor(Number(f.lowStockAt.value) || 0));
      await persist(next, 'Shop info saved. Live now.');
    });
  }

  /* ---------- backup ---------- */
  function renderBackup(m) {
    const isFb = Store.mode === 'firebase';
    m.innerHTML = top('Backup & security', '') + `
      <div class="panel"><h2>Backup</h2><p class="hint">Download all products, prices, stock, categories, services and shop info as one file. Keep it safe; you can restore it any time.</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px"><button class="btn btn-primary" id="exportBtn">${icon('database')} Export backup (.json)</button><button class="btn" id="importBtn">${icon('plus')} Import backup</button></div></div>
      ${isFb ? '' : `<div class="panel"><h2>Change admin PIN</h2>
        <form id="pinForm" style="display:flex;gap:10px;flex-wrap:wrap;align-items:end"><label class="field">New PIN (4–8 digits)<input id="newPin" class="pin-input" type="password" inputmode="numeric" maxlength="8" required style="width:200px"></label><button class="btn" type="submit">Change PIN</button></form></div>`}
      <div class="panel"><h2>Reset demo data</h2><p class="hint">Puts back the original sample products, prices and stock. Your edits will be lost (export a backup first).</p>
        <button class="btn btn-danger" id="resetBtn" style="margin-top:12px">Reset demo data</button></div>
      <div class="panel"><h2>Where is the data stored?</h2><p class="hint">${isFb
        ? 'In your Firebase Cloud Firestore database, synced in real time across every phone and computer. Admin edits require Google Sign-In enforced by Firestore security rules.'
        : Store.mode === 'cloud'
          ? 'In a small online database that comes with this website. Every phone and computer sees the same products and stock. Admin writes need the email + PIN, checked on the server.'
          : 'Demo mode: in this browser only (localStorage), because the server could not be reached. Changes show instantly here but not on other devices.'}</p></div>`;
    $('#exportBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(D, null, 1)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `yida-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
    $('#importBtn').addEventListener('click', () => $('#importFile').click());
    const pf = $('#pinForm');
    if (pf) pf.addEventListener('submit', async (e) => { e.preventDefault(); const v = $('#newPin').value.trim(); if (!/^\d{4,8}$/.test(v)) { toast('PIN must be 4 to 8 digits', true); return; } try { await Store.changePin(v); $('#newPin').value = ''; toast(`${icon('check')} PIN changed. Use the new PIN next time.`); } catch (err) { handleErr(err); } });
    $('#resetBtn').addEventListener('click', async () => { if (!confirm('Reset all products, stock and shop info to the original demo data?')) return; try { await Store.reset(); D = Store.get(); toast(`${icon('check')} Demo data restored`); render(); } catch (err) { handleErr(err); } });
  }
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || !Array.isArray(d.products) || !d.settings || !Array.isArray(d.categories)) throw new Error('This file is not a YIDA Computers backup');
      if (!confirm(`Import ${d.products.length} products from this backup? Current data will be replaced.`)) return;
      d.services = d.services || []; d.reviews = d.reviews || D.reviews;
      if (await persist(d, 'Backup imported')) render();
    } catch (err) { toast(esc(err.message), true); }
  });

  /* ---------- start ---------- */
  (async function start() {
    try { D = await Store.init(); } catch (e) { $('#lErr').textContent = 'Could not load data. Check internet and refresh.'; return; }
    if (Store.mode === 'firebase') {
      $('#lNote').textContent = 'Secured by Firebase Authentication (Google Sign-In) & Cloud Firestore security rules.';
      Store.onAuthChange(({ isAdmin }) => {
        if (isAdmin && $('#appView').hidden) showApp();
        else if (!isAdmin && !$('#appView').hidden) showLogin();
      });
    } else if (Store.mode !== 'cloud') {
      $('#lNote').textContent = 'Demo mode: the server is not reachable, so data stays in this browser. The first PIN you enter here becomes this browser’s PIN.';
    }
    Store.onChange((d, why) => { D = d; if (!$('#appView').hidden && !$('#editorModal').classList.contains('open') && why !== 'stock' && why !== 'save') { render(); toast('Updated from another device'); } });
    if (Store.isAdmin()) showApp(); else showLogin();
  })();
})();
