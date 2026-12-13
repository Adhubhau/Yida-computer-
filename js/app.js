/* app.js v5 — YIDA Computers storefront.
 * Live Firebase catalog with safe URL & image validation, XSS-safe DOM rendering,
 * accurate cart badge & stock clamping, full category visibility, and PWA install/offline support.
 */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const RM = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SAVE = !!(navigator.connection && navigator.connection.saveData);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (n, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const fmt = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const disc = (p) => (Number(p.mrp) > Number(p.price) && Number(p.mrp) > 0) ? Math.round((p.mrp - p.price) / p.mrp * 100) : 0;
  const SITE_URL = location.origin + location.pathname.replace(/index\.html$/, '');
  const mq = (q) => window.matchMedia(q).matches;
  const isApp = () => mq('(max-width:860px)');

  let D = null, lastStock = {}, view = 'home', curHash = null;
  const scrollMem = {};
  const st = { cat: 'all', q: '', brandQ: '', deals: false, sort: 'rel', brands: new Set(), ram: new Set(), ssd: new Set(), pmin: 0, pmax: 0, inStock: false, disc: 0 };

  // Migrate legacy cart & customer keys seamlessly without losing existing customer state
  function readJsonStorage(primaryKey, legacyKey, fallback) {
    try {
      const raw = localStorage.getItem(primaryKey) || localStorage.getItem(legacyKey);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  let cart = Array.isArray(readJsonStorage('yida_cart', 'atoz_cart', [])) ? readJsonStorage('yida_cart', 'atoz_cart', []) : [];
  let cust = readJsonStorage('yida_cust', 'atoz_cust', {});

  const S = () => D.settings || {};
  const formatTelHref = (raw, fallback) => {
    const digits = String(raw || fallback || '').replace(/\D/g, '');
    if (!digits) return '#';
    const e164 = digits.length === 10 ? `+91${digits}` : (digits.startsWith('91') && digits.length === 12 ? `+${digits}` : `+${digits}`);
    return safeExternalUrl(`tel:${e164}`, { allowedProtocols: ['tel:'], allowRelative: false, fallback: '#' });
  };
  const salesPhoneText = () => String(S().phone || '9921949444').trim() || '9921949444';
  const servicePhoneText = () => String(S().servicePhone || '9607949444').trim() || '9607949444';
  const waNum = () => String(S().whatsapp || '919921949444').replace(/\D/g, '') || '919921949444';
  const safeExternalUrl = (url, opts) => {
    if (window.YidaImageValidation && typeof window.YidaImageValidation.safeUrl === 'function') {
      return window.YidaImageValidation.safeUrl(url, opts);
    }
    const raw = String(url == null ? '' : url).trim();
    if (!raw || /^(?:javascript:|vbscript:|data:|blob:|file:|\/\/)/i.test(raw) || /[\u0000-\u001f<>"'`]/.test(raw)) return '';
    return raw;
  };
  const waCatalogUrl = () => safeExternalUrl(S().whatsappCatalog || 'https://wa.me/c/919921949444', { allowedProtocols: ['https:'], allowRelative: false, fallback: 'https://wa.me/c/919921949444' });
  const waLink = (text) => safeExternalUrl(`https://wa.me/${waNum()}?text=${encodeURIComponent(text)}`, { allowedProtocols: ['https:'], allowRelative: false, fallback: waCatalogUrl() });
  const salesTelHref = () => formatTelHref(salesPhoneText(), '9921949444');
  const serviceTelHref = () => formatTelHref(servicePhoneText(), '9607949444');
  const prodById = (id) => (D.products || []).find((p) => p.id === id);
  const catName = (id) => ((D.categories || []).find((c) => c.id === id) || {}).name || id;
  const visible = (p) => S().showOutOfStock !== false || Number(p.stock) > 0;
  const lowAt = () => Number(S().lowStockAt || 3);
  const safeImg = (u) => {
    if (window.YidaImageValidation) return window.YidaImageValidation.safeRenderImageUrl(u, 'favicon.svg');
    const s = String(u == null ? '' : u).trim();
    if (!s || /^(?:data:|javascript:|vbscript:|blob:|http:\/\/|\/api\/image\/)/i.test(s) || s.includes('..')) return 'favicon.svg';
    return s;
  };
  const img0 = (p) => safeImg((p.images || [])[0] || 'favicon.svg');
  const shopName = () => S().shopName || 'Yida Computers';
  const firmName = () => S().firmName || 'Intus Infotech';

  function stockInfo(p) {
    const n = Number(p.stock) || 0;
    if (n <= 0) return { cls: 'out', text: 'Out of stock' };
    if (n <= lowAt()) return { cls: 'low', text: `Only ${n} left` };
    return { cls: 'in', text: `In stock: ${n}` };
  }
  function specLine(p) {
    if (p.highlights && p.highlights.length) return p.highlights.slice(0, 3).join(' · ');
    return Object.values(p.specs || {}).slice(0, 2).join(' · ');
  }

  // XSS-safe toast (uses DOM nodes, never injects untrusted HTML)
  function toast(text, { iconName = '', linkHref = '', linkText = '' } = {}) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = '';
    if (iconName && /^[a-z0-9-]+$/.test(iconName)) {
      const sp = document.createElement('span');
      sp.innerHTML = icon(iconName);
      t.appendChild(sp);
    }
    t.appendChild(document.createTextNode(String(text || '')));
    if (linkHref && linkText) {
      const safeHref = safeExternalUrl(linkHref, { allowedProtocols: ['https:', 'http:'], allowRelative: true, fallback: '' });
      if (safeHref) {
        const a = document.createElement('a');
        a.href = safeHref;
        a.textContent = linkText;
        t.appendChild(a);
      }
    }
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2800);
  }

  function productMsg(p, qty) {
    return `Hello ${shopName()}! 👋\nI want to order:\n\n*${p.name}*\nQty: ${qty}\nPrice: ${fmt(p.price)} each${qty > 1 ? `\nTotal: ${fmt(p.price * qty)}` : ''}\n\nLink: ${SITE_URL}#p=${encodeURIComponent(p.id)}\n\nIs it available?`;
  }

  /* ---------- settings → page ---------- */
  function applySettings() {
    const s = {
      shopName: 'Yida Computers',
      shortName: 'Yida Computers',
      brandSubtitle: 'Yida · By Intus Infotech',
      firmName: 'Intus Infotech',
      gstin: '27ADEPW8378E1ZY',
      phone: '9921949444',
      servicePhone: '9607949444',
      whatsappCatalog: 'https://wa.me/c/919921949444',
      ...S(),
    };
    $$('[data-s]').forEach((el) => {
      const k = el.dataset.s;
      if (s[k] != null && el.textContent !== String(s[k])) el.textContent = s[k];
    });
    const salesHref = salesTelHref();
    const svcHref = serviceTelHref();
    const catalogUrl = waCatalogUrl();
    $$('[data-href="tel"],[data-href="tel-sales"]').forEach((a) => { a.href = salesHref; });
    $$('[data-href="tel-service"]').forEach((a) => { a.href = svcHref; });
    $$('[data-wa-catalog]').forEach((a) => { a.href = catalogUrl; });
    $$('[data-wa]').forEach((a) => { a.href = catalogUrl; });

    const ig = $('#instaLink');
    if (ig) {
      const cleanIg = safeExternalUrl(s.instagram || '', { allowedProtocols: ['https:', 'http:'], allowRelative: false, fallback: '' });
      if (cleanIg) { ig.href = cleanIg; ig.hidden = false; }
      else { ig.hidden = true; }
    }

    const addr = String(s.address || '').trim();
    const timing = String(s.timing || '').trim();
    const mapQ = String(s.mapQuery || '').trim();
    const addrRow = $('#addrRow'); if (addrRow) addrRow.hidden = !addr;
    const timingRow = $('#timingRow'); if (timingRow) timingRow.hidden = !timing;
    const ftrAddr = $('#ftrAddr'); if (ftrAddr) ftrAddr.hidden = !addr;
    const ftrTiming = $('#ftrTiming'); if (ftrTiming) ftrTiming.hidden = !timing;

    const mapWrap = $('#mapWrap');
    const mf = $('#mapFrame');
    const dir = $('#dirBtn');
    if (mapQ) {
      const q = encodeURIComponent(mapQ);
      const want = `https://www.google.com/maps?q=${q}&output=embed`;
      if (mf && mf.getAttribute('src') !== want) mf.src = want;
      if (mapWrap) mapWrap.hidden = false;
      if (dir) { dir.href = `https://www.google.com/maps/search/?api=1&query=${q}`; dir.hidden = false; }
    } else {
      if (mapWrap) mapWrap.hidden = true;
      if (dir) dir.hidden = true;
    }

    const bar = $('#offerBar');
    const on = !!(s.offerActive && s.offerText);
    bar.hidden = !on;
    if (on) {
      const [a, ...b] = String(s.offerText).split(':');
      $('#offerText').innerHTML = b.length ? `<b>${esc(a)}:</b>${esc(b.join(':'))}` : esc(s.offerText);
    }
    $('#yr').textContent = new Date().getFullYear();
  }

  /* ---------- category strip (all active categories visible) ---------- */
  function catImg(cid) {
    const list = D.products.filter((p) => p.category === cid && visible(p));
    const p = list.find((x) => (x.tags || []).includes('featured') && x.images && x.images[0]) || list.find((x) => x.images && x.images[0]);
    return p ? img0(p) : 'favicon.svg';
  }
  function catItems(includeService = true) {
    const cats = D.categories || [];
    return `<a class="cat cat-all" href="#shop"><i>${icon('grid')}</i><b>All</b></a>` +
      cats.map((c) => `<a class="cat" href="#shop/${encodeURIComponent(c.id)}"><i><img src="${esc(catImg(c.id))}" alt="" loading="lazy" width="64" height="64"></i><b>${esc(c.name)}</b></a>`).join('') +
      (includeService ? `<a class="cat cat-svc" href="#services"><i>${icon('wrench')}</i><b>Service</b></a>` : '');
  }
  function renderCats() { $('#catsIn').innerHTML = catItems(true); }

  /* ---------- banner carousel ---------- */
  const bn = { i: 0, n: 0, timer: null, paused: false };
  function bannerSlides() {
    const s = S(), slides = [];
    const minIn = (cid) => { const l = D.products.filter((p) => p.category === cid && visible(p)); return l.length ? Math.min(...l.map((p) => p.price)) : 0; };
    const pick = (cid) => { const l = D.products.filter((p) => p.category === cid && visible(p)); return l.find((x) => (x.tags || []).includes('featured')) || l[0]; };
    if (s.offerActive && s.offerText) {
      const [a, ...b] = String(s.offerText).split(':');
      slides.push({ bg: '#0f4cc4', kick: s.brandSubtitle || 'YIDA · BY INTUS INFOTECH', title: b.length ? a.trim() : 'Live Store Offers', sub: b.length ? b.join(':').trim() : s.offerText, video: true, href: '#deals', cta: 'Shop the deals' });
    } else {
      slides.push({ bg: '#0f4cc4', kick: s.heroKicker || 'Yida · By Intus Infotech', title: s.heroTitle || 'Power up with the right machine.', sub: s.heroSub || '', video: true, href: '#shop', cta: 'Shop now' });
    }
    const g = pick('gaming');
    if (g) slides.push({ bg: '#1d2a52', kick: 'GAMING', title: 'Gaming laptops & custom rigs', sub: 'RTX graphics, high-refresh screens, built and tested by Yida Computers.', price: minIn('gaming'), img: img0(g), href: '#shop/gaming', cta: 'Explore gaming' });
    const l = pick('laptops');
    if (l) slides.push({ bg: '#b4380a', kick: 'LAPTOPS', title: 'Laptops for college & work', sub: `${D.products.filter((p) => p.category === 'laptops' && visible(p)).length} models from HP, Lenovo, Dell, ASUS, Apple and more.`, price: minIn('laptops'), img: img0(l), href: '#shop/laptops', cta: 'See all laptops' });
    const sv = (D.services || [])[0];
    if (sv) slides.push({ bg: '#0b6b5a', kick: 'SERVICE DESK · ' + servicePhoneText(), title: sv.name, sub: sv.desc, priceText: sv.price, img: 'img/s/repair.webp', href: '#services', cta: 'View services' });
    return slides;
  }
  let lastHeroSmall = null;
  function renderBanner() {
    const slides = bannerSlides(); bn.n = slides.length;
    const vid = !RM && !SAVE;
    const small = mq('(max-width:600px)');
    lastHeroSmall = small;
    const vWebm = small ? 'video/hero-720.webm' : 'video/hero-1920.webm';
    const vMp4 = small ? 'video/hero-720.mp4' : 'video/hero-1920.mp4';
    const poster = small ? 'video/hero-poster-m.jpg' : 'video/hero-poster.jpg';
    $('#bnTrack').innerHTML = slides.map((x, i) => `
      <a class="bn-slide" href="${esc(x.href)}" style="--bn:${esc(x.bg)}" aria-roledescription="slide" aria-label="${i + 1} of ${slides.length}: ${esc(x.title)}" ${i ? 'tabindex="-1"' : ''}>
        <span class="bn-media">${x.video ? (vid ? `<video class="hero-vid" muted playsinline autoplay loop preload="metadata" poster="${poster}"><source src="${vWebm}" type="video/webm"><source src="${vMp4}" type="video/mp4"></video>` : `<img src="${poster}" alt="">`) : `<img src="${esc(safeImg(x.img))}" alt="" ${i ? 'loading="lazy"' : ''}>`}</span>
        <span class="bn-copy">
          <span class="bn-kick">${icon(x.video ? 'tag' : 'sparkles')}${esc(x.kick)}</span>
          <span class="bn-title">${esc(x.title)}</span>
          ${x.sub ? `<span class="bn-sub">${esc(x.sub)}</span>` : ''}
          ${x.price ? `<span class="bn-price"><small>From</small>${fmt(x.price)}</span>` : x.priceText ? `<span class="bn-price">${esc(x.priceText)}</span>` : ''}
          <span class="bn-cta">${esc(x.cta)} ${icon('right')}</span>
        </span>
      </a>`).join('');
    $$('#bnTrack video.hero-vid').forEach((v) => {
      v.muted = true;
      v.playsInline = true;
      const p = v.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    });
    $('#bnDots').innerHTML = slides.map((_, i) => `<button type="button" aria-label="Go to banner ${i + 1}" class="${i === bn.i ? 'on' : ''}"></button>`).join('');
    bnGo(Math.min(bn.i, bn.n - 1), true);
  }
  const heroMq = window.matchMedia('(max-width:600px)');
  if (heroMq && typeof heroMq.addEventListener === 'function') {
    heroMq.addEventListener('change', (ev) => {
      if (D && lastHeroSmall !== ev.matches) renderBanner();
    });
  }
  function bnGo(i, instant) {
    bn.i = (i + bn.n) % bn.n;
    const tr = $('#bnTrack'); if (instant) tr.style.transition = 'none';
    tr.style.transform = `translateX(${-bn.i * 100}%)`;
    if (instant) { void tr.offsetWidth; tr.style.transition = ''; }
    $$('#bnDots button').forEach((b, k) => b.classList.toggle('on', k === bn.i));
    $$('.bn-slide').forEach((s, k) => { s.tabIndex = k === bn.i ? 0 : -1; });
    bnAuto();
  }
  function bnAuto() { clearTimeout(bn.timer); if (RM || bn.paused || bn.n < 2) return; bn.timer = setTimeout(() => { if (view === 'home' && document.visibilityState === 'visible') bnGo(bn.i + 1); else bnAuto(); }, 4500); }
  function bannerEvents() {
    const box = $('#banner'), tr = $('#bnTrack');
    $('#bnPrev').onclick = () => bnGo(bn.i - 1);
    $('#bnNext').onclick = () => bnGo(bn.i + 1);
    $('#bnDots').onclick = (e) => { const b = e.target.closest('button'); if (b) bnGo([...b.parentNode.children].indexOf(b)); };
    box.addEventListener('mouseenter', () => { bn.paused = true; clearTimeout(bn.timer); });
    box.addEventListener('mouseleave', () => { bn.paused = false; bnAuto(); });
    let x0 = null, y0 = 0, dx = 0, drag = false;
    box.addEventListener('pointerdown', (e) => { if (e.target.closest('.bn-arrow,.bn-dots')) return; x0 = e.clientX; y0 = e.clientY; dx = 0; drag = false; });
    box.addEventListener('pointermove', (e) => {
      if (x0 === null) return; dx = e.clientX - x0;
      if (!drag && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - y0)) { drag = true; tr.style.transition = 'none'; clearTimeout(bn.timer); }
      if (drag) tr.style.transform = `translateX(calc(${-bn.i * 100}% + ${dx}px))`;
    });
    const end = () => { if (x0 === null) return; tr.style.transition = ''; if (drag) { const w = box.offsetWidth; bnGo(bn.i + (dx < -w * .15 ? 1 : dx > w * .15 ? -1 : 0)); } x0 = null; };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end); box.addEventListener('pointerleave', end);
    box.addEventListener('click', (e) => { if (drag) { e.preventDefault(); drag = false; } }, true);
  }

  /* ---------- product cards ---------- */
  function tagHtml(p) {
    const t = (p.tags || []);
    if (t.includes('hot')) return '<span class="ptag hot">Hot deal</span>';
    if (t.includes('new')) return '<span class="ptag new">New</span>';
    if (t.includes('featured')) return '<span class="ptag">Featured</span>';
    return '';
  }
  function priceHtml(p) {
    const d = disc(p);
    return `<b>${fmt(p.price)}</b>${d ? `<s>${fmt(p.mrp)}</s><span class="off">${d}% off</span>` : ''}`;
  }
  function pcCard(p) {
    const si = stockInfo(p), out = si.cls === 'out';
    return `<article class="pc${out ? ' oos' : ''}" data-open="${esc(p.id)}" data-id="${esc(p.id)}" tabindex="0" aria-label="${esc(p.name)}, ${fmt(p.price)}">
      <div class="ph"><img src="${esc(img0(p))}" alt="${esc(p.name)}" loading="lazy" width="400" height="300">${tagHtml(p)}${out ? '<span class="oos-lbl">OUT OF STOCK</span>' : `<button type="button" class="qadd" data-add="${esc(p.id)}" aria-label="Add ${esc(p.name)} to cart">${icon('cartplus')}</button>`}</div>
      <div class="nm">${esc(p.name)}</div>
      <div class="spec">${esc(specLine(p))}</div>
      <div class="pr">${priceHtml(p)}</div>
      <div class="stk ${si.cls}" data-stock>${si.text}</div>
    </article>`;
  }
  function railHtml(id, title, sub, href, list) {
    return `<section class="rail card reveal" id="${esc(id)}" aria-labelledby="${esc(id)}T">
      <div class="rail-head"><div><h2 id="${esc(id)}T">${esc(title)}</h2>${sub ? `<span class="sec-sub">${esc(sub)}</span>` : ''}</div><a class="view-all" href="${esc(href)}">VIEW ALL</a></div>
      <div class="rail-wrap"><div class="rail-track">${list.map(pcCard).join('')}</div>
      <button type="button" class="rail-arr prev" aria-label="Scroll left" disabled>${icon('left')}</button><button type="button" class="rail-arr next" aria-label="Scroll right">${icon('right')}</button></div>
    </section>`;
  }
  const rank = (p) => (Number(p.stock) > 0 ? 0 : 100) - ((p.tags || []).includes('featured') ? 3 : 0) - ((p.tags || []).includes('hot') ? 2 : 0) - ((p.tags || []).includes('new') ? 1 : 0);
  const RAIL_TITLES = { laptops: ['Best of Laptops', 'For college, office and creators'], gaming: ['Gaming Zone', 'Gaming laptops and custom-built rigs'], desktops: ['Desktops & All-in-Ones', 'Office, home and custom builds'], refurbished: ['Certified Refurbished', 'Tested business-grade machines at low prices'] };
  function dealsList() { return D.products.filter((p) => visible(p) && disc(p) > 0).sort((a, b) => (Number(b.stock) > 0) - (Number(a.stock) > 0) || disc(b) - disc(a)).slice(0, 12); }

  function renderHome() {
    $('#dealsTrack').innerHTML = dealsList().map(pcCard).join('');
    const cats = D.categories.filter((c) => D.products.some((p) => p.category === c.id && visible(p)));
    const R = cats.map((c) => {
      const list = D.products.filter((p) => p.category === c.id && visible(p)).sort((a, b) => rank(a) - rank(b));
      const [t, sub] = RAIL_TITLES[c.id] || ['Best of ' + c.name, ''];
      return { half: list.length <= 4, html: railHtml('rail-' + c.id, t, sub, '#shop/' + encodeURIComponent(c.id), list) };
    });
    const units = []; let pend = null;
    R.forEach((r) => {
      if (!r.half) { units.push(r.html); return; }
      if (pend === null) { pend = units.length; units.push(r.html); }
      else { units[pend] = units[pend].replace('class="rail card', 'class="rail card half') + r.html.replace('class="rail card', 'class="rail card half'); pend = null; }
    });
    units.splice(Math.min(2, units.length), 0, budgetTiles());
    $('#rails').innerHTML = units.join('');
    const sv = (D.services || [])[0];
    $('#sidePromo').innerHTML = `<img src="img/s/repair.webp" alt="" loading="lazy"><div><small>SERVICE DESK · ${esc(servicePhoneText())}</small><b>${esc(sv ? sv.name : 'Laptop & PC Repair')}</b><span>${esc(sv && sv.price ? sv.price : 'Call Service Desk')}</span><br><em>Service info</em></div>`;
    renderBrands(); renderServices(); renderReviews();
    railArrows(); observeReveal();
  }
  function budgetTiles() {
    const refurbPrices = D.products.filter((p) => p.category === 'refurbished' && visible(p)).map((p) => p.price);
    const refurbMin = refurbPrices.length ? fmt(Math.min(...refurbPrices)) : '';
    const tiles = [
      { t: 'Laptops under ₹50,000', f: (p) => p.category === 'laptops' && p.price < 50000, h: '#shop/laptops?max=50000' },
      { t: 'Gaming PCs & Laptops', f: (p) => p.category === 'gaming', h: '#shop/gaming' },
      ...(refurbMin ? [{ t: 'Refurbished from ' + refurbMin, f: (p) => p.category === 'refurbished', h: '#shop/refurbished' }] : []),
      { t: 'Biggest discounts', f: (p) => disc(p) >= 30, h: '#deals' },
    ].map((x) => ({ ...x, list: D.products.filter((p) => visible(p) && x.f(p)) })).filter((x) => x.list.length);
    if (!tiles.length) return '';
    return `<section class="card sec reveal" aria-labelledby="budT"><div class="sec-head"><div><h2 id="budT">Shop by budget</h2><span class="sec-sub">Live prices from our current stock</span></div></div>
      <div class="bud-grid">${tiles.map((x) => { const p = x.list.slice().sort((a, b) => rank(a) - rank(b))[0]; return `<a class="bud" href="${esc(x.h)}"><span class="bud-ph"><img src="${esc(img0(p))}" alt="" loading="lazy"></span><b>${esc(x.t)}</b><span>${x.list.length} product${x.list.length > 1 ? 's' : ''} ${icon('right')}</span></a>`; }).join('')}</div></section>`;
  }
  function railArrows() {
    $$('.rail-wrap').forEach((w) => {
      const tr = $('.rail-track', w), pv = $('.rail-arr.prev', w), nx = $('.rail-arr.next', w);
      if (!pv) return;
      const upd = () => { pv.disabled = tr.scrollLeft < 8; nx.disabled = tr.scrollLeft + tr.clientWidth > tr.scrollWidth - 8; };
      pv.onclick = () => tr.scrollBy({ left: -tr.clientWidth * .85 });
      nx.onclick = () => tr.scrollBy({ left: tr.clientWidth * .85 });
      tr.onscroll = upd; upd();
    });
  }
  function renderBrands() {
    const by = {}; D.products.filter(visible).forEach((p) => { if (p.brand) by[p.brand] = (by[p.brand] || 0) + 1; });
    $('#brands').innerHTML = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([b, n]) => `<a class="brand" href="#brand/${encodeURIComponent(b)}">${esc(b)}<small>${n} product${n > 1 ? 's' : ''}</small></a>`).join('');
  }
  function renderServices() {
    const svcHref = serviceTelHref();
    const catUrl = waCatalogUrl();
    $('#svcGrid').innerHTML = (D.services || []).map((s) => `
      <article class="svc"><div class="svc-top"><span class="svc-ic">${icon(s.icon || 'wrench')}</span><h3>${esc(s.name)}</h3></div>
      <p>${esc(s.desc)}</p>
      <div class="svc-foot">${s.price ? `<span class="svc-price">${esc(s.price)}</span>` : '<span></span>'}
      <div class="svc-acts">
        <a class="svc-book" href="${esc(svcHref)}">${icon('headset')} CALL SERVICE</a>
        <a class="svc-book" target="_blank" rel="noopener" href="${esc(catUrl)}">${icon('wa', 'icon fill')} WHATSAPP</a>
      </div></div></article>`).join('');
  }
  function renderReviews() {
    $('#revGrid').innerHTML = (D.reviews || []).map((r) => `
      <figure class="rev"><span class="rate" aria-label="${Number(r.stars) || 5} out of 5">${Number(r.stars) || 5} ${icon('star')}</span>
      <p>${esc(r.text)}</p><figcaption><b>${esc(r.name)}</b> · Verified Customer</figcaption></figure>`).join('');
  }
  function renderFooterCats() { $('#fCats').innerHTML = D.categories.map((c) => `<a href="#shop/${encodeURIComponent(c.id)}">${esc(c.name)}</a>`).join(''); }

  /* ---------- listing: filter + sort ---------- */
  const PRICES = [0, 2000, 5000, 10000, 20000, 30000, 50000, 75000, 100000, 150000];
  const SORTS = [['rel', 'Relevance'], ['plh', 'Price -- Low to High'], ['phl', 'Price -- High to Low'], ['new', 'Newest First'], ['disc', 'Discount']];
  const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
  function hay(p) { return [p.name, p.brand, p.sku || '', catName(p.category), p.category, (p.highlights || []).join(' '), Object.values(p.specs || {}).join(' '), (p.tags || []).join(' '), p.desc].join(' ').toLowerCase(); }
  function score(p, q) {
    const ws = words(q); if (!ws.length) return 1;
    const h = hay(p), n = p.name.toLowerCase(); let sc = 0;
    for (const w of ws) { const ww = w.replace(/s$/, ''); if (!h.includes(ww)) return 0; sc += n.includes(ww) ? 3 : 1; if ((p.brand || '').toLowerCase() === w) sc += 2; if (p.category.startsWith(ww)) sc += 2; }
    return sc;
  }
  function baseList() {
    let l = D.products.filter(visible);
    if (st.cat !== 'all') l = l.filter((p) => p.category === st.cat);
    if (st.brandQ) l = l.filter((p) => p.brand === st.brandQ);
    if (st.deals) l = l.filter((p) => disc(p) > 0);
    if (st.q) l = l.filter((p) => score(p, st.q) > 0);
    return l;
  }
  function filtered() {
    let l = baseList();
    if (st.brands.size) l = l.filter((p) => st.brands.has(p.brand));
    if (st.ram.size) l = l.filter((p) => st.ram.has(String(p.ram)));
    if (st.ssd.size) l = l.filter((p) => st.ssd.has(String(p.ssd)));
    if (st.pmin) l = l.filter((p) => p.price >= st.pmin);
    if (st.pmax && st.pmax < 150000) l = l.filter((p) => p.price <= st.pmax);
    if (st.inStock) l = l.filter((p) => Number(p.stock) > 0);
    if (st.disc) l = l.filter((p) => disc(p) >= st.disc);
    const sorts = {
      rel: (a, b) => (st.q ? score(b, st.q) - score(a, st.q) : 0) || (st.deals ? disc(b) - disc(a) : 0) || rank(a) - rank(b),
      plh: (a, b) => a.price - b.price,
      phl: (a, b) => b.price - a.price,
      new: (a, b) => (b.createdAt || 0) - (a.createdAt || 0) || ((b.tags || []).includes('new') - (a.tags || []).includes('new')),
      disc: (a, b) => disc(b) - disc(a),
    };
    return l.slice().sort(sorts[st.sort] || sorts.rel);
  }
  function fCount() { return st.brands.size + st.ram.size + st.ssd.size + (st.pmin ? 1 : 0) + (st.pmax ? 1 : 0) + (st.inStock ? 1 : 0) + (st.disc ? 1 : 0); }
  function counts(key, list) { const m = {}; list.forEach((p) => { const v = p[key]; if (v !== undefined && v !== null && v !== '' && v !== 0) m[v] = (m[v] || 0) + 1; }); return m; }
  function fGroups() {
    const base = baseList(), G = [];
    const opt = (k, v, label, on, n) => `<label class="fopt"><input type="checkbox" data-f="${k}" value="${esc(v)}" ${on ? 'checked' : ''}><span>${esc(label)}</span>${n != null ? `<small>${n}</small>` : ''}</label>`;
    G.push({ id: 'cat', t: 'Category', n: st.cat !== 'all' ? 1 : 0, html: `<div class="fcats"><a data-fcat="all" class="${st.cat === 'all' ? 'on' : ''}">All products</a>${D.categories.map((c) => `<a data-fcat="${esc(c.id)}" class="${st.cat === c.id ? 'on' : ''}">${esc(c.name)}</a>`).join('')}</div>` });
    const po = (sel, isMax) => PRICES.map((v) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${v === 0 ? (isMax ? 'Max' : 'Min') : fmt(v) + (isMax && v === 150000 ? '+' : '')}</option>`).join('');
    G.push({ id: 'price', t: 'Price', n: (st.pmin || st.pmax) ? 1 : 0, html: `<div class="prange"><select data-f="pmin" aria-label="Minimum price">${po(st.pmin, false)}</select><span>to</span><select data-f="pmax" aria-label="Maximum price">${po(st.pmax, true)}</select></div>` });
    const bc = counts('brand', base); const bk = Object.keys(bc).sort((a, b) => bc[b] - bc[a]);
    if (bk.length > 1 || st.brands.size) G.push({ id: 'brand', t: 'Brand', n: st.brands.size, html: bk.map((b) => opt('brands', b, b, st.brands.has(b), bc[b])).join('') });
    const rc = counts('ram', base); const rk = Object.keys(rc).sort((a, b) => b - a);
    if (rk.length > 1 || st.ram.size) G.push({ id: 'ram', t: 'RAM', n: st.ram.size, html: rk.map((r) => opt('ram', r, r + ' GB', st.ram.has(r), rc[r])).join('') });
    const sc = counts('ssd', base); const sk = Object.keys(sc).sort((a, b) => b - a);
    if (sk.length > 1 || st.ssd.size) G.push({ id: 'ssd', t: 'Storage', n: st.ssd.size, html: sk.map((s) => opt('ssd', s, s >= 1000 ? (s / 1000) + ' TB' : s + ' GB', st.ssd.has(s), sc[s])).join('') });
    G.push({ id: 'disc', t: 'Discount', n: st.disc ? 1 : 0, html: [50, 40, 30, 20, 10].map((d) => `<label class="fopt"><input type="checkbox" data-f="disc" value="${d}" ${st.disc === d ? 'checked' : ''}><span>${d}% or more</span><small>${base.filter((p) => disc(p) >= d).length}</small></label>`).join('') });
    G.push({ id: 'avail', t: 'Availability', n: st.inStock ? 1 : 0, html: `<label class="fopt"><input type="checkbox" data-f="inStock" ${st.inStock ? 'checked' : ''}><span>Exclude out of stock</span><small>${base.filter((p) => Number(p.stock) > 0).length}</small></label>` });
    return G;
  }
  function renderFilters() {
    $('#filters').innerHTML = `<div class="f-head"><h2>Filters</h2>${fCount() || st.cat !== 'all' || st.q || st.brandQ || st.deals ? '<button type="button" class="f-clear" data-fclear>Clear all</button>' : ''}</div>` +
      fGroups().map((g) => `<div class="fsec"><h3>${esc(g.t)}</h3>${g.html}</div>`).join('');
    const n = fCount(); $('#fCount').textContent = n || '';
  }
  function listTitle() {
    if (st.q) return `Search results for “${esc(st.q)}”`;
    if (st.deals) return 'Deals of the Day';
    if (st.brandQ) return esc(st.brandQ) + ' products';
    return st.cat === 'all' ? 'All products' : esc(catName(st.cat));
  }
  function lrow(p) {
    const si = stockInfo(p), out = si.cls === 'out', d = disc(p);
    const hl = (p.highlights && p.highlights.length ? p.highlights : Object.entries(p.specs || {}).slice(0, 4).map(([k, v]) => `${k}: ${v}`)).slice(0, 5);
    return `<article class="lrow${out ? ' oos' : ''}" data-open="${esc(p.id)}" data-id="${esc(p.id)}" tabindex="0">
      <div class="lr-ph"><img src="${esc(img0(p))}" alt="${esc(p.name)}" loading="lazy" width="400" height="300">${tagHtml(p)}${out ? '<span class="oos-lbl">OUT OF STOCK</span>' : ''}</div>
      <div class="lr-mid"><h3 class="lr-name">${esc(p.name)}</h3><div class="lr-brand">${esc(p.brand || '')} · ${esc(catName(p.category))}</div>
        <ul class="lr-hl">${hl.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div class="lr-right"><div class="lr-price">${fmt(p.price)}</div>${d ? `<div class="lr-mrp"><s>${fmt(p.mrp)}</s><b>${d}% off</b></div>` : ''}
        <div class="lr-del">Sales: ${esc(salesPhoneText())} · Official WhatsApp Catalog</div>
        <div class="stk ${si.cls}" data-stock>${si.text}</div>
        <div class="lr-btns">${out ? `<a class="btn btn-line" target="_blank" rel="noopener" href="${esc(waCatalogUrl())}" data-stop>${icon('wa', 'icon fill')} WhatsApp Catalog</a>` :
          `<button type="button" class="btn btn-amber" data-add="${esc(p.id)}">${icon('cart')} Add to cart</button><a class="btn btn-orange" target="_blank" rel="noopener" data-stop href="${esc(waLink(productMsg(p, 1)))}">Buy now</a>`}</div>
      </div></article>`;
  }
  function renderList() {
    const list = filtered();
    $('#crumbs').innerHTML = `<a href="#">Home</a><span>›</span>${st.cat !== 'all' ? `<a href="#shop/${encodeURIComponent(st.cat)}">${esc(catName(st.cat))}</a>` : '<span>All products</span>'}`;
    $('#resT').innerHTML = `${listTitle()} <small>(Showing ${list.length ? '1 – ' + list.length : 0} of ${list.length} products)</small>`;
    $('#sortTabs').innerHTML = '<span class="lbl">Sort By</span>' + SORTS.map(([k, l]) => `<button type="button" role="tab" aria-selected="${st.sort === k}" class="${st.sort === k ? 'on' : ''}" data-sort="${k}">${l}</button>`).join('');
    const chips = [];
    if (st.q) chips.push(['q', '', `“${st.q}”`]);
    if (st.brandQ) chips.push(['brandQ', '', st.brandQ]);
    if (st.deals) chips.push(['deals', '', 'Deals']);
    st.brands.forEach((b) => chips.push(['brands', b, b]));
    st.ram.forEach((r) => chips.push(['ram', r, r + ' GB RAM']));
    st.ssd.forEach((s) => chips.push(['ssd', s, s + ' GB storage']));
    if (st.pmin) chips.push(['pmin', '', 'Min ' + fmt(st.pmin)]);
    if (st.pmax) chips.push(['pmax', '', 'Max ' + fmt(st.pmax)]);
    if (st.disc) chips.push(['disc', '', st.disc + '%+ off']);
    if (st.inStock) chips.push(['inStock', '', 'In stock only']);
    $('#chipsOn').innerHTML = chips.map(([k, v, l]) => `<button type="button" class="chip-on" data-chip="${k}" data-v="${esc(v)}">${esc(l)} ${icon('x')}</button>`).join('');
    $('#list').innerHTML = list.length ? list.map(lrow).join('') :
      `<div class="empty"><b>Sorry, no results found!</b>Try a different search or clear the filters. You can also browse our official WhatsApp Catalog or call Sales (${esc(salesPhoneText())}).<br><button type="button" class="btn btn-blue" data-fclear>Clear filters</button> <a class="btn btn-line" target="_blank" rel="noopener" href="${esc(waCatalogUrl())}">${icon('wa', 'icon fill')} WhatsApp Catalog</a></div>`;
    renderFilters();
  }
  function setFilterFromInput(el) {
    const k = el.dataset.f;
    if (k === 'brands' || k === 'ram' || k === 'ssd') { el.checked ? st[k].add(el.value) : st[k].delete(el.value); }
    else if (k === 'pmin' || k === 'pmax') {
      st[k] = Number(el.value) || 0;
      if (st.pmin && st.pmax && st.pmin > st.pmax) { if (k === 'pmin') st.pmax = st.pmin; else st.pmin = st.pmax; }
    }
    else if (k === 'inStock') st.inStock = el.checked;
    else if (k === 'disc') st.disc = el.checked ? Number(el.value) : 0;
  }
  function clearFilters(all) {
    st.brands.clear(); st.ram.clear(); st.ssd.clear(); st.pmin = st.pmax = 0; st.inStock = false; st.disc = 0;
    if (all) { st.q = ''; st.brandQ = ''; st.deals = false; st.cat = 'all'; $('#q').value = ''; }
  }

  /* ---------- product page ---------- */
  let pQty = 1, pId = null;
  function inCart(id) { return cart.some((c) => c.id === id); }
  function renderProduct() {
    const p = prodById(pId); const box = $('#vProduct');
    if (!p) { box.innerHTML = `<div class="card empty"><b>Product not found</b>It may have been removed. <br><a class="btn btn-blue" href="#shop">See all products</a></div>`; return; }
    const rawImgs = (p.images && p.images.length ? p.images : ['favicon.svg']).map(safeImg);
    const si = stockInfo(p), out = si.cls === 'out', d = disc(p), imgs = rawImgs.length ? rawImgs : ['favicon.svg'];
    pQty = Math.max(1, Math.min(pQty, Math.max(1, Number(p.stock) || 1)));
    const s = S(); const offers = [];
    if (s.offerActive && s.offerText) offers.push(`<b>Store offer</b> ${esc(s.offerText)}`);
    if (d) offers.push(`<b>Special price</b> You save ${fmt(p.mrp - p.price)} (${d}% off MRP)`);
    offers.push(`<b>Sales enquiry</b> Call Sales on ${esc(salesPhoneText())} or browse our official WhatsApp Catalog`);
    offers.push(`<b>Service &amp; support</b> Dedicated Service Desk on ${esc(servicePhoneText())}`);
    const buy = out ? `<a class="btn btn-orange btn-buy" target="_blank" rel="noopener" href="${esc(waCatalogUrl())}">${icon('wa', 'icon fill')} WHATSAPP CATALOG</a>` :
      `<a class="btn btn-orange btn-buy" id="buyNow" target="_blank" rel="noopener" href="${esc(waLink(productMsg(p, pQty)))}">${icon('flash', 'icon fill')} BUY NOW</a>`;
    const add = out ? `<button type="button" class="btn btn-amber btn-add" disabled>${icon('cart')} OUT OF STOCK</button>` :
      inCart(p.id) ? `<a class="btn btn-amber btn-add" href="#cart">${icon('cart')} GO TO CART</a>` : `<button type="button" class="btn btn-amber btn-add" data-add="${esc(p.id)}" data-qty>${icon('cart')} ADD TO CART</button>`;
    const similar = D.products.filter((x) => x.category === p.category && x.id !== p.id && visible(x)).sort((a, b) => rank(a) - rank(b));
    box.innerHTML = `<div class="pdp card" data-id="${esc(p.id)}">
      <div class="pdp-left">
        <div class="gal"><div class="thumbs">${imgs.map((u, i) => `<button type="button" data-thumb="${i}" class="${i ? '' : 'on'}" aria-label="Photo ${i + 1}"><img src="${esc(u)}" alt=""></button>`).join('')}</div>
        <div class="gmain"><div class="gtrack" id="gtrack">${imgs.map((u, i) => `<img src="${esc(u)}" alt="${esc(p.name)} photo ${i + 1}" ${i ? 'loading="lazy"' : ''}>`).join('')}</div>${tagHtml(p)}${imgs.length > 1 ? `<div class="gdots">${imgs.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}</div></div>
        <div class="pdp-btns">${add}${buy}</div>
      </div>
      <div class="pdp-right">
        <nav class="crumbs"><a href="#">Home</a><span>›</span><a href="#shop/${encodeURIComponent(p.category)}">${esc(catName(p.category))}</a><span>›</span><span>${esc(p.brand || '')}</span></nav>
        <h1 class="pdp-title">${esc(p.name)}</h1>
        <div class="pdp-brand">${esc(p.brand || '')} · ${esc(catName(p.category))}${p.sku ? ` · SKU: ${esc(p.sku)}` : ''}</div>
        ${d ? '<div class="sp-lbl">Special price</div>' : ''}
        <div class="pdp-price"><b>${fmt(p.price)}</b>${d ? `<s>${fmt(p.mrp)}</s><span class="off">${d}% off</span>` : ''}</div>
        <div class="pdp-stock stk ${si.cls}" data-stock><span class="dot"></span>${si.text}${si.cls === 'low' ? ' — hurry!' : ''}</div>
        <div class="blk"><h3>Available offers</h3><ul class="offers">${offers.map((o) => `<li>${icon('tag')}<span>${o}</span></li>`).join('')}</ul></div>
        ${out ? '' : `<div class="blk qty-row"><span>Quantity</span><div class="qty"><button type="button" data-pq="-1" aria-label="Decrease quantity" ${pQty <= 1 ? 'disabled' : ''}>${icon('minus')}</button><input id="pQty" value="${pQty}" inputmode="numeric" aria-label="Quantity" readonly><button type="button" data-pq="1" aria-label="Increase quantity" ${pQty >= p.stock ? 'disabled' : ''}>${icon('plus')}</button></div></div>`}
        <div class="blk services-row"><div>${icon('shield')}Genuine product</div><div>${icon('phone')}Sales: ${esc(salesPhoneText())}</div><div>${icon('headset')}Service: ${esc(servicePhoneText())}</div></div>
        ${(p.highlights || []).length ? `<div class="blk"><h3>Highlights</h3><dl class="hl-grid"><dt>Key features</dt><dd><ul>${p.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></dd><dt>Brand</dt><dd>${esc(p.brand || '')}</dd><dt>Seller</dt><dd>${esc(shopName())} (${esc(firmName())})</dd></dl></div>` : ''}
        ${p.desc ? `<div class="blk"><h3>Description</h3><p class="pdp-desc">${esc(p.desc)}</p></div>` : ''}
        <div class="blk"><table class="spec-tbl"><caption>Specifications</caption><tbody>${Object.entries(p.specs || {}).map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>
        <div class="pdp-contacts">
          <a class="pdp-wa" target="_blank" rel="noopener" href="${esc(waCatalogUrl())}">${icon('wa', 'icon fill')} Official WhatsApp Catalog</a>
          <a class="btn btn-line" href="${esc(salesTelHref())}">${icon('phone')} Call Sales: ${esc(salesPhoneText())}</a>
          <a class="btn btn-line" href="${esc(serviceTelHref())}">${icon('headset')} Call Service: ${esc(servicePhoneText())}</a>
        </div>
      </div>
    </div>
    ${similar.length ? railHtml('railSimilar', 'Similar products', '', '#shop/' + encodeURIComponent(p.category), similar) : ''}
    <div class="mbar">${add}${buy}</div>`;
    const tr = $('#gtrack');
    const goImg = (i) => { tr.scrollTo({ left: i * (tr.clientWidth || 1), behavior: RM ? 'auto' : 'smooth' }); $$('.gdots i', box).forEach((x, k) => x.classList.toggle('on', k === i)); $$('.thumbs button', box).forEach((x, k) => x.classList.toggle('on', k === i)); };
    tr.addEventListener('scroll', () => { const i = Math.round(tr.scrollLeft / (tr.clientWidth || 1)); $$('.gdots i', box).forEach((x, k) => x.classList.toggle('on', k === i)); $$('.thumbs button', box).forEach((x, k) => x.classList.toggle('on', k === i)); }, { passive: true });
    $$('.thumbs button', box).forEach((b) => {
      b.addEventListener('mouseenter', () => goImg(+b.dataset.thumb));
      b.addEventListener('click', () => goImg(+b.dataset.thumb));
    });
    railArrows(); observeReveal();
    document.title = `${p.name} | ${shopName()}`;
  }
  function updateBuyLink() { const p = prodById(pId); const a = $('#buyNow'); if (p && a) $$('.btn-buy').forEach((x) => { x.href = waLink(productMsg(p, pQty)); }); }

  /* ---------- cart (accurate stock-clamping & badge count) ---------- */
  function saveCart() {
    try {
      localStorage.setItem('yida_cart', JSON.stringify(cart));
      localStorage.removeItem('atoz_cart');
    } catch {}
    renderCartCount();
  }

  function normalizeCart() {
    const before = JSON.stringify(cart);
    const seen = new Set();
    const cleaned = [];
    for (const raw of (Array.isArray(cart) ? cart : [])) {
      if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
      const p = prodById(raw.id);
      if (!p) continue;
      seen.add(raw.id);
      const stock = Math.max(0, Math.floor(Number(p.stock) || 0));
      let qty = Math.floor(Number(raw.qty) || 1);
      if (!Number.isFinite(qty) || qty < 1) qty = 1;
      if (stock > 0 && qty > stock) qty = stock;
      cleaned.push({ id: p.id, qty });
    }
    cart = cleaned;
    if (JSON.stringify(cart) !== before) {
      try {
        localStorage.setItem('yida_cart', JSON.stringify(cart));
        localStorage.removeItem('atoz_cart');
      } catch {}
    }
  }

  function cartLines() { return cart.map((c) => ({ c, p: prodById(c.id) })).filter((x) => x.p); }
  function orderableCartLines() { return cartLines().filter((x) => Number(x.p.stock) > 0); }

  function renderCartCount(bump) {
    // Badge strictly reflects orderable in-stock item count so it always matches My Cart (N)
    const n = orderableCartLines().reduce((a, x) => a + Math.min(x.c.qty, Number(x.p.stock)), 0);
    ['#cartCount', '#cartCount2'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.textContent = String(n);
      el.classList.toggle('show', n > 0);
      if (bump && !RM) {
        el.classList.remove('bump');
        void el.offsetWidth;
        el.classList.add('bump');
      }
    });
  }

  function flyFrom(srcImg) {
    if (RM || !srcImg) return;
    const target = isApp()
      ? ($('.bnav [data-tab=cart] .cart-ic') && $('.bnav').offsetParent !== null && getComputedStyle($('.bnav')).display !== 'none' ? $('.bnav [data-tab=cart] .cart-ic') : $('.cart-link .cart-ic'))
      : $('.cart-link .cart-ic');
    if (!target) return;
    const a = srcImg.getBoundingClientRect(), b = target.getBoundingClientRect();
    const f = document.createElement('div');
    f.className = 'fly';
    const img = document.createElement('img');
    img.src = safeImg(srcImg.currentSrc || srcImg.getAttribute('src') || 'favicon.svg');
    img.alt = '';
    f.appendChild(img);
    f.style.left = (a.left + a.width / 2 - 28) + 'px';
    f.style.top = (a.top + a.height / 2 - 28) + 'px';
    document.body.appendChild(f);
    requestAnimationFrame(() => {
      f.style.transform = `translate(${b.left + b.width / 2 - (a.left + a.width / 2)}px, ${b.top + b.height / 2 - (a.top + a.height / 2)}px) scale(.25)`;
      f.style.opacity = '.4';
    });
    setTimeout(() => f.remove(), 750);
  }

  function addToCart(id, qty, srcEl) {
    const p = prodById(id);
    const stock = Math.max(0, Math.floor(Number(p?.stock) || 0));
    if (!p || stock <= 0) { toast('This product is currently out of stock.', { iconName: 'info' }); return; }
    const addQty = Math.max(1, Math.floor(Number(qty) || 1));
    const line = cart.find((c) => c.id === id);
    const want = (line ? line.qty : 0) + addQty;
    if (want > stock) { toast(`Only ${stock} in stock`, { iconName: 'info' }); return; }
    if (line) line.qty = want; else cart.push({ id, qty: addQty });
    saveCart();
    const im = srcEl && (srcEl.closest('.pc,.lrow,.pdp') || document).querySelector('img');
    flyFrom(im);
    setTimeout(() => renderCartCount(true), RM ? 0 : 650);
    toast('Added to cart', { iconName: 'check', linkHref: '#cart', linkText: 'View cart' });
    if (view === 'product') renderProduct();
  }

  function renderCart() {
    normalizeCart();
    const box = $('#vCart');
    const lines = cartLines();
    if (!lines.length) {
      box.innerHTML = `<div class="card c-empty"><div class="ce-ic">${icon('cart')}</div><b>Your cart is empty!</b><p>Add laptops, desktops, gaming PCs and more.</p><a class="btn btn-blue" href="#shop">Shop now</a></div>`;
      return;
    }
    const ok = orderableCartLines();
    const nItems = ok.reduce((a, x) => a + x.c.qty, 0);
    const mrpT = ok.reduce((a, x) => a + Math.max(x.p.mrp || 0, x.p.price) * x.c.qty, 0);
    const tot = ok.reduce((a, x) => a + x.p.price * x.c.qty, 0);
    const mode = cust.mode === 'Home delivery' ? 'Home delivery' : 'Store pickup';
    box.innerHTML = `<div class="cartp">
      <div class="card c-items">
        <div class="c-head"><h1>My Cart (${nItems})</h1><span>${icon('phone', 'icon')} Sales: ${esc(salesPhoneText())}</span></div>
        ${lines.map(({ c, p }) => {
          const si = stockInfo(p), d = disc(p), out = si.cls === 'out';
          return `<div class="citem" data-line="${esc(p.id)}">
            <div class="cph" data-open="${esc(p.id)}"><img src="${esc(img0(p))}" alt="" loading="lazy"></div>
            <div><h3 data-open="${esc(p.id)}">${esc(p.name)}</h3><div class="csub">${esc(specLine(p))}</div>
              <div class="cpr"><b>${fmt(p.price)}</b>${d ? `<s>${fmt(p.mrp)}</s><span class="off">${d}% off</span>` : ''}</div>
              <div class="stk ${si.cls}">${si.text}${out ? ' — excluded from order total' : ''}</div></div>
            <div class="c-acts"><div class="qty"><button type="button" data-cq="-1" data-id="${esc(p.id)}" aria-label="Decrease" ${c.qty <= 1 || out ? 'disabled' : ''}>${icon('minus')}</button><input value="${out ? 0 : c.qty}" readonly aria-label="Quantity of ${esc(p.name)}"><button type="button" data-cq="1" data-id="${esc(p.id)}" aria-label="Increase" ${c.qty >= p.stock || out ? 'disabled' : ''}>${icon('plus')}</button></div>
              <button type="button" class="c-rm" data-rm="${esc(p.id)}">Remove</button></div>
          </div>`;
        }).join('')}
        <div class="c-form">
          <h3>Delivery details</h3>
          <div class="c-mode"><label><input type="radio" name="mode" value="Store pickup" ${mode === 'Store pickup' ? 'checked' : ''}>${icon('store')} Store pickup</label><label><input type="radio" name="mode" value="Home delivery" ${mode === 'Home delivery' ? 'checked' : ''}>${icon('truck')} Delivery</label></div>
          <label class="field">Your name (optional)<input id="cName" autocomplete="name" value="${esc(cust.name || '')}" placeholder="Your name"></label>
          <label class="field" id="addrField" ${mode === 'Home delivery' ? '' : 'hidden'}>Delivery address<textarea id="cAddr" rows="2" autocomplete="street-address" placeholder="House, street, area, city">${esc(cust.addr || '')}</textarea></label>
        </div>
        <div class="c-place"><span class="mtot">${mrpT > tot ? `<s>${fmt(mrpT)}</s>` : ''}<b>${fmt(tot)}</b></span><a class="btn btn-orange" id="placeOrder" target="_blank" rel="noopener" ${ok.length ? `href="${esc(waLink(orderMessage()))}"` : 'aria-disabled="true" tabindex="-1"'}>PLACE ORDER</a></div>
      </div>
      <aside class="pdbox"><div class="card"><h2>Price details</h2>
        <div class="pd-rows"><div class="pd-row"><span>Price (${nItems} item${nItems === 1 ? '' : 's'})</span><span>${fmt(mrpT)}</span></div>
        <div class="pd-row"><span>Discount</span><span class="g">− ${fmt(mrpT - tot)}</span></div>
        <div class="pd-row"><span>${mode === 'Home delivery' ? 'Delivery charges' : 'Store pickup'}</span><span class="${mode === 'Home delivery' ? '' : 'g'}">${mode === 'Home delivery' ? 'Confirmed on chat' : 'Free'}</span></div>
        <div class="pd-total"><span>Total Amount</span><span id="cTotal">${fmt(tot)}</span></div></div>
        ${mrpT > tot ? `<div class="pd-save">You will save ${fmt(mrpT - tot)} on this order</div>` : '<div style="height:12px"></div>'}
      </div><div class="pd-safe">${icon('shield')} Genuine products. Your order is confirmed with us on WhatsApp before payment.</div></aside>
    </div>`;
  }
  function readCust() {
    const n = $('#cName'), a = $('#cAddr'), m = $('input[name=mode]:checked');
    if (n) cust.name = n.value;
    if (a) cust.addr = a.value;
    if (m) cust.mode = m.value;
    try {
      localStorage.setItem('yida_cust', JSON.stringify(cust));
      localStorage.removeItem('atoz_cust');
    } catch {}
  }
  function orderMessage() {
    const lines = orderableCartLines();
    const total = lines.reduce((a, x) => a + x.p.price * x.c.qty, 0);
    const mode = cust.mode === 'Home delivery' ? 'Home delivery' : 'Store pickup';
    let m = `Hello ${shopName()}! 👋\nNew order from the website:\n\n`;
    m += lines.map((x, i) => `${i + 1}. *${x.p.name}*\n    Qty: ${x.c.qty} × ${fmt(x.p.price)} = ${fmt(x.p.price * x.c.qty)}`).join('\n');
    m += `\n\n*Total: ${fmt(total)}*\n`;
    m += `\nName: ${(cust.name || '').trim() || '-'}\nOrder type: ${mode}`;
    if (mode === 'Home delivery') m += `\nAddress: ${(cust.addr || '').trim() || '-'}`;
    m += `\n\nPlease confirm availability. Thank you!`;
    return m;
  }
  function updateOrderLink() { const a = $('#placeOrder'); if (a && orderableCartLines().length) a.href = waLink(orderMessage()); }

  /* ---------- search suggestions ---------- */
  let sgIdx = -1, sgItems = [];
  function hiText(t, q) {
    const raw = String(t == null ? '' : t);
    const ws = words(q).filter((w) => w.length > 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!ws.length) return esc(raw);
    const re = new RegExp('(' + ws.join('|') + ')', 'ig');
    return raw.split(re).map((part, i) => i % 2 === 1 ? `<mark>${esc(part)}</mark>` : esc(part)).join('');
  }
  function renderSuggest() {
    const q = $('#q').value.trim(), box = $('#suggest');
    if (!q || !D) { box.hidden = true; sgItems = []; return; }
    const cats = D.categories.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()) || c.id.startsWith(q.toLowerCase())).slice(0, 2);
    const prods = D.products.filter(visible).map((p) => [p, score(p, q)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 6).map((x) => x[0]);
    sgItems = [...cats.map((c) => ({ t: 'cat', c })), ...prods.map((p) => ({ t: 'p', p }))];
    sgIdx = -1;
    box.innerHTML = sgItems.length ? sgItems.map((x, i) => x.t === 'cat'
      ? `<div class="sg-item" role="option" data-sg="${i}"><span class="sg-ic">${icon('search')}</span><span><b>${hiText(x.c.name, q)}</b><small>in Categories</small></span></div>`
      : `<div class="sg-item" role="option" data-sg="${i}"><img src="${esc(img0(x.p))}" alt=""><span><b>${hiText(x.p.name, q)}</b><small>in ${esc(catName(x.p.category))} · ${fmt(x.p.price)}</small></span></div>`).join('') +
      `<div class="sg-item" role="option" data-sg="all"><span class="sg-ic">${icon('search')}</span><span><b>See all results for “${esc(q)}”</b></span></div>`
      : `<div class="sg-empty">No match for “${esc(q)}”. Press Enter to ask us on WhatsApp.</div>`;
    box.hidden = false;
  }
  function pickSuggest(i) {
    const q = $('#q').value.trim(); $('#suggest').hidden = true; $('#q').blur();
    if (i === 'all' || i === undefined || i < 0 || !sgItems[i]) { if (q) location.hash = '#search/' + encodeURIComponent(q); return; }
    const x = sgItems[i];
    if (x.t === 'cat') location.hash = '#shop/' + encodeURIComponent(x.c.id);
    else location.hash = '#p=' + encodeURIComponent(x.p.id);
  }

  /* ---------- sheets (mobile sort / filter / categories) ---------- */
  let fTab = 'cat';
  function openSheet(kind) {
    const body = $('#sheetBody'), foot = $('#sheetFoot'), T = $('#sheetT');
    if (kind === 'sort') {
      T.textContent = 'Sort by'; foot.innerHTML = '';
      body.innerHTML = SORTS.map(([k, l]) => `<button type="button" class="sopt ${st.sort === k ? 'on' : ''}" data-ssort="${k}">${l}<span class="rd"></span></button>`).join('');
    } else if (kind === 'filter') {
      T.textContent = 'Filters'; renderFilterSheet();
    } else if (kind === 'cats') {
      T.textContent = 'All categories'; foot.innerHTML = '';
      body.innerHTML = `<div class="cat-sheet">${catItems(true)}</div>`;
    }
    $('#sheet').dataset.kind = kind;
    $('#sheet').classList.add('open'); $('#scrim').classList.add('open'); document.body.style.overflow = 'hidden';
  }
  function renderFilterSheet() {
    const G = fGroups(); if (!G.find((g) => g.id === fTab)) fTab = G[0].id;
    $('#sheetBody').innerHTML = `<div class="fsheet"><div class="ftabs">${G.map((g) => `<button type="button" data-ftab="${g.id}" class="${g.id === fTab ? 'on' : ''}">${esc(g.t)}${g.n ? `<b>•</b>` : ''}</button>`).join('')}</div><div class="fpane">${G.find((g) => g.id === fTab).html}</div></div>`;
    $('#sheetFoot').innerHTML = `<button type="button" class="btn btn-line" data-fclear>Clear filters</button><button type="button" class="btn btn-orange" data-sclose>Apply · ${filtered().length} products</button>`;
  }
  function closeSheet() { $('#sheet').classList.remove('open'); $('#scrim').classList.remove('open'); document.body.style.overflow = ''; }

  /* ---------- routing ---------- */
  function parseHash() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch {}
    if (h.startsWith('p=')) return { v: 'product', id: h.slice(2) };
    if (h === 'cart') return { v: 'cart' };
    if (h === 'deals') return { v: 'shop', deals: true };
    if (h.startsWith('search/')) return { v: 'shop', q: h.slice(7) };
    if (h.startsWith('brand/')) return { v: 'shop', brand: h.slice(6) };
    if (h === 'shop' || h.startsWith('shop/')) { const [c, qs] = h.slice(5).split('?'); const max = qs && /max=(\d+)/.exec(qs); return { v: 'shop', cat: c || 'all', max: max ? Number(max[1]) : 0 }; }
    if (['services', 'visit', 'reviews', 'top'].includes(h)) return { v: 'home', sec: h === 'top' ? null : h };
    return { v: 'home' };
  }
  function show(v) {
    view = v;
    $$('.view').forEach((el) => { el.hidden = el.dataset.view !== v; });
    document.body.classList.toggle('pdp-on', v === 'product');
    document.body.classList.toggle('cart-on', v === 'cart');
    $$('.bnav [data-tab]').forEach((b) => b.classList.toggle('on', (b.dataset.tab === 'home' && v === 'home') || (b.dataset.tab === 'cart' && v === 'cart') || (b.dataset.tab === 'cats' && v === 'shop')));
  }
  function route() {
    if (!D) return;
    if (curHash !== null) scrollMem[curHash] = window.scrollY;
    const r = parseHash(), key = location.hash || '#';
    closeSheet(); $('#suggest').hidden = true;
    if (r.v === 'product') { if (pId !== r.id) pQty = 1; pId = r.id; show('product'); renderProduct(); window.scrollTo(0, 0); }
    else if (r.v === 'cart') { show('cart'); renderCart(); document.title = 'My Cart | ' + shopName(); window.scrollTo(0, 0); }
    else if (r.v === 'shop') {
      clearFilters(true);
      if (r.cat) st.cat = D.categories.some((c) => c.id === r.cat) ? r.cat : 'all';
      if (r.q) { st.q = r.q; $('#q').value = r.q; }
      if (r.brand) st.brandQ = r.brand;
      if (r.deals) { st.deals = true; }
      if (r.max) st.pmax = PRICES.find((x) => x >= r.max) || r.max;
      show('shop'); renderList(); document.title = (st.q ? `“${st.q}”` : listTitle().replace(/<[^>]+>/g, '')) + ' | ' + shopName();
      window.scrollTo(0, 0);
    } else {
      show('home'); document.title = `${shopName()} | Yida by ${firmName()} — Laptops, Desktops, Gaming PCs & Repairs`;
      if (r.sec) { const el = document.getElementById(r.sec); if (el) setTimeout(() => el.scrollIntoView({ behavior: RM ? 'auto' : 'smooth' }), 30); }
      else window.scrollTo(0, scrollMem[key] || 0);
      bnAuto();
    }
    curHash = key;
  }
  function refreshListing() { renderList(); if ($('#sheet').classList.contains('open') && $('#sheet').dataset.kind === 'filter') renderFilterSheet(); }

  /* ---------- PWA install prompt, offline status & service worker ---------- */
  let deferredInstallPrompt = null;
  function initPwa() {
    const offlineBar = $('#offlineBar');
    const syncOnline = () => { if (offlineBar) offlineBar.hidden = navigator.onLine !== false; };
    window.addEventListener('online', () => { syncOnline(); toast('Back online', { iconName: 'check' }); });
    window.addEventListener('offline', syncOnline);
    syncOnline();

    const installBtn = $('#pwaInstallBtn');
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (!isStandalone && installBtn) {
      window.addEventListener('beforeinstallprompt', (ev) => {
        ev.preventDefault();
        deferredInstallPrompt = ev;
        installBtn.hidden = false;
      });
      window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        installBtn.hidden = true;
        toast('YIDA Computers installed', { iconName: 'check' });
      });
      installBtn.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(() => {});
        deferredInstallPrompt = null;
        installBtn.hidden = true;
      });
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  /* ---------- events ---------- */
  function events() {
    window.addEventListener('hashchange', route);
    document.addEventListener('click', (e) => {
      const t = e.target;
      const add = t.closest('[data-add]'); if (add) { e.preventDefault(); e.stopPropagation(); addToCart(add.dataset.add, add.hasAttribute('data-qty') ? pQty : 1, add); return; }
      if (t.closest('[data-stop]')) return;
      const sec = t.closest('a[href="#services"],a[href="#visit"],a[href="#reviews"]'); if (sec && location.hash === sec.getAttribute('href')) { e.preventDefault(); route(); return; }
      const home = t.closest('a[href="#"]'); if (home) { e.preventDefault(); if (location.hash && location.hash !== '#') { history.pushState(null, '', location.pathname + location.search); } route(); if (!location.hash) window.scrollTo({ top: 0, behavior: RM ? 'auto' : 'smooth' }); return; }
      const op = t.closest('[data-open]'); if (op && !t.closest('a,button:not([data-open])')) { location.hash = '#p=' + encodeURIComponent(op.dataset.open); return; }
      const so = t.closest('[data-sort]'); if (so) { st.sort = so.dataset.sort; renderList(); return; }
      const ss = t.closest('[data-ssort]'); if (ss) { st.sort = ss.dataset.ssort; closeSheet(); renderList(); return; }
      const fc = t.closest('[data-fcat]'); if (fc) { const c = fc.dataset.fcat; location.hash = c === 'all' ? '#shop' : '#shop/' + encodeURIComponent(c); return; }
      if (t.closest('[data-fclear]')) { clearFilters(true); if (location.hash !== '#shop') { location.hash = '#shop'; } else refreshListing(); return; }
      const ch = t.closest('[data-chip]'); if (ch) { const k = ch.dataset.chip, v = ch.dataset.v; if (k === 'brands' || k === 'ram' || k === 'ssd') st[k].delete(v); else if (k === 'q' || k === 'brandQ' || k === 'deals') { location.hash = st.cat !== 'all' ? '#shop/' + encodeURIComponent(st.cat) : '#shop'; return; } else st[k] = k === 'inStock' ? false : 0; refreshListing(); return; }
      const ft = t.closest('[data-ftab]'); if (ft) { fTab = ft.dataset.ftab; renderFilterSheet(); return; }
      if (t.closest('[data-sclose]') || t.closest('#sheetX') || t === $('#scrim')) { closeSheet(); return; }
      const sg = t.closest('[data-sg]'); if (sg) { pickSuggest(sg.dataset.sg === 'all' ? 'all' : +sg.dataset.sg); return; }
      const pq = t.closest('[data-pq]'); if (pq) { const p = prodById(pId); if (!p) return; pQty = Math.max(1, Math.min(Math.max(1, Number(p.stock) || 1), pQty + Number(pq.dataset.pq))); $('#pQty').value = pQty; $$('[data-pq]').forEach((b) => { b.disabled = (b.dataset.pq === '-1' ? pQty <= 1 : pQty >= p.stock); }); updateBuyLink(); return; }
      const cq = t.closest('[data-cq]'); if (cq) { const l = cart.find((c) => c.id === cq.dataset.id), p = prodById(cq.dataset.id); if (l && p && Number(p.stock) > 0) { l.qty = Math.max(1, Math.min(Number(p.stock), l.qty + Number(cq.dataset.cq))); saveCart(); renderCart(); } return; }
      const rm = t.closest('[data-rm]'); if (rm) { const p = prodById(rm.dataset.rm); cart = cart.filter((c) => c.id !== rm.dataset.rm); saveCart(); renderCart(); toast(`Removed ${(p ? p.name : 'item').split('(')[0].trim()}`, { iconName: 'check' }); return; }
      if (t.closest('#mSortBtn')) { openSheet('sort'); return; }
      if (t.closest('#mFilterBtn')) { openSheet('filter'); return; }
      if (t.closest('#bnCats')) { openSheet('cats'); return; }
      if (t.closest('#bnSearch')) { window.scrollTo({ top: 0 }); setTimeout(() => $('#q').focus(), 50); return; }
      const ab = t.closest('#acctBtn'); if (ab) { const a = ab.parentNode; a.classList.toggle('open'); ab.setAttribute('aria-expanded', String(a.classList.contains('open'))); return; }
      if (!t.closest('.acct')) { $('.acct').classList.remove('open'); $('#acctBtn').setAttribute('aria-expanded', 'false'); }
      if (!t.closest('#searchBox')) $('#suggest').hidden = true;
      if (t.closest('.cat-sheet a')) closeSheet();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeSheet(); $('#suggest').hidden = true; $('.acct').classList.remove('open'); $('#acctBtn').setAttribute('aria-expanded', 'false'); }
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open][tabindex]')) { e.preventDefault(); location.hash = '#p=' + encodeURIComponent(e.target.dataset.open); }
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('[data-f]')) { setFilterFromInput(t); refreshListing(); return; }
      if (t.name === 'mode') { readCust(); renderCart(); return; }
    });
    document.addEventListener('input', (e) => { if (e.target.matches('#cName,#cAddr')) { readCust(); updateOrderLink(); } });
    const q = $('#q');
    q.addEventListener('input', renderSuggest);
    q.addEventListener('focus', () => { if (q.value.trim()) renderSuggest(); });
    q.addEventListener('keydown', (e) => {
      const n = $$('#suggest [data-sg]').length; if (!n || $('#suggest').hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sgIdx = (sgIdx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; $$('#suggest [data-sg]').forEach((el, i) => el.classList.toggle('on', i === sgIdx)); }
    });
    $('#searchForm').addEventListener('submit', (e) => {
      e.preventDefault(); const sel = $$('#suggest [data-sg]')[sgIdx];
      if (sel && !$('#suggest').hidden) pickSuggest(sel.dataset.sg === 'all' ? 'all' : +sel.dataset.sg);
      else if (q.value.trim()) pickSuggest('all');
    });
    document.addEventListener('visibilitychange', () => { const v = $('.bn-media video'); if (v) document.hidden ? v.pause() : v.play().catch(() => {}); });
    const setH = () => document.documentElement.style.setProperty('--hh', $('#hdr').offsetHeight + 'px');
    window.addEventListener('resize', setH); setH();
    let lastW = innerWidth;
    window.addEventListener('resize', () => { if ((lastW > 600) !== (innerWidth > 600)) { renderBanner(); } lastW = innerWidth; railArrows(); });
  }

  /* ---------- reveal on scroll ---------- */
  let io = null;
  function observeReveal() {
    if (RM || !('IntersectionObserver' in window)) { $$('.reveal').forEach((el) => el.classList.add('in')); return; }
    if (!io) io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { rootMargin: '0px 0px -40px 0px', threshold: 0.02 });
    $$('.reveal:not(.in)').forEach((el) => io.observe(el));
  }

  /* ---------- live data ---------- */
  function renderAll() {
    applySettings(); renderCats(); renderBanner(); renderHome(); renderFooterCats(); renderCartCount();
    if (view === 'shop') refreshListing(); else if (view === 'product') renderProduct(); else if (view === 'cart') renderCart();
  }
  function onData(why) {
    const changed = D.products.filter((p) => lastStock[p.id] !== undefined && lastStock[p.id] !== p.stock).map((p) => p.id);
    normalizeCart();
    renderAll();
    if (why && why !== 'init' && changed.length) {
      const p = prodById(changed[0]);
      if (p) toast(`Live stock: ${p.name.split('(')[0].trim()} — ${stockInfo(p).text}`, { iconName: 'bolt' });
    }
    lastStock = Object.fromEntries(D.products.map((p) => [p.id, p.stock]));
  }

  async function boot() {
    events(); bannerEvents(); initPwa();
    try { D = await Store.init(); }
    catch (e) { console.warn(e); $('#dealsTrack').innerHTML = '<div class="empty"><b>Could not load products</b>Please check your connection and refresh.</div>'; return; }
    Store.onChange((d, why) => { D = d; onData(why); });
    show(parseHash().v);
    onData('init');
    route();
  }
  boot();
})();
