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
  const st = { cat: 'all', q: '', brandQ: '', deals: false, sort: 'rel', brands: new Set(), procs: new Set(), ram: new Set(), ssd: new Set(), pmin: 0, pmax: 0, inStock: false, disc: 0 };
  let compareIds = [];
  const AI_ENG = () => window.YidaAiAssistant || null;
  const aiState = { open: false, loading: false, query: '', useCase: '', maxBudget: 0, minBudget: 0, brand: '', category: '', result: null, error: '' };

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
  let wish = Array.isArray(readJsonStorage('yida_wish', 'yida_wish', [])) ? readJsonStorage('yida_wish', 'yida_wish', []) : [];
  let custProfile = null;
  let custSyncedUid = '';
  let custSyncPromise = null;
  let custOrders = [];
  let custTickets = [];
  let paymentSettings = null;
  let lastCreatedOrder = null;
  let acctTab = 'profile';
  let authMode = 'login';
  let editAddrId = null;
  let ckDelivery = cust.mode === 'Store pickup' ? 'Store pickup' : 'Home delivery';
  let ckAddrId = '';
  let ckFile = null;
  let ckFilePreviewUrl = '';
  let ckCoupon = '';
  let ckCouponInfo = null;
  let ckDraft = { name: '', phone: '', fullName: '', line1: '', landmark: '', city: '', state: 'Maharashtra', pincode: '', utr: '' };
  let trackOrderId = '';
  let trackBundle = null;
  let trackLoading = false;
  let trackErr = '';
  let cartSyncTimer = null;

  const EC = () => window.YidaEcommerce || null;
  const slugCls = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const orderBadge = (s) => `<span class="ec-badge ec-st-${esc(slugCls(s))}">${esc(s || 'Pending')}</span>`;
  const payBadge = (s) => `<span class="ec-badge ec-pay-${esc(slugCls(s))}">${esc(s === 'Submitted' ? 'PENDING VERIFICATION' : (s || 'Pending'))}</span>`;
  const fmtDate = (ms) => {
    if (!ms) return '—';
    const d = typeof ms === 'string' ? new Date(ms) : new Date(Number(ms));
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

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
  const visible = (p) => p.active !== false && (S().showOutOfStock !== false || Number(p.stock) > 0);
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
    const customBanners = (D.banners || []).filter((b) => b && b.active !== false && b.title)
      .slice()
      .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    customBanners.forEach((b) => {
      const href = safeExternalUrl(b.href || '#shop', { allowedProtocols: ['https:', 'http:'], allowRelative: true, fallback: '#shop' }) || '#shop';
      const imgUrl = b.image ? safeImg(b.image) : '';
      slides.push({
        bg: /^#[0-9a-f]{3,8}$/i.test(String(b.bgColor || '')) ? b.bgColor : '#0f4cc4',
        kick: b.kicker || (s.brandSubtitle || 'YIDA · BY INTUS INFOTECH'),
        title: b.title,
        sub: b.subtitle || '',
        img: imgUrl && imgUrl !== 'favicon.svg' ? imgUrl : '',
        video: !imgUrl || imgUrl === 'favicon.svg',
        href,
        cta: b.cta || 'Shop now',
      });
    });
    const minIn = (cid) => { const l = D.products.filter((p) => p.category === cid && visible(p)); return l.length ? Math.min(...l.map((p) => p.price)) : 0; };
    const pick = (cid) => { const l = D.products.filter((p) => p.category === cid && visible(p)); return l.find((x) => (x.tags || []).includes('featured')) || l[0]; };
    if (!customBanners.length) {
      if (s.offerActive && s.offerText) {
        const [a, ...b] = String(s.offerText).split(':');
        slides.push({ bg: '#0f4cc4', kick: s.brandSubtitle || 'YIDA · BY INTUS INFOTECH', title: b.length ? a.trim() : 'Live Store Offers', sub: b.length ? b.join(':').trim() : s.offerText, video: true, href: '#deals', cta: 'Shop the deals' });
      } else {
        slides.push({ bg: '#0f4cc4', kick: s.heroKicker || 'Yida · By Intus Infotech', title: s.heroTitle || 'Power up with the right machine.', sub: s.heroSub || '', video: true, href: '#shop', cta: 'Shop now' });
      }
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
  function isWished(id) { return wish.includes(id); }
  function renderWishCount() {
    const el = $('#wishCount');
    if (!el) return;
    el.textContent = String(wish.length);
    el.classList.toggle('show', wish.length > 0);
  }
  function saveWish() {
    try { localStorage.setItem('yida_wish', JSON.stringify(wish)); } catch {}
    renderWishCount();
    if (Store.currentUser && Store.currentUser()) {
      Store.saveCustomerProfile({ wishlist: wish }).catch(() => {});
    }
  }
  function toggleWish(id) {
    const idx = wish.indexOf(id);
    if (idx >= 0) { wish.splice(idx, 1); toast('Removed from wishlist', { iconName: 'info' }); }
    else { wish.unshift(id); wish = [...new Set(wish)].slice(0, 100); toast('Saved to wishlist', { iconName: 'heart', linkHref: '#account/wishlist', linkText: 'View' }); }
    saveWish();
    $$(`[data-wish="${CSS.escape(id)}"]`).forEach((b) => {
      const on = isWished(id);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      if (b.classList.contains('pdp-wish-btn')) b.innerHTML = `${icon('heart')} ${on ? 'Wishlisted' : 'Add to wishlist'}`;
    });
    if (view === 'account' && acctTab === 'wishlist') renderAccount();
  }

  function isCompared(id) { return compareIds.includes(id); }
  function updateCompareBar() {
    const bar = $('#compareBar');
    const txt = $('#compareBarText');
    if (!bar || !txt) return;
    compareIds = compareIds.filter((id) => Boolean(prodById(id)));
    if (!compareIds.length) { bar.hidden = true; return; }
    bar.hidden = false;
    txt.textContent = `${compareIds.length} of 3 selected to compare`;
    $$('[data-cmp]').forEach((b) => {
      const on = isCompared(b.dataset.cmp);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? '✓ Added to compare' : '+ Compare';
    });
  }
  function toggleCompare(id) {
    if (!prodById(id)) return;
    const idx = compareIds.indexOf(id);
    if (idx >= 0) {
      compareIds.splice(idx, 1);
      toast('Removed from comparison', { iconName: 'info' });
    } else if (compareIds.length >= 3) {
      toast('You can compare up to 3 products at a time.', { iconName: 'info' });
      return;
    } else {
      compareIds.push(id);
      toast('Added to comparison', { iconName: 'check' });
    }
    updateCompareBar();
  }
  function openCompareModal() {
    const list = compareIds.map(prodById).filter(Boolean);
    if (list.length < 2) {
      toast('Select at least 2 products to compare.', { iconName: 'info' });
      return;
    }
    const eng = AI_ENG();
    const specKeys = [...new Set(list.flatMap((p) => Object.keys(p.specs || {})))].slice(0, 12);
    const rows = [
      ['Price', (p) => `<b>${fmt(p.price)}</b>${disc(p) ? ` <span class="off">(${disc(p)}% off)</span>` : ''}`],
      ['Brand', (p) => esc(p.brand || '—')],
      ['Processor', (p) => esc((eng && eng.extractProcessorFamily(p)) || p.specs?.Processor || p.specs?.CPU || '—')],
      ['RAM', (p) => p.ram ? `${Number(p.ram)} GB` : esc(p.specs?.RAM || '—')],
      ['Storage', (p) => p.ssd ? (p.ssd >= 1000 ? `${p.ssd / 1000} TB SSD` : `${p.ssd} GB SSD`) : esc(p.specs?.Storage || '—')],
      ['Graphics', (p) => esc((eng && eng.extractGpuSummary(p)) || p.specs?.Graphics || p.specs?.GPU || '—')],
      ['Availability', (p) => `<span class="stk ${stockInfo(p).cls}">${esc(stockInfo(p).text)}</span>`],
      ...specKeys.filter((k) => !/^(processor|cpu|ram|storage|graphics|gpu)$/i.test(k)).map((k) => [k, (p) => esc(p.specs?.[k] || '—')]),
    ];
    const html = `<div class="cmp-scroll"><table class="cmp-tbl">
      <thead><tr><th>Spec</th>${list.map((p) => `<td><div class="cmp-prod-head"><img src="${esc(img0(p))}" alt=""><a href="#p=${encodeURIComponent(p.id)}" data-mclose>${esc(p.name)}</a><button type="button" class="btn btn-sm btn-line" data-cmprm="${esc(p.id)}">Remove</button></div></td>`).join('')}</tr></thead>
      <tbody>${rows.map(([label, fn]) => `<tr><th>${esc(label)}</th>${list.map((p) => `<td>${fn(p)}</td>`).join('')}</tr>`).join('')}
      <tr><th>Action</th>${list.map((p) => `<td>${Number(p.stock) > 0 ? `<button type="button" class="btn btn-sm btn-amber" data-add="${esc(p.id)}">${icon('cart')} Add to cart</button>` : '<span class="stk out">Out of stock</span>'}</td>`).join('')}</tr></tbody>
    </table></div>`;
    openCustModal('Compare Products', html, (m) => {
      m.closest('.ecom-modal-card')?.classList.add('cmp-modal-card');
      $$('[data-cmprm]', m).forEach((b) => b.addEventListener('click', () => {
        compareIds = compareIds.filter((x) => x !== b.dataset.cmprm);
        updateCompareBar();
        if (compareIds.length >= 2) openCompareModal();
        else closeCustModal();
      }));
    });
  }

  function pcCard(p) {
    const si = stockInfo(p), out = si.cls === 'out', w = isWished(p.id), cm = isCompared(p.id);
    return `<article class="pc${out ? ' oos' : ''}" data-open="${esc(p.id)}" data-id="${esc(p.id)}" tabindex="0" aria-label="${esc(p.name)}, ${fmt(p.price)}">
      <div class="ph"><img src="${esc(img0(p))}" alt="${esc(p.name)}" loading="lazy" width="400" height="300">${tagHtml(p)}<button type="button" class="wish-btn${w ? ' on' : ''}" data-wish="${esc(p.id)}" aria-pressed="${w}" aria-label="${w ? 'Remove from wishlist' : 'Add to wishlist'}">${icon('heart')}</button>${out ? '<span class="oos-lbl">OUT OF STOCK</span>' : `<button type="button" class="qadd" data-add="${esc(p.id)}" aria-label="Add ${esc(p.name)} to cart">${icon('cartplus')}</button>`}</div>
      <div class="nm">${esc(p.name)}</div>
      <div class="spec">${esc(specLine(p))}</div>
      <div class="pr">${priceHtml(p)}</div>
      <div class="stk ${si.cls}" data-stock>${si.text}</div>
      <button type="button" class="cmp-btn${cm ? ' on' : ''}" data-cmp="${esc(p.id)}" aria-pressed="${cm}">${cm ? '✓ Added to compare' : '+ Compare'}</button>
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
    renderOffers(); renderBrands(); renderServices(); renderReviews();
    railArrows(); observeReveal();
  }
  function renderOffers() {
    const sec = $('#offersSec');
    const grid = $('#offersGrid');
    if (!sec || !grid) return;
    const list = (D.offers || []).filter((o) => o && o.active !== false && o.title)
      .slice()
      .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
    sec.hidden = !list.length;
    if (!list.length) { grid.innerHTML = ''; return; }
    grid.innerHTML = list.map((o) => `
      <article class="offer-card">
        <div class="offer-card-top">
          ${o.badge ? `<span class="offer-badge">${esc(o.badge)}</span>` : '<span></span>'}
          ${o.code ? `<span class="offer-code">${esc(o.code)}</span>` : ''}
        </div>
        <h3>${esc(o.title)}</h3>
        ${o.desc ? `<p>${esc(o.desc)}</p>` : ''}
        <div class="offer-meta">
          <b>${Number(o.discountPercent) > 0 ? `${Number(o.discountPercent)}% OFF` : 'Special Deal'}${Number(o.minOrder) > 0 ? ` on ${fmt(o.minOrder)}+` : ''}</b>
          ${o.validUntil ? `<span>Valid till ${esc(o.validUntil)}</span>` : ''}
        </div>
      </article>`).join('');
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
  function procOf(p) {
    const eng = AI_ENG();
    return eng ? eng.extractProcessorFamily(p) : '';
  }
  function filtered() {
    let l = baseList();
    if (st.brands.size) l = l.filter((p) => st.brands.has(p.brand));
    if (st.procs.size) l = l.filter((p) => st.procs.has(procOf(p)));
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
  function fCount() { return st.brands.size + st.procs.size + st.ram.size + st.ssd.size + (st.pmin ? 1 : 0) + (st.pmax ? 1 : 0) + (st.inStock ? 1 : 0) + (st.disc ? 1 : 0); }
  function counts(key, list) { const m = {}; list.forEach((p) => { const v = p[key]; if (v !== undefined && v !== null && v !== '' && v !== 0) m[v] = (m[v] || 0) + 1; }); return m; }
  function fGroups() {
    const base = baseList(), G = [];
    const opt = (k, v, label, on, n) => `<label class="fopt"><input type="checkbox" data-f="${k}" value="${esc(v)}" ${on ? 'checked' : ''}><span>${esc(label)}</span>${n != null ? `<small>${n}</small>` : ''}</label>`;
    G.push({ id: 'cat', t: 'Category', n: st.cat !== 'all' ? 1 : 0, html: `<div class="fcats"><a data-fcat="all" class="${st.cat === 'all' ? 'on' : ''}">All products</a>${D.categories.map((c) => `<a data-fcat="${esc(c.id)}" class="${st.cat === c.id ? 'on' : ''}">${esc(c.name)}</a>`).join('')}</div>` });
    const po = (sel, isMax) => PRICES.map((v) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${v === 0 ? (isMax ? 'Max' : 'Min') : fmt(v) + (isMax && v === 150000 ? '+' : '')}</option>`).join('');
    G.push({ id: 'price', t: 'Price', n: (st.pmin || st.pmax) ? 1 : 0, html: `<div class="prange"><select data-f="pmin" aria-label="Minimum price">${po(st.pmin, false)}</select><span>to</span><select data-f="pmax" aria-label="Maximum price">${po(st.pmax, true)}</select></div>` });
    const bc = counts('brand', base); const bk = Object.keys(bc).sort((a, b) => bc[b] - bc[a]);
    if (bk.length > 1 || st.brands.size) G.push({ id: 'brand', t: 'Brand', n: st.brands.size, html: bk.map((b) => opt('brands', b, b, st.brands.has(b), bc[b])).join('') });
    const pc = {}; base.forEach((p) => { const pr = procOf(p); if (pr) pc[pr] = (pc[pr] || 0) + 1; });
    const pk = Object.keys(pc).sort((a, b) => pc[b] - pc[a]);
    if (pk.length > 1 || st.procs.size) G.push({ id: 'proc', t: 'Processor', n: st.procs.size, html: pk.map((pr) => opt('procs', pr, pr, st.procs.has(pr), pc[pr])).join('') });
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
    const si = stockInfo(p), out = si.cls === 'out', d = disc(p), w = isWished(p.id), cm = isCompared(p.id);
    const hl = (p.highlights && p.highlights.length ? p.highlights : Object.entries(p.specs || {}).slice(0, 4).map(([k, v]) => `${k}: ${v}`)).slice(0, 5);
    return `<article class="lrow${out ? ' oos' : ''}" data-open="${esc(p.id)}" data-id="${esc(p.id)}" tabindex="0">
      <div class="lr-ph"><img src="${esc(img0(p))}" alt="${esc(p.name)}" loading="lazy" width="400" height="300">${tagHtml(p)}<button type="button" class="wish-btn${w ? ' on' : ''}" data-wish="${esc(p.id)}" aria-pressed="${w}" aria-label="${w ? 'Remove from wishlist' : 'Add to wishlist'}">${icon('heart')}</button>${out ? '<span class="oos-lbl">OUT OF STOCK</span>' : ''}</div>
      <div class="lr-mid"><h3 class="lr-name">${esc(p.name)}</h3><div class="lr-brand">${esc(p.brand || '')} · ${esc(catName(p.category))}</div>
        <ul class="lr-hl">${hl.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        <button type="button" class="cmp-btn${cm ? ' on' : ''}" data-cmp="${esc(p.id)}" aria-pressed="${cm}">${cm ? '✓ Added to compare' : '+ Compare'}</button></div>
      <div class="lr-right"><div class="lr-price">${fmt(p.price)}</div>${d ? `<div class="lr-mrp"><s>${fmt(p.mrp)}</s><b>${d}% off</b></div>` : ''}
        <div class="lr-del">Sales: ${esc(salesPhoneText())} · UPI Checkout &amp; Pickup</div>
        <div class="stk ${si.cls}" data-stock>${si.text}</div>
        <div class="lr-btns">${out ? `<a class="btn btn-line" target="_blank" rel="noopener" href="${esc(waCatalogUrl())}" data-stop>${icon('wa', 'icon fill')} WhatsApp Catalog</a>` :
          `<button type="button" class="btn btn-amber" data-add="${esc(p.id)}">${icon('cart')} Add to cart</button><button type="button" class="btn btn-orange" data-buynow="${esc(p.id)}">Buy now</button>`}</div>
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
    st.procs.forEach((pr) => chips.push(['procs', pr, pr]));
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
    if (k === 'brands' || k === 'procs' || k === 'ram' || k === 'ssd') { el.checked ? st[k].add(el.value) : st[k].delete(el.value); }
    else if (k === 'pmin' || k === 'pmax') {
      st[k] = Number(el.value) || 0;
      if (st.pmin && st.pmax && st.pmin > st.pmax) { if (k === 'pmin') st.pmax = st.pmin; else st.pmin = st.pmax; }
    }
    else if (k === 'inStock') st.inStock = el.checked;
    else if (k === 'disc') st.disc = el.checked ? Number(el.value) : 0;
  }
  function clearFilters(all) {
    st.brands.clear(); st.procs.clear(); st.ram.clear(); st.ssd.clear(); st.pmin = st.pmax = 0; st.inStock = false; st.disc = 0;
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
      `<button type="button" class="btn btn-orange btn-buy" id="buyNow" data-buynow="${esc(p.id)}" data-qty>${icon('flash', 'icon fill')} BUY NOW</button>`;
    const add = out ? `<button type="button" class="btn btn-amber btn-add" disabled>${icon('cart')} OUT OF STOCK</button>` :
      inCart(p.id) ? `<a class="btn btn-amber btn-add" href="#cart">${icon('cart')} GO TO CART</a>` : `<button type="button" class="btn btn-amber btn-add" data-add="${esc(p.id)}" data-qty>${icon('cart')} ADD TO CART</button>`;
    const w = isWished(p.id);
    const similar = D.products.filter((x) => x.category === p.category && x.id !== p.id && visible(x)).sort((a, b) => rank(a) - rank(b));
    box.innerHTML = `<div class="pdp card" data-id="${esc(p.id)}">
      <div class="pdp-left">
        <div class="gal"><div class="thumbs">${imgs.map((u, i) => `<button type="button" data-thumb="${i}" class="${i ? '' : 'on'}" aria-label="Photo ${i + 1}"><img src="${esc(u)}" alt=""></button>`).join('')}</div>
        <div class="gmain"><div class="gtrack" id="gtrack">${imgs.map((u, i) => `<img src="${esc(u)}" alt="${esc(p.name)} photo ${i + 1}" ${i ? 'loading="lazy"' : ''}>`).join('')}</div>${tagHtml(p)}${imgs.length > 1 ? `<div class="gdots">${imgs.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}</div></div>
        <div class="pdp-btns">${add}${buy}</div>
        <button type="button" class="pdp-wish-btn${w ? ' on' : ''}" data-wish="${esc(p.id)}" aria-pressed="${w}">${icon('heart')} ${w ? 'Wishlisted' : 'Add to wishlist'}</button>
        <button type="button" class="cmp-btn cmp-btn-pdp${isCompared(p.id) ? ' on' : ''}" data-cmp="${esc(p.id)}" aria-pressed="${isCompared(p.id)}">${isCompared(p.id) ? '✓ Added to compare' : '+ Compare'}</button>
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
          <a class="pdp-wa" target="_blank" rel="noopener" href="${esc(waLink(productMsg(p, pQty)))}">${icon('wa', 'icon fill')} Ask on WhatsApp</a>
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
    clearTimeout(cartSyncTimer);
    cartSyncTimer = setTimeout(() => {
      if (Store.currentUser && Store.currentUser()) {
        Store.saveCustomerCart(cart).catch(() => {});
      }
    }, 350);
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
        <div class="c-place"><span class="mtot">${mrpT > tot ? `<s>${fmt(mrpT)}</s>` : ''}<b>${fmt(tot)}</b></span><div class="ec-cart-alt"><a class="btn btn-line" target="_blank" rel="noopener" ${ok.length ? `href="${esc(waLink(orderMessage()))}"` : 'aria-disabled="true" tabindex="-1"'}>${icon('wa', 'icon fill')} Ask on WhatsApp</a><a class="btn btn-orange" id="goCheckout" ${ok.length ? 'href="#checkout"' : 'aria-disabled="true" tabindex="-1"'}>PROCEED TO CHECKOUT</a></div></div>
      </div>
      <aside class="pdbox"><div class="card"><h2>Price details</h2>
        <div class="pd-rows"><div class="pd-row"><span>Price (${nItems} item${nItems === 1 ? '' : 's'})</span><span>${fmt(mrpT)}</span></div>
        <div class="pd-row"><span>Discount</span><span class="g">− ${fmt(mrpT - tot)}</span></div>
        <div class="pd-row"><span>${mode === 'Home delivery' ? 'Delivery charges' : 'Store pickup'}</span><span class="${mode === 'Home delivery' ? '' : 'g'}">${mode === 'Home delivery' ? 'Calculated at checkout' : 'Free'}</span></div>
        <div class="pd-total"><span>Total Amount</span><span id="cTotal">${fmt(tot)}</span></div></div>
        ${mrpT > tot ? `<div class="pd-save">You will save ${fmt(mrpT - tot)} on this order</div>` : '<div style="height:12px"></div>'}
      </div><div class="pd-safe">${icon('shield')} Genuine products. Pay via UPI QR at checkout or inquire directly on WhatsApp.</div></aside>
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

  /* ---------- customer modal (replaces alert/confirm) ---------- */
  function openCustModal(title, html, onMount) {
    $('#custModalTitle').textContent = title;
    $('#custModalBody').innerHTML = html;
    $('#custModal').hidden = false;
    document.body.style.overflow = 'hidden';
    if (typeof onMount === 'function') onMount($('#custModalBody'));
  }
  function closeCustModal() {
    $('#custModal').hidden = true;
    $('#custModalBody').innerHTML = '';
    document.body.style.overflow = '';
  }

  /* ---------- header customer menu sync ---------- */
  function updateCustHeader() {
    const u = Store.currentUser ? Store.currentUser() : null;
    const lbl = $('#custAuthLabel');
    const mobLbl = $('#mobLoginLbl');
    const title = $('#custMenuTitle');
    const lo = $('#custMenuLogout');
    const shortName = u ? ((custProfile?.name || u.displayName || u.email || 'Account').split(' ')[0].slice(0, 12)) : 'Login';
    if (lbl) lbl.textContent = shortName;
    if (mobLbl) mobLbl.textContent = u ? shortName.slice(0, 6) : 'Login';
    if (title) title.textContent = u ? (custProfile?.name || u.displayName || u.email || 'My Account') : 'Sign in / Register';
    if (lo) lo.hidden = !u;
  }

  async function syncCustomerStateOnAuth(opts = {}) {
    const u = Store.currentUser ? Store.currentUser() : null;
    if (!u) {
      custProfile = null;
      custSyncedUid = '';
      custSyncPromise = null;
      custOrders = [];
      updateCustHeader();
      return null;
    }
    if (opts.profile && opts.profile.uid === u.uid) {
      custProfile = opts.profile;
    }
    if (!opts.force && custSyncPromise && custSyncedUid === u.uid) {
      return custSyncPromise;
    }
    if (!opts.force && custSyncedUid === u.uid && custProfile) {
      updateCustHeader();
      return custProfile;
    }
    const targetUid = u.uid;
    custSyncedUid = targetUid;
    custSyncPromise = (async () => {
      try {
        const profPromise = opts.profile && opts.profile.uid === targetUid
          ? Promise.resolve(opts.profile)
          : (custProfile && custProfile.uid === targetUid && !opts.force
              ? Promise.resolve(custProfile)
              : Store.loadCustomerProfile());
        const [prof, remoteCart] = await Promise.all([
          profPromise,
          Store.loadCustomerCart(),
        ]);
        if (Store.currentUser?.()?.uid !== targetUid) return null;
        custProfile = prof;
        if (Array.isArray(prof?.wishlist) && prof.wishlist.length) {
          wish = [...new Set([...prof.wishlist, ...wish])].slice(0, 100);
          try { localStorage.setItem('yida_wish', JSON.stringify(wish)); } catch {}
          renderWishCount();
        }
        if (Array.isArray(remoteCart) && remoteCart.length) {
          const merged = new Map();
          for (const it of [...remoteCart, ...cart]) {
            if (!it || typeof it.id !== 'string') continue;
            const prev = merged.get(it.id) || 0;
            merged.set(it.id, Math.max(prev, Math.floor(Number(it.qty) || 1)));
          }
          cart = [...merged.entries()].map(([id, qty]) => ({ id, qty }));
          normalizeCart();
          saveCart();
        } else if (cart.length) {
          Store.saveCustomerCart(cart).catch(() => {});
        }
        if (Array.isArray(prof?.addresses) && prof.addresses.length && !ckAddrId) {
          ckAddrId = prof.addresses[0].id;
        }
      } catch (err) {
        if (custSyncedUid === targetUid) custSyncedUid = '';
        console.warn('Customer sync error:', err?.message || err);
      } finally {
        if (custSyncedUid === targetUid || !Store.currentUser?.()) {
          custSyncPromise = null;
        }
      }
      updateCustHeader();
      try {
        const postTab = sessionStorage.getItem('yida_post_oauth_tab');
        if (postTab) {
          sessionStorage.removeItem('yida_post_oauth_tab');
          location.hash = '#' + postTab;
          return custProfile;
        }
      } catch {}
      if (view === 'account' || view === 'checkout') {
        if (view === 'account') renderAccount();
        if (view === 'checkout') renderCheckout();
      }
      return custProfile;
    })();
    return custSyncPromise;
  }

  async function ensurePaymentSettings() {
    if (paymentSettings) return paymentSettings;
    try { paymentSettings = await Store.loadPaymentSettings(); }
    catch { paymentSettings = { enabled: false, upiId: '', payeeName: 'Yida Computers', qrImageUrl: '', instructions: '', deliveryCharge: 0, freeDeliveryAbove: 0, pickupInstructions: '' }; }
    return paymentSettings;
  }

  /* ---------- Customer Account (#account) ---------- */
  function renderAccountAuth(box) {
    const isReg = authMode === 'register';
    const isReset = authMode === 'reset';
    box.innerHTML = `<div class="ec-shell"><div class="card ec-auth-wrap">
      <h1>${isReset ? 'Reset Password' : (isReg ? 'Create Customer Account' : 'Sign in to Yida Computers')}</h1>
      <p class="ec-auth-sub">${isReset ? 'Enter your registered email to receive a password reset link.' : 'Manage orders, saved delivery addresses, wishlist, and order tracking securely.'}</p>
      <div class="ec-tabs" role="tablist">
        <button type="button" class="ec-tab${!isReg && !isReset ? ' on' : ''}" data-authmode="login">Sign In</button>
        <button type="button" class="ec-tab${isReg ? ' on' : ''}" data-authmode="register">Create Account</button>
      </div>
      <div id="authMsg"></div>
      <form class="ec-form" id="authForm">
        ${isReg ? `<label class="ec-field">Full Name *<input name="name" required autocomplete="name" placeholder="Your full name"></label>
        <label class="ec-field">Mobile Number *<input name="phone" required inputmode="tel" autocomplete="tel" placeholder="10-digit mobile number"></label>` : ''}
        <label class="ec-field">Email Address *<input name="email" type="email" required autocomplete="email" placeholder="you@example.com"></label>
        ${isReset ? '' : `<label class="ec-field">Password *<input name="password" type="password" required minlength="6" autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="Minimum 6 characters"></label>`}
        <button type="submit" class="btn btn-orange" id="authSubmitBtn">${isReset ? 'Send Reset Link' : (isReg ? 'Create Account' : 'Sign In')}</button>
        ${!isReg && !isReset ? `<button type="button" class="ec-link-btn" data-authmode="reset">Forgot password?</button>` : ''}
      </form>
      <div class="ec-divider">OR</div>
      <button type="button" class="btn ec-google-btn" id="custGoogleBtn">${icon('shield')} Continue with Google</button>
      <p class="ec-note" style="margin-top:14px">Have an Order ID? <a href="#track" style="font-weight:700;color:#1e40af">Track your order</a>.</p>
    </div></div>`;

    const msgEl = $('#authMsg');
    const showMsg = (txt, ok = false) => {
      msgEl.innerHTML = `<div class="${ok ? 'ec-ok' : 'ec-err'}" style="margin-bottom:10px">${esc(txt)}</div>`;
    };
    $('#authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = $('#authSubmitBtn');
      btn.disabled = true;
      msgEl.innerHTML = '';
      try {
        if (isReset) {
          await Store.resetCustomerPassword(f.email.value.trim());
          showMsg('Password reset link sent! Check your email inbox.', true);
        } else if (isReg) {
          const res = await Store.registerCustomer({ name: f.name.value, email: f.email.value, password: f.password.value, phone: f.phone.value });
          if (res?.needsEmailConfirm) {
            showMsg(res.message || 'Check your email inbox to confirm your account, then sign in.', true);
            return;
          }
          await syncCustomerStateOnAuth({ profile: res?.profile });
          toast('Account created!', { iconName: 'check' });
          renderAccount();
        } else {
          const res = await Store.loginCustomerEmail({ email: f.email.value, password: f.password.value });
          await syncCustomerStateOnAuth({ profile: res?.profile });
          toast('Welcome back!', { iconName: 'check' });
          renderAccount();
        }
      } catch (err) {
        showMsg(err?.message || 'Sign-in failed.');
      } finally {
        btn.disabled = false;
      }
    });
    $('#custGoogleBtn').addEventListener('click', async () => {
      const btn = $('#custGoogleBtn');
      btn.disabled = true;
      msgEl.innerHTML = '';
      try {
        const res = await Store.loginCustomerGoogle();
        if (res?.redirecting) return;
        await syncCustomerStateOnAuth({ profile: res?.profile });
        toast('Signed in with Google', { iconName: 'check' });
        renderAccount();
      } catch (err) {
        showMsg(err?.message || 'Google sign-in failed.');
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function renderAccount() {
    const box = $('#vAccount');
    const u = Store.currentUser ? Store.currentUser() : null;
    if (!u) { renderAccountAuth(box); return; }
    if (!custProfile) {
      box.innerHTML = `<div class="ec-shell"><div class="card ec-panel">Loading your account…</div></div>`;
      await syncCustomerStateOnAuth();
    }
    const prof = custProfile || { name: u.displayName || '', email: u.email || '', phone: '', addresses: [], wishlist: [] };
    let panelHtml = '';

    if (acctTab === 'profile') {
      panelHtml = `<div class="card ec-panel">
        <h2>My Profile</h2>
        <div id="profMsg"></div>
        <form class="ec-form" id="profForm" style="max-width:520px">
          <label class="ec-field">Full Name<input name="name" required value="${esc(prof.name)}"></label>
          <label class="ec-field">Email Address<input type="email" value="${esc(prof.email || u.email || '')}" disabled></label>
          <label class="ec-field">Mobile Number<input name="phone" inputmode="tel" value="${esc(prof.phone || '')}" placeholder="10-digit mobile number"></label>
          <div><button type="submit" class="btn btn-blue" id="profSaveBtn">Save Profile</button></div>
        </form>
      </div>`;
    } else if (acctTab === 'addresses') {
      const addrs = Array.isArray(prof.addresses) ? prof.addresses : [];
      const editing = editAddrId ? addrs.find((a) => a.id === editAddrId) : null;
      panelHtml = `<div class="card ec-panel">
        <h2>Saved Addresses <small style="font-size:12.5px;color:var(--muted);font-weight:500">${addrs.length} / 5 saved</small></h2>
        <div id="addrMsg"></div>
        <div class="ec-addr-grid">
          ${addrs.map((a) => `<div class="ec-addr-card">
            <div class="ec-addr-top"><span class="ec-addr-lbl">${esc(a.label || 'Home')}</span><strong>${esc(a.fullName)}</strong></div>
            <p>${esc(a.line1)}${a.landmark ? `, ${esc(a.landmark)}` : ''}<br>${esc(a.city)}, ${esc(a.state)} — <b>${esc(a.pincode)}</b><br>Mobile: ${esc(a.phone)}</p>
            <div class="ec-addr-acts">
              <button type="button" class="btn btn-line btn-sm" data-addredit="${esc(a.id)}">${icon('edit')} Edit</button>
              <button type="button" class="btn btn-line btn-sm" style="color:var(--red-d)" data-addrdel="${esc(a.id)}">${icon('trash')} Remove</button>
            </div>
          </div>`).join('') || '<p class="ec-auth-sub">No saved addresses yet. Add one below for faster checkout.</p>'}
        </div>
        ${addrs.length < 5 || editing ? `<form class="ec-form" id="addrForm" style="border-top:1px solid var(--line2);padding-top:16px">
          <h3 style="margin:0;font-size:15px">${editing ? 'Edit Address' : 'Add New Address'}</h3>
          <div class="ec-form-row">
            <label class="ec-field">Label<select name="label"><option ${editing?.label === 'Home' ? 'selected' : ''}>Home</option><option ${editing?.label === 'Office' ? 'selected' : ''}>Office</option><option ${editing?.label === 'Other' ? 'selected' : ''}>Other</option></select></label>
            <label class="ec-field">Recipient Name *<input name="fullName" required value="${esc(editing?.fullName || prof.name || '')}"></label>
          </div>
          <div class="ec-form-row">
            <label class="ec-field">Mobile Number *<input name="phone" required inputmode="tel" value="${esc(editing?.phone || prof.phone || '')}" placeholder="10-digit mobile"></label>
            <label class="ec-field">PIN Code *<input name="pincode" required inputmode="numeric" maxlength="6" value="${esc(editing?.pincode || '')}" placeholder="6-digit PIN"></label>
          </div>
          <label class="ec-field">House / Street / Area *<input name="line1" required value="${esc(editing?.line1 || '')}"></label>
          <div class="ec-form-row">
            <label class="ec-field">Landmark (optional)<input name="landmark" value="${esc(editing?.landmark || '')}"></label>
            <label class="ec-field">City *<input name="city" required value="${esc(editing?.city || '')}"></label>
          </div>
          <label class="ec-field">State *<input name="state" required value="${esc(editing?.state || 'Maharashtra')}"></label>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="submit" class="btn btn-blue">${editing ? 'Update Address' : 'Save Address'}</button>
            ${editing ? `<button type="button" class="btn btn-line" id="cancelAddrEdit">Cancel</button>` : ''}
          </div>
        </form>` : ''}
      </div>`;
    } else if (acctTab === 'orders') {
      panelHtml = `<div class="card ec-panel"><h2>My Orders</h2><div id="ordersListBox"><p class="ec-auth-sub">Loading your orders…</p></div></div>`;
    } else if (acctTab === 'wishlist') {
      const items = wish.map(prodById).filter((p) => p && p.active !== false);
      panelHtml = `<div class="card ec-panel"><h2>Wishlist (${items.length})</h2>
        ${items.length ? `<div class="ec-wish-grid">${items.map(pcCard).join('')}</div>` : `<div class="empty"><b>Your wishlist is empty</b>Tap the heart icon on any product to save it for later.<br><a class="btn btn-blue" href="#shop">Explore products</a></div>`}
      </div>`;
    } else if (acctTab === 'support') {
      panelHtml = `<div class="card ec-panel">
        <h2>Support Requests</h2>
        <p class="ec-auth-sub">Need help with an order, warranty, repair, or choosing a laptop? Submit a ticket or call Service Desk on <b>${esc(servicePhoneText())}</b>.</p>
        <div id="srMsg"></div>
        <form class="ec-form" id="srForm" style="max-width:620px;margin-top:10px">
          <div class="ec-form-row">
            <label class="ec-field">Subject *<input name="subject" required maxlength="140" placeholder="e.g. Warranty question or delivery update"></label>
            <label class="ec-field">Order ID (optional)<input name="orderId" maxlength="40" placeholder="e.g. YIDA-20261224-XXXXXX"></label>
          </div>
          <label class="ec-field">Message *<textarea name="message" required rows="3" maxlength="1200" placeholder="Share details so our team can help you quickly"></textarea></label>
          <div><button type="submit" class="btn btn-blue" id="srSubmitBtn">Submit Support Request</button></div>
        </form>
        <div class="sr-list" id="srListBox"><p class="ec-auth-sub">Loading your support tickets…</p></div>
      </div>`;
    }

    box.innerHTML = `<div class="ec-shell"><div class="ec-acct-grid">
      <aside class="card ec-acct-nav">
        <div class="ec-acct-user"><b>${esc(prof.name || 'Customer')}</b><small>${esc(prof.email || u.email || '')}</small></div>
        <button type="button" class="ec-nav-item${acctTab === 'profile' ? ' on' : ''}" data-accttab="profile">${icon('user')} Profile</button>
        <button type="button" class="ec-nav-item${acctTab === 'orders' ? ' on' : ''}" data-accttab="orders">${icon('package')} My Orders</button>
        <button type="button" class="ec-nav-item${acctTab === 'addresses' ? ' on' : ''}" data-accttab="addresses">${icon('map')} Saved Addresses</button>
        <button type="button" class="ec-nav-item${acctTab === 'wishlist' ? ' on' : ''}" data-accttab="wishlist">${icon('heart')} Wishlist (${wish.length})</button>
        <button type="button" class="ec-nav-item${acctTab === 'support' ? ' on' : ''}" data-accttab="support">${icon('headset')} Support</button>
        <a class="ec-nav-item" href="#track">${icon('truck')} Track Order</a>
        <button type="button" class="ec-nav-item" style="color:var(--red-d)" id="acctLogoutBtn">${icon('logout')} Sign out</button>
      </aside>
      <div>${panelHtml}</div>
    </div></div>`;

    $('#acctLogoutBtn')?.addEventListener('click', async () => {
      await Store.logout();
      custProfile = null; custSyncedUid = ''; custSyncPromise = null; custOrders = [];
      updateCustHeader();
      toast('Signed out safely', { iconName: 'check' });
      renderAccount();
    });

    if (acctTab === 'profile') {
      $('#profForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        const msg = $('#profMsg');
        try {
          custProfile = await Store.saveCustomerProfile({ name: f.name.value.trim(), phone: f.phone.value.trim() });
          updateCustHeader();
          msg.innerHTML = '<div class="ec-ok" style="margin-bottom:10px">Profile saved.</div>';
        } catch (err) {
          msg.innerHTML = `<div class="ec-err" style="margin-bottom:10px">${esc(err?.message || 'Could not save profile.')}</div>`;
        }
      });
    } else if (acctTab === 'addresses') {
      $('#cancelAddrEdit')?.addEventListener('click', () => { editAddrId = null; renderAccount(); });
      $('#addrForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        const msg = $('#addrMsg');
        const nextAddr = {
          id: editAddrId || ('addr_' + Date.now().toString(36)),
          label: f.label.value,
          fullName: f.fullName.value.trim(),
          phone: f.phone.value.trim(),
          line1: f.line1.value.trim(),
          landmark: f.landmark.value.trim(),
          city: f.city.value.trim(),
          state: f.state.value.trim(),
          pincode: f.pincode.value.trim(),
        };
        const cur = Array.isArray(prof.addresses) ? prof.addresses.slice() : [];
        const idx = cur.findIndex((a) => a.id === nextAddr.id);
        if (idx >= 0) cur[idx] = nextAddr; else cur.push(nextAddr);
        try {
          custProfile = await Store.saveCustomerProfile({ addresses: cur });
          editAddrId = null;
          toast('Address saved', { iconName: 'check' });
          renderAccount();
        } catch (err) {
          msg.innerHTML = `<div class="ec-err" style="margin-bottom:10px">${esc(err?.message || 'Invalid address.')}</div>`;
        }
      });
      $$('[data-addredit]').forEach((b) => b.addEventListener('click', () => { editAddrId = b.dataset.addredit; renderAccount(); }));
      $$('[data-addrdel]').forEach((b) => b.addEventListener('click', () => {
        const aid = b.dataset.addrdel;
        openCustModal('Remove address?', `<p style="margin:0;font-size:14px">Remove this saved address from your account?</p>
          <div class="ecom-modal-acts"><button type="button" class="btn btn-line" data-mclose>Cancel</button><button type="button" class="btn btn-orange" id="confirmAddrDel">Remove</button></div>`, (m) => {
          $('#confirmAddrDel', m).addEventListener('click', async () => {
            closeCustModal();
            try {
              const cur = (custProfile?.addresses || []).filter((a) => a.id !== aid);
              custProfile = await Store.saveCustomerProfile({ addresses: cur });
              toast('Address removed', { iconName: 'check' });
              renderAccount();
            } catch (err) { toast(err?.message || 'Could not remove address.', { iconName: 'info' }); }
          });
        });
      }));
    } else if (acctTab === 'orders') {
      try {
        custOrders = await Store.loadCustomerOrders();
        const listBox = $('#ordersListBox');
        if (!listBox) return;
        if (!custOrders.length) {
          listBox.innerHTML = `<div class="empty"><b>No orders yet</b>When you place an order, it will appear here with live tracking.<br><a class="btn btn-blue" href="#shop">Start shopping</a></div>`;
          return;
        }
        const canCancel = (o) => EC() ? EC().canCustomerCancelOrder(o) : ['Pending', 'Payment Verification'].includes(o.status);
        const canReturn = (o) => EC() ? EC().canCustomerRequestReturn(o) : o.status === 'Delivered';
        listBox.innerHTML = `<div class="ec-order-list">${custOrders.map((o) => `
          <article class="ec-order-card">
            <div class="ec-order-head">
              <div><span class="ec-order-id">${esc(o.orderId)}</span><div style="font-size:12px;color:var(--muted);margin-top:2px">${esc(fmtDate(o.createdAt))} · ${esc(o.deliveryMethod)}</div></div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">${orderBadge(o.status)} ${payBadge(o.paymentStatus)}</div>
            </div>
            <div class="ec-order-items">${(o.items || []).map((it) => `<div class="ec-oi"><img src="${esc(safeImg(it.image))}" alt=""><span><b>${esc(it.name)}</b><br>Qty ${Number(it.qty) || 1} × ${fmt(it.price)}</span></div>`).join('')}</div>
            <div class="ec-order-foot">
              <div><b>Total: ${fmt(o.total)}</b>${o.trackingNumber ? `<div style="font-size:12px;color:var(--muted)">Tracking: ${esc(o.courierName || 'Courier')} · ${esc(o.trackingNumber)}</div>` : ''}</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <a class="btn btn-blue btn-sm" href="#track/${encodeURIComponent(o.orderId)}">${icon('truck')} Track / Proof</a>
                ${canCancel(o) ? `<button type="button" class="btn btn-line btn-sm" style="color:var(--red-d)" data-cancelorder="${esc(o.orderId)}">Cancel Order</button>` : ''}
                ${canReturn(o) ? `<button type="button" class="btn btn-line btn-sm" data-returnorder="${esc(o.orderId)}">Request Return</button>` : ''}
              </div>
            </div>
          </article>`).join('')}</div>`;
      } catch (err) {
        const listBox = $('#ordersListBox');
        if (listBox) listBox.innerHTML = `<div class="ec-err">${esc(err?.message || 'Could not load orders.')}</div>`;
      }
    } else if (acctTab === 'support') {
      const renderTickets = () => {
        const boxList = $('#srListBox');
        if (!boxList) return;
        if (!custTickets.length) {
          boxList.innerHTML = '<p class="ec-auth-sub">No support tickets submitted yet.</p>';
          return;
        }
        boxList.innerHTML = custTickets.map((t) => `<article class="sr-card">
          <div class="sr-head"><b>${esc(t.subject)}</b><span class="sr-badge sr-st-${esc(slugCls(t.status || 'Open'))}">${esc(t.status || 'Open')}</span></div>
          <p style="margin:0;font-size:13px;color:var(--ink2)">${esc(t.message)}</p>
          <small style="color:var(--muted)">${esc(fmtDate(t.createdAt))}${t.orderId ? ` · Order: ${esc(t.orderId)}` : ''}</small>
          ${t.adminReply ? `<div class="sr-reply"><b>Yida Team Reply:</b> ${esc(t.adminReply)}</div>` : ''}
        </article>`).join('');
      };
      Store.loadCustomerSupportRequests()
        .then((rows) => { custTickets = rows || []; renderTickets(); })
        .catch((err) => { const b = $('#srListBox'); if (b) b.innerHTML = `<div class="ec-err">${esc(err?.message || 'Could not load support tickets.')}</div>`; });
      $('#srForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        const btn = $('#srSubmitBtn');
        const msg = $('#srMsg');
        btn.disabled = true;
        msg.innerHTML = '';
        try {
          const created = await Store.createSupportRequest({
            name: prof.name || u.displayName || 'Customer',
            email: prof.email || u.email || '',
            phone: prof.phone || '',
            orderId: f.orderId.value.trim(),
            subject: f.subject.value.trim(),
            message: f.message.value.trim(),
          });
          custTickets = [created, ...custTickets];
          f.reset();
          msg.innerHTML = '<div class="ec-ok" style="margin-bottom:8px">Support request submitted. Our team will reply here soon.</div>';
          renderTickets();
        } catch (err) {
          msg.innerHTML = `<div class="ec-err" style="margin-bottom:8px">${esc(err?.message || 'Could not submit request.')}</div>`;
        } finally {
          btn.disabled = false;
        }
      });
    }
  }

  function captureCkDraft() {
    const g = (id) => { const el = $(id); return el ? el.value : null; };
    const vName = g('#ckName'); if (vName !== null) ckDraft.name = vName;
    const vPhone = g('#ckPhone'); if (vPhone !== null) ckDraft.phone = vPhone;
    const vFull = g('#ckFullName'); if (vFull !== null) ckDraft.fullName = vFull;
    const vLine1 = g('#ckLine1'); if (vLine1 !== null) ckDraft.line1 = vLine1;
    const vLand = g('#ckLandmark'); if (vLand !== null) ckDraft.landmark = vLand;
    const vCity = g('#ckCity'); if (vCity !== null) ckDraft.city = vCity;
    const vState = g('#ckState'); if (vState !== null) ckDraft.state = vState;
    const vPin = g('#ckPin'); if (vPin !== null) ckDraft.pincode = vPin;
    const vUtr = g('#ckUtr'); if (vUtr !== null) ckDraft.utr = vUtr;
    const vCpn = g('#ckCouponIn'); if (vCpn !== null) ckCoupon = vCpn.trim().toUpperCase();
  }

  /* ---------- Checkout (#checkout) ---------- */
  async function renderCheckout() {
    normalizeCart();
    const box = $('#vCheckout');
    const ok = orderableCartLines();
    if (!ok.length) {
      box.innerHTML = `<div class="ec-shell"><div class="card c-empty"><div class="ce-ic">${icon('cart')}</div><b>Your cart is empty</b><p>Add in-stock products before checking out.</p><a class="btn btn-blue" href="#shop">Shop now</a></div></div>`;
      return;
    }
    const u = Store.currentUser ? Store.currentUser() : null;
    if (!u) {
      box.innerHTML = `<div class="ec-shell"><div class="card ec-auth-wrap">
        <h1>Sign in to Checkout</h1>
        <p class="ec-auth-sub">Create an account or sign in with Google/Email so your order, payment proof, and tracking stay safely linked to you.</p>
        <a class="btn btn-orange" href="#account/profile" style="width:100%">Sign In / Register</a>
        <div class="ec-divider">OR</div>
        <a class="btn btn-line" href="#cart" style="width:100%">Back to Cart</a>
      </div></div>`;
      return;
    }

    const ps = await ensurePaymentSettings();
    const ec = EC();
    const subtotal = ok.reduce((a, x) => a + x.p.price * x.c.qty, 0);
    const mrpTotal = ok.reduce((a, x) => a + Math.max(x.p.mrp || 0, x.p.price) * x.c.qty, 0);
    const couponDisc = (ckCouponInfo && ckCouponInfo.ok && subtotal >= (Number(ckCouponInfo.minOrder) || 0))
      ? Math.min(subtotal, Math.round(subtotal * (Number(ckCouponInfo.discountPercent) / 100)))
      : 0;
    const afterCoupon = Math.max(0, subtotal - couponDisc);
    const delCharge = ec ? ec.calculateDeliveryCharge(afterCoupon, ckDelivery, ps) : 0;
    const total = afterCoupon + delCharge;
    const addrs = Array.isArray(custProfile?.addresses) ? custProfile.addresses : [];
    const selAddr = addrs.find((a) => a.id === ckAddrId) || addrs[0] || null;
    if (selAddr && !ckAddrId) ckAddrId = selAddr.id;
    const safeQr = ps.qrImageUrl ? safeImg(ps.qrImageUrl) : '';
    const hasQr = Boolean(ps.qrImageUrl && safeQr && safeQr !== 'favicon.svg');
    const upiDeepLink = (ec && ps.upiId) ? ec.buildUpiDeepLink({ upiId: ps.upiId, payeeName: ps.payeeName || shopName(), amount: total, orderId: 'CHECKOUT' }) : '';

    box.innerHTML = `<div class="ec-shell">
      <h1 style="font-size:21px;margin:0 0 12px">Checkout &amp; UPI Payment</h1>
      <div id="ckErr"></div>
      <div class="ec-ck-grid">
        <div>
          <section class="card ec-ck-step">
            <h2><span class="ec-step-num">1</span> Delivery Method &amp; Details</h2>
            <div class="c-mode" style="margin-bottom:14px">
              <label><input type="radio" name="ckMode" value="Home delivery" ${ckDelivery === 'Home delivery' ? 'checked' : ''}>${icon('truck')} Home Delivery</label>
              <label><input type="radio" name="ckMode" value="Store pickup" ${ckDelivery === 'Store pickup' ? 'checked' : ''}>${icon('store')} Store Pickup (Free)</label>
            </div>
            ${ckDelivery === 'Store pickup' ? `<div class="ec-note">${esc(ps.pickupInstructions || `Pick up your order at ${shopName()}. Call Sales on ${salesPhoneText()} for store pickup timing.`)}</div>
            <div class="ec-form-row" style="margin-top:12px">
              <label class="ec-field">Your Name *<input id="ckName" required value="${esc(ckDraft.name || custProfile?.name || u.displayName || '')}"></label>
              <label class="ec-field">Mobile Number *<input id="ckPhone" required inputmode="tel" value="${esc(ckDraft.phone || custProfile?.phone || '')}" placeholder="10-digit mobile"></label>
            </div>` : `
              ${addrs.length ? `<div class="ec-addr-grid" style="margin-bottom:12px">${addrs.map((a) => `
                <label class="ec-addr-card${ckAddrId === a.id ? ' sel' : ''}" style="cursor:pointer">
                  <div class="ec-addr-top"><span style="display:flex;align-items:center;gap:6px"><input type="radio" name="ckAddr" value="${esc(a.id)}" ${ckAddrId === a.id ? 'checked' : ''}><span class="ec-addr-lbl">${esc(a.label || 'Home')}</span></span><strong>${esc(a.fullName)}</strong></div>
                  <p>${esc(a.line1)}${a.landmark ? `, ${esc(a.landmark)}` : ''}<br>${esc(a.city)}, ${esc(a.state)} — <b>${esc(a.pincode)}</b><br>Mobile: ${esc(a.phone)}</p>
                </label>`).join('')}
                <label class="ec-addr-card${ckAddrId === '__new__' ? ' sel' : ''}" style="cursor:pointer;justify-content:center;align-items:center;text-align:center">
                  <input type="radio" name="ckAddr" value="__new__" ${ckAddrId === '__new__' ? 'checked' : ''}><b>+ Use a new address</b>
                </label>
              </div>` : ''}
              <div id="ckNewAddr" ${(addrs.length && ckAddrId !== '__new__') ? 'hidden' : ''} class="ec-form">
                <div class="ec-form-row">
                  <label class="ec-field">Full Name *<input id="ckFullName" value="${esc(ckDraft.fullName || custProfile?.name || u.displayName || '')}"></label>
                  <label class="ec-field">Mobile Number *<input id="ckPhone" inputmode="tel" value="${esc(ckDraft.phone || custProfile?.phone || '')}" placeholder="10-digit mobile"></label>
                </div>
                <label class="ec-field">House / Street / Area *<input id="ckLine1" value="${esc(ckDraft.line1 || '')}" placeholder="Flat/House no., Street, Locality"></label>
                <div class="ec-form-row">
                  <label class="ec-field">Landmark (optional)<input id="ckLandmark" value="${esc(ckDraft.landmark || '')}"></label>
                  <label class="ec-field">PIN Code *<input id="ckPin" inputmode="numeric" maxlength="6" value="${esc(ckDraft.pincode || '')}" placeholder="6-digit PIN"></label>
                </div>
                <div class="ec-form-row">
                  <label class="ec-field">City *<input id="ckCity" value="${esc(ckDraft.city || '')}"></label>
                  <label class="ec-field">State *<input id="ckState" value="${esc(ckDraft.state || 'Maharashtra')}"></label>
                </div>
              </div>`}
          </section>

          <section class="card ec-ck-step">
            <h2><span class="ec-step-num">2</span> Pay via UPI QR Code</h2>
            <p class="ec-auth-sub" style="margin-bottom:12px">${esc(ps.instructions || 'Scan the QR code below or pay to our UPI ID. After payment, enter your UTR / Transaction Reference ID and upload your payment screenshot so our team can verify and confirm your order.')}</p>
            <div class="ec-upi-box">
              <div class="ec-qr-frame">${hasQr ? `<img src="${esc(safeQr)}" alt="Yida Computers UPI QR Code">` : `<div class="ec-qr-empty">${icon('qr')}<br>QR code pending upload by Admin</div>`}</div>
              <div class="ec-upi-meta">
                <div><small style="color:var(--muted)">Payee Name</small><br><b>${esc(ps.payeeName || shopName())}</b></div>
                <div><small style="color:var(--muted)">Amount Payable</small><br><b style="font-size:20px;color:var(--ink)">${fmt(total)}</b></div>
                ${ps.upiId ? `<div><small style="color:var(--muted)">UPI ID</small><div class="ec-upi-row"><span class="ec-upi-id" id="ckUpiVal">${esc(ps.upiId)}</span><button type="button" class="btn btn-line btn-sm" id="copyUpiBtn">${icon('copy')} Copy</button></div></div>` : `<div class="ec-warn">UPI ID is not configured yet. You can place the order with status <b>Pending</b> and share proof once configured.</div>`}
                ${upiDeepLink ? `<a class="btn btn-blue btn-sm" href="${esc(upiDeepLink)}" style="align-self:flex-start">${icon('flash')} Open UPI App</a>` : ''}
                <p style="margin:4px 0 0;font-size:12px;color:var(--muted)">Note: Orders are never auto-marked paid. Status starts as <b>PENDING VERIFICATION</b> until our admin confirms receipt.</p>
              </div>
            </div>

            <div class="ec-form" style="margin-top:16px">
              <label class="ec-field">UTR / Transaction Reference ID (optional now, required for verification)<input id="ckUtr" value="${esc(ckDraft.utr || '')}" placeholder="e.g. 432198765432 or T2412... (6–40 chars)" maxlength="40"></label>
              <label class="ec-field">Upload Payment Screenshot (JPEG/PNG/WebP, max 2 MB — strictly private)
                <input id="ckProofFile" type="file" accept="image/jpeg,image/png,image/webp">
              </label>
              ${ckFilePreviewUrl ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><img src="${esc(ckFilePreviewUrl)}" alt="Selected payment proof" class="ec-file-preview"><button type="button" class="btn btn-line btn-sm" id="ckRemoveProof">Remove screenshot</button></div>` : ''}
            </div>
          </section>
        </div>

        <aside class="pdbox"><div class="card">
          <h2>Order Summary (${ok.reduce((a, x) => a + x.c.qty, 0)} items)</h2>
          <div style="padding:12px 18px">
            <div class="ec-mini-items">${ok.map(({ c, p }) => `<div class="ec-mini-item"><span><b>${esc(p.name)}</b><small>Qty ${c.qty} × ${fmt(p.price)}</small></span><b>${fmt(p.price * c.qty)}</b></div>`).join('')}</div>
            <div class="ck-coupon-row">
              <input id="ckCouponIn" placeholder="Promo / Coupon code" value="${esc(ckCoupon)}" maxlength="32" aria-label="Promo code">
              <button type="button" class="btn btn-line btn-sm" id="ckApplyCoupon">${couponDisc > 0 ? 'Remove' : 'Apply'}</button>
            </div>
            ${ckCouponInfo && ckCouponInfo.ok && couponDisc > 0 ? `<div class="ck-coupon-ok">Applied <b>${esc(ckCouponInfo.code)}</b> (−${fmt(couponDisc)})</div>` : (ckCouponInfo && !ckCouponInfo.ok ? `<div class="ck-coupon-err">${esc(ckCouponInfo.error || 'Invalid code')}</div>` : '')}
          </div>
          <div class="pd-rows">
            <div class="pd-row"><span>MRP Total</span><span>${fmt(mrpTotal)}</span></div>
            <div class="pd-row"><span>Discount</span><span class="g">− ${fmt(Math.max(0, mrpTotal - subtotal))}</span></div>
            ${couponDisc > 0 ? `<div class="pd-row"><span>Coupon (${esc(ckCouponInfo.code)})</span><span class="g">− ${fmt(couponDisc)}</span></div>` : ''}
            <div class="pd-row"><span>${ckDelivery === 'Store pickup' ? 'Store pickup' : 'Delivery charge'}</span><span class="${delCharge === 0 ? 'g' : ''}">${delCharge === 0 ? 'Free' : fmt(delCharge)}</span></div>
            <div class="pd-total"><span>Total Payable</span><span>${fmt(total)}</span></div>
          </div>
          <div style="padding:0 18px 18px">
            <button type="button" class="btn btn-orange" id="submitOrderBtn" style="width:100%">Submit Order for Verification</button>
          </div>
        </div></aside>
      </div>
    </div>`;

    $$('input[name=ckMode]').forEach((r) => r.addEventListener('change', () => { captureCkDraft(); ckDelivery = r.value; renderCheckout(); }));
    $$('input[name=ckAddr]').forEach((r) => r.addEventListener('change', () => { captureCkDraft(); ckAddrId = r.value; renderCheckout(); }));
    $('#copyUpiBtn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(ps.upiId).then(() => toast('UPI ID copied', { iconName: 'check' })).catch(() => toast(ps.upiId));
    });
    $('#ckApplyCoupon')?.addEventListener('click', async () => {
      captureCkDraft();
      if (couponDisc > 0) { ckCoupon = ''; ckCouponInfo = null; renderCheckout(); return; }
      if (!ckCoupon) { toast('Enter a coupon code first.', { iconName: 'info' }); return; }
      try {
        const res = await Store.previewCoupon(ckCoupon, subtotal);
        ckCouponInfo = res;
        if (res?.ok) toast(`Coupon ${res.code} applied!`, { iconName: 'check' });
        else toast(res?.error || 'Invalid coupon code.', { iconName: 'info' });
        renderCheckout();
      } catch (err) {
        toast(err?.message || 'Could not verify coupon.', { iconName: 'info' });
      }
    });
    $('#ckRemoveProof')?.addEventListener('click', () => {
      captureCkDraft();
      ckFile = null;
      if (ckFilePreviewUrl) URL.revokeObjectURL(ckFilePreviewUrl);
      ckFilePreviewUrl = '';
      renderCheckout();
    });
    $('#ckProofFile')?.addEventListener('change', async (e) => {
      captureCkDraft();
      const f = e.target.files[0];
      if (!f) { ckFile = null; if (ckFilePreviewUrl) URL.revokeObjectURL(ckFilePreviewUrl); ckFilePreviewUrl = ''; renderCheckout(); return; }
      const iv = window.YidaImageValidation;
      if (iv) {
        const check = await iv.validateImageFile(f);
        if (!check.ok) { e.target.value = ''; toast(check.error, { iconName: 'info' }); return; }
      }
      ckFile = f;
      if (ckFilePreviewUrl) URL.revokeObjectURL(ckFilePreviewUrl);
      ckFilePreviewUrl = URL.createObjectURL(f);
      renderCheckout();
    });
    $('#submitOrderBtn')?.addEventListener('click', async () => {
      captureCkDraft();
      const errBox = $('#ckErr');
      errBox.innerHTML = '';
      const btn = $('#submitOrderBtn');
      let shippingAddress = null;
      let customerName = '';
      let customerPhone = '';

      if (ckDelivery === 'Store pickup') {
        customerName = ($('#ckName')?.value || '').trim();
        customerPhone = ($('#ckPhone')?.value || '').trim();
      } else if (addrs.length && ckAddrId && ckAddrId !== '__new__') {
        shippingAddress = addrs.find((a) => a.id === ckAddrId) || null;
        customerName = shippingAddress?.fullName || '';
        customerPhone = shippingAddress?.phone || '';
      } else {
        shippingAddress = {
          fullName: ($('#ckFullName')?.value || '').trim(),
          phone: ($('#ckPhone')?.value || '').trim(),
          line1: ($('#ckLine1')?.value || '').trim(),
          landmark: ($('#ckLandmark')?.value || '').trim(),
          city: ($('#ckCity')?.value || '').trim(),
          state: ($('#ckState')?.value || '').trim(),
          pincode: ($('#ckPin')?.value || '').trim(),
        };
        customerName = shippingAddress.fullName;
        customerPhone = shippingAddress.phone;
      }

      btn.disabled = true;
      btn.textContent = 'Placing order…';
      try {
        const order = await Store.placeOrder({
          cartItems: ok.map((x) => ({ id: x.p.id, qty: x.c.qty })),
          deliveryMethod: ckDelivery,
          shippingAddress,
          customerName,
          customerPhone,
          utr: ($('#ckUtr')?.value || '').trim(),
          screenshotFile: ckFile,
          couponCode: ckCouponInfo?.ok ? ckCouponInfo.code : '',
        });
        lastCreatedOrder = order;
        cart = [];
        ckCoupon = '';
        ckCouponInfo = null;
        ckDraft = { name: '', phone: '', fullName: '', line1: '', landmark: '', city: '', state: 'Maharashtra', pincode: '', utr: '' };
        saveCart();
        ckFile = null;
        if (ckFilePreviewUrl) URL.revokeObjectURL(ckFilePreviewUrl);
        ckFilePreviewUrl = '';
        location.hash = '#order-confirm/' + encodeURIComponent(order.orderId);
      } catch (err) {
        errBox.innerHTML = `<div class="ec-err" style="margin-bottom:12px">${esc(err?.message || 'Could not place order. Please review your details.')}</div>`;
        btn.disabled = false;
        btn.textContent = 'Submit Order for Verification';
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }

  /* ---------- Printable GST Order Receipt ---------- */
  function printOrderReceipt(o) {
    if (!o) return;
    const s = S();
    const w = window.open('', '_blank', 'width=820,height=900');
    if (!w) { toast('Allow pop-ups to print receipt.', { iconName: 'info' }); return; }
    const itemsRows = (o.items || []).map((i) => `<tr><td>${esc(i.name)}</td><td style="text-align:center">${Number(i.qty) || 1}</td><td style="text-align:right">${fmt(i.price)}</td><td style="text-align:right">${fmt(i.lineTotal || i.price * i.qty)}</td></tr>`).join('');
    w.document.write(`<!doctype html><html><head><title>Invoice ${esc(o.orderId)}</title><style>body{font-family:Arial,sans-serif;padding:28px;color:#111;max-width:760px;margin:0 auto}h1{margin:0;font-size:22px}.top{display:flex;justify-content:space-between;border-bottom:2px solid #000;padding-bottom:12px;margin-bottom:18px}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #ddd;padding:8px;font-size:13px}th{background:#f5f6f8;text-align:left}.tot{text-align:right;font-size:14px;line-height:1.7}.print-btn{margin-top:20px;padding:10px 16px;background:#2874f0;color:#fff;border:0;border-radius:6px;cursor:pointer}@media print{.print-btn{display:none}}</style></head><body>
      <div class="top"><div><h1>${esc(s.shopName || 'Yida Computers')}</h1><div>${esc(s.brandSubtitle || 'Yida · By Intus Infotech')}</div><div>Firm: <b>${esc(s.firmName || 'Intus Infotech')}</b> · GSTIN: <b>${esc(s.gstin || '27ADEPW8378E1ZY')}</b></div><div>Sales: ${esc(s.phone || '9921949444')} · Service: ${esc(s.servicePhone || '9607949444')}</div></div><div style="text-align:right"><b>ORDER RECEIPT</b><div>Order ID: <b>${esc(o.orderId)}</b></div><div>Date: ${esc(fmtDate(o.createdAt))}</div><div>Status: ${esc(o.status)}</div><div>Payment: ${esc(o.paymentStatus)}</div></div></div>
      <div><b>Customer:</b> ${esc(o.customerName)} (${esc(o.customerPhone)}) ${o.customerEmail ? `· ${esc(o.customerEmail)}` : ''}<br><b>Method:</b> ${esc(o.deliveryMethod)}${o.shippingAddress ? `<br><b>Address:</b> ${esc(o.shippingAddress.line1)}, ${esc(o.shippingAddress.city)}, ${esc(o.shippingAddress.state)} — ${esc(o.shippingAddress.pincode)}` : ''}</div>
      <table><thead><tr><th>Product</th><th style="text-align:center">Qty</th><th style="text-align:right">Unit Price</th><th style="text-align:right">Amount</th></tr></thead><tbody>${itemsRows}</tbody></table>
      <div class="tot">Subtotal: ${fmt(o.subtotal)}${Number(o.couponDiscount) > 0 ? `<br>Coupon (${esc(o.couponCode || '')}): − ${fmt(o.couponDiscount)}` : ''}<br>Delivery: ${Number(o.deliveryCharge) > 0 ? fmt(o.deliveryCharge) : 'Free'}<br><b style="font-size:17px">Grand Total: ${fmt(o.total)}</b></div>
      <p style="font-size:11.5px;color:#555;margin-top:24px">This is a computer-generated order receipt from ${esc(s.shopName || 'Yida Computers')} (${esc(s.firmName || 'Intus Infotech')}). Payment is subject to manual verification.</p>
      <button class="print-btn" onclick="window.print()">Print / Save as PDF</button></body></html>`);
    w.document.close();
  }

  /* ---------- Order Confirmation (#order-confirm/{id}) ---------- */
  function renderOrderConfirm(oid) {
    const box = $('#vOrderConfirm');
    const o = lastCreatedOrder && (!oid || lastCreatedOrder.orderId === oid) ? lastCreatedOrder : null;
    const displayId = o ? o.orderId : oid;
    const waText = `Hello ${shopName()}! I placed order *${displayId}*${o ? ` for ${fmt(o.total)}` : ''}. Payment status: ${o?.paymentStatus || 'Pending verification'}.`;
    box.innerHTML = `<div class="ec-shell"><div class="card ec-confirm">
      <div class="ec-confirm-ic">${icon('clock')}</div>
      <h1>Order Submitted — Payment Verification Pending</h1>
      <p class="ec-auth-sub">Thank you for shopping with <b>${esc(shopName())}</b>! Your order has been created and stock reserved. Payment is <b>never auto-approved</b>; our team will manually verify your UPI transaction and confirm your order.</p>
      <div class="ec-confirm-id">${esc(displayId)} <button type="button" class="btn btn-line btn-sm" id="copyOidBtn">${icon('copy')} Copy</button></div>
      <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap">${orderBadge(o?.status || 'Payment Verification')} ${payBadge(o?.paymentStatus || 'Submitted')}</div>
      ${o ? `<div class="ec-confirm-meta">
        <div><b>Total Payable:</b> ${fmt(o.total)} (${esc(o.deliveryMethod)})${Number(o.couponDiscount) > 0 ? ` · Coupon ${esc(o.couponCode)}: −${fmt(o.couponDiscount)}` : ''}</div>
        <div><b>Customer:</b> ${esc(o.customerName)} · ${esc(o.customerPhone)}</div>
        ${o.shippingAddress ? `<div><b>Address:</b> ${esc(o.shippingAddress.line1)}, ${esc(o.shippingAddress.city)}, ${esc(o.shippingAddress.state)} — ${esc(o.shippingAddress.pincode)}</div>` : ''}
        <div style="margin-top:8px"><b>Items:</b> ${(o.items || []).map((i) => `${esc(i.name)} × ${i.qty}`).join(', ')}</div>
        ${o.screenshotMessage ? `<div class="ec-warn" style="margin-top:10px">${esc(o.screenshotMessage)}</div>` : ''}
      </div>` : ''}
      <div class="ec-confirm-acts">
        <a class="btn btn-blue" href="#track/${encodeURIComponent(displayId)}">${icon('truck')} Track Order</a>
        ${o ? `<button type="button" class="btn btn-line" id="printReceiptBtn">${icon('download')} Receipt / Invoice</button>` : ''}
        <a class="btn btn-orange" target="_blank" rel="noopener" href="${esc(waLink(waText))}">${icon('wa', 'icon fill')} Share on Sales WhatsApp</a>
        <a class="btn btn-line" href="#account/orders">My Orders</a>
      </div>
    </div></div>`;
    $('#copyOidBtn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(displayId).then(() => toast('Order ID copied', { iconName: 'check' })).catch(() => toast(displayId));
    });
    $('#printReceiptBtn')?.addEventListener('click', () => printOrderReceipt(o));
  }

  /* ---------- Order Tracking (#track / #track/{id}) ---------- */
  async function loadTrack(oid) {
    trackOrderId = String(oid || '').trim().toUpperCase();
    trackErr = '';
    trackBundle = null;
    if (!trackOrderId) { renderTrack(); return; }
    const u = Store.currentUser ? Store.currentUser() : null;
    if (!u) { trackErr = 'Please sign in to the customer account used for this order to view private tracking details.'; renderTrack(); return; }
    trackLoading = true;
    renderTrack();
    try {
      trackBundle = await Store.loadOrderBundle(trackOrderId);
    } catch (err) {
      trackErr = err?.message || 'Could not find that order under your account.';
    } finally {
      trackLoading = false;
      renderTrack();
    }
  }

  function renderTrack() {
    const box = $('#vTrack');
    const b = trackBundle;
    const o = b?.order;
    const p = b?.payment;
    const t = b?.tracking;
    const canResubmit = Boolean(p && ['Pending', 'Rejected'].includes(p.status));
    const events = Array.isArray(t?.events) ? t.events.slice().reverse() : [];
    const trackUrl = o?.trackingUrl ? safeExternalUrl(o.trackingUrl, { allowedProtocols: ['https:'], allowRelative: false, fallback: '' }) : '';

    box.innerHTML = `<div class="ec-shell"><div class="card ec-panel">
      <h2>Track Your Order</h2>
      <form class="ec-track-search" id="trackForm">
        <input id="trackInput" placeholder="Enter Order ID (e.g. YIDA-20261224-XXXXXX)" value="${esc(trackOrderId)}">
        <button type="submit" class="btn btn-blue">Track Order</button>
      </form>
      ${trackLoading ? '<p class="ec-auth-sub">Checking order status…</p>' : ''}
      ${trackErr ? `<div class="ec-err" style="margin-bottom:12px">${esc(trackErr)} ${!Store.currentUser() ? `<a href="#account/profile" style="color:#991b1b;text-decoration:underline;margin-left:6px">Sign in</a>` : ''}</div>` : ''}
      ${o ? `<div class="ec-order-card">
        <div class="ec-order-head">
          <div><span class="ec-order-id">${esc(o.orderId)}</span><div style="font-size:12px;color:var(--muted)">Placed ${esc(fmtDate(o.createdAt))} · ${esc(o.deliveryMethod)}</div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">${orderBadge(o.status)} ${payBadge(p?.status || o.paymentStatus)}</div>
        </div>
        <div class="ec-order-items">${(o.items || []).map((it) => `<div class="ec-oi"><img src="${esc(safeImg(it.image))}" alt=""><span><b>${esc(it.name)}</b><br>Qty ${it.qty} × ${fmt(it.price)}</span></div>`).join('')}</div>
        <div style="font-size:13.5px;line-height:1.6">
          <b>Total:</b> ${fmt(o.total)} · <b>UTR:</b> ${esc(p?.utr || 'Not submitted yet')}
          ${o.courierName || o.trackingNumber ? `<br><b>Courier:</b> ${esc(o.courierName || '-')} · <b>Tracking #:</b> ${esc(o.trackingNumber || '-')}${trackUrl ? ` · <a href="${esc(trackUrl)}" target="_blank" rel="noopener" style="color:var(--blue);font-weight:700">Open courier link ↗</a>` : ''}` : ''}
          ${o.estimatedDelivery ? `<br><b>Estimated Delivery:</b> ${esc(o.estimatedDelivery)}` : ''}
          ${o.shippingAddress ? `<br><b>Ship To:</b> ${esc(o.shippingAddress.fullName)}, ${esc(o.shippingAddress.line1)}, ${esc(o.shippingAddress.city)}, ${esc(o.shippingAddress.state)} — ${esc(o.shippingAddress.pincode)}` : ''}
        </div>
        ${canResubmit ? `<form class="ec-form" id="resubmitForm" style="border-top:1px solid var(--line2);padding-top:14px">
          <h3 style="margin:0;font-size:15px">${p.status === 'Rejected' ? 'Payment Rejected — Resubmit Proof' : 'Submit UPI Payment Proof'}</h3>
          <label class="ec-field">UTR / Transaction Reference ID *<input name="utr" required maxlength="40" placeholder="Enter your UPI UTR / reference number"></label>
          <label class="ec-field">Screenshot (optional — JPEG/PNG/WebP, max 2 MB)<input name="file" type="file" accept="image/jpeg,image/png,image/webp"></label>
          <div><button type="submit" class="btn btn-orange" id="resubBtn">Submit for Verification</button></div>
        </form>` : ''}
        <div style="border-top:1px solid var(--line2);padding-top:14px">
          <h3 style="margin:0 0 8px;font-size:15px">Order Timeline</h3>
          <div class="ec-timeline">${events.map((ev) => `<div class="ec-tl-item"><b>${esc(ev.status)}</b><p>${esc(ev.note || '')}</p><small>${esc(fmtDate(ev.at))} · ${esc(ev.by || '')}</small></div>`).join('') || '<p class="ec-auth-sub">No timeline events yet.</p>'}</div>
        </div>
      </div>` : (!trackLoading && !trackErr ? '<p class="ec-auth-sub">Enter your Order ID above to view status, courier tracking, and payment verification history.</p>' : '')}
    </div></div>`;

    $('#trackForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = ($('#trackInput')?.value || '').trim().toUpperCase();
      if (id) location.hash = '#track/' + encodeURIComponent(id);
    });
    $('#resubmitForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const btn = $('#resubBtn');
      btn.disabled = true;
      try {
        const res = await Store.resubmitPaymentProof(o.orderId, {
          utr: f.utr.value.trim(),
          screenshotFile: f.file.files[0] || null,
        });
        toast(res.screenshotMessage ? 'UTR submitted (share screenshot on WhatsApp if needed)' : 'Payment proof submitted for verification!', { iconName: 'check' });
        await loadTrack(o.orderId);
      } catch (err) {
        toast(err?.message || 'Could not submit payment proof.', { iconName: 'info' });
        btn.disabled = false;
      }
    });
  }

  /* ---------- routing ---------- */
  function parseHash() {
    let h = location.hash.slice(1);
    try { h = decodeURIComponent(h); } catch {}
    if (h.startsWith('p=')) return { v: 'product', id: h.slice(2) };
    if (h === 'cart') return { v: 'cart' };
    if (h === 'checkout') return { v: 'checkout' };
    if (h.startsWith('order-confirm/')) return { v: 'order-confirm', id: h.slice(14) };
    if (h === 'account' || h.startsWith('account/')) return { v: 'account', tab: h.slice(8) || 'profile' };
    if (h === 'track' || h.startsWith('track/')) return { v: 'track', id: h.slice(6) || '' };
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
    document.body.classList.toggle('checkout-on', v === 'checkout');
    $$('.bnav [data-tab]').forEach((b) => b.classList.toggle('on', (b.dataset.tab === 'home' && v === 'home') || (b.dataset.tab === 'cart' && v === 'cart') || (b.dataset.tab === 'cats' && v === 'shop')));
  }
  function route() {
    if (!D) return;
    if (curHash !== null) scrollMem[curHash] = window.scrollY;
    const r = parseHash(), key = location.hash || '#';
    closeSheet(); $('#suggest').hidden = true;
    $('#custAcctWrap')?.classList.remove('open'); $('#custAuthBtn')?.setAttribute('aria-expanded', 'false');
    $('#contactAcctWrap')?.classList.remove('open'); $('#acctBtn')?.setAttribute('aria-expanded', 'false');
    if (r.v === 'product') { if (pId !== r.id) pQty = 1; pId = r.id; show('product'); renderProduct(); window.scrollTo(0, 0); }
    else if (r.v === 'cart') { show('cart'); renderCart(); document.title = 'My Cart | ' + shopName(); window.scrollTo(0, 0); }
    else if (r.v === 'checkout') { show('checkout'); renderCheckout(); document.title = 'Checkout | ' + shopName(); window.scrollTo(0, 0); }
    else if (r.v === 'order-confirm') { show('order-confirm'); renderOrderConfirm(r.id); document.title = 'Order Submitted | ' + shopName(); window.scrollTo(0, 0); }
    else if (r.v === 'account') {
      acctTab = ['profile', 'addresses', 'orders', 'wishlist', 'support'].includes(r.tab) ? r.tab : 'profile';
      show('account'); renderAccount(); document.title = 'My Account | ' + shopName(); window.scrollTo(0, 0);
    }
    else if (r.v === 'track') { show('track'); loadTrack(r.id); document.title = 'Track Order | ' + shopName(); window.scrollTo(0, 0); }
    else if (r.v === 'shop') {
      clearFilters(true);
      if (r.cat) st.cat = D.categories.some((c) => c.id === r.cat) ? r.cat : 'all';
      if (r.q) { st.q = r.q; $('#q').value = r.q; }
      if (r.brand) st.brandQ = r.brand;
      if (r.deals) { st.deals = true; }
      if (r.max) st.pmax = PRICES.find((x) => x >= r.max) || r.max;
      show('shop'); renderList();
      const plainTitle = st.q ? `“${st.q}”` : (st.deals ? 'Deals of the Day' : (st.brandQ ? st.brandQ + ' products' : (st.cat === 'all' ? 'All products' : catName(st.cat))));
      document.title = plainTitle + ' | ' + shopName();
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
      const bnBtn = t.closest('[data-buynow]'); if (bnBtn) {
        e.preventDefault(); e.stopPropagation();
        const id = bnBtn.dataset.buynow;
        const p = prodById(id);
        if (!p || Number(p.stock) <= 0) { toast('This product is out of stock.', { iconName: 'info' }); return; }
        const qAdd = bnBtn.hasAttribute('data-qty') ? pQty : 1;
        const line = cart.find((c) => c.id === id);
        if (line) line.qty = Math.min(Number(p.stock), Math.max(line.qty, qAdd));
        else cart.push({ id, qty: Math.min(Number(p.stock), qAdd) });
        saveCart();
        location.hash = '#checkout';
        return;
      }
      const wBtn = t.closest('[data-wish]'); if (wBtn) { e.preventDefault(); e.stopPropagation(); toggleWish(wBtn.dataset.wish); return; }
      const cBtn = t.closest('[data-cmp]'); if (cBtn) { e.preventDefault(); e.stopPropagation(); toggleCompare(cBtn.dataset.cmp); return; }
      if (t.closest('#compareOpenBtn')) { openCompareModal(); return; }
      if (t.closest('#compareClearBtn')) { compareIds = []; updateCompareBar(); return; }
      if (t.closest('#aiFab')) { openAiModal(); return; }
      if (t.closest('#aiModalClose') || t.id === 'aiModal') { closeAiModal(); return; }
      const am = t.closest('[data-authmode]'); if (am) { authMode = am.dataset.authmode; renderAccount(); return; }
      const at = t.closest('[data-accttab]'); if (at) { location.hash = '#account/' + encodeURIComponent(at.dataset.accttab); return; }
      const co = t.closest('[data-cancelorder]'); if (co) {
        const oid = co.dataset.cancelorder;
        openCustModal('Cancel Order?', `<p style="margin:0;font-size:13.5px">Order <b>${esc(oid)}</b> will be marked cancelled. Please share a brief reason.</p>
          <label class="ec-field">Reason<textarea id="cancelReasonIn" rows="2" placeholder="Changed mind / ordered by mistake"></textarea></label>
          <div class="ecom-modal-acts"><button type="button" class="btn btn-line" data-mclose>Keep Order</button><button type="button" class="btn btn-orange" id="doCancelOrder">Cancel Order</button></div>`, (m) => {
          $('#doCancelOrder', m).addEventListener('click', async () => {
            const reason = ($('#cancelReasonIn', m).value || 'Cancelled by customer').trim();
            closeCustModal();
            try { await Store.requestOrderCancel(oid, reason); toast('Order cancelled', { iconName: 'check' }); renderAccount(); }
            catch (err) { toast(err?.message || 'Could not cancel order.', { iconName: 'info' }); }
          });
        });
        return;
      }
      const ro = t.closest('[data-returnorder]'); if (ro) {
        const oid = ro.dataset.returnorder;
        openCustModal('Request Return', `<p style="margin:0;font-size:13.5px">Submit a return request for order <b>${esc(oid)}</b>.</p>
          <label class="ec-field">Reason *<textarea id="retReasonIn" rows="2" required placeholder="Describe the issue with the product"></textarea></label>
          <div class="ecom-modal-acts"><button type="button" class="btn btn-line" data-mclose>Cancel</button><button type="button" class="btn btn-orange" id="doReturnOrder">Submit Return</button></div>`, (m) => {
          $('#doReturnOrder', m).addEventListener('click', async () => {
            const reason = ($('#retReasonIn', m).value || '').trim();
            if (!reason) { toast('Please enter a return reason.', { iconName: 'info' }); return; }
            closeCustModal();
            try { await Store.requestOrderReturn(oid, reason); toast('Return request submitted', { iconName: 'check' }); renderAccount(); }
            catch (err) { toast(err?.message || 'Could not request return.', { iconName: 'info' }); }
          });
        });
        return;
      }
      if (t.closest('[data-mclose]') || t.closest('#custModalClose') || t.id === 'custModal') { closeCustModal(); return; }
      if (t.closest('#custMenuLogout')) {
        Store.logout().then(() => {
          custProfile = null; custSyncedUid = ''; custSyncPromise = null; custOrders = []; custTickets = [];
          cart = []; wish = [];
          teardownYeLiveChat();
          try { yeMessages = [defaultWelcomeMsg()]; } catch { yeMessages = []; }
          try {
            ['yida_cart', 'atoz_cart', 'yida_wish', 'yida_cust', 'atoz_cust'].forEach((k) => localStorage.removeItem(k));
            ['yida_post_oauth_tab', 'yida_expert_chat_v1'].forEach((k) => sessionStorage.removeItem(k));
          } catch {}
          renderCartCount(); renderWishCount(); updateCustHeader();
          toast('Signed out safely', { iconName: 'check' });
          if (view === 'account') renderAccount();
          if (view === 'cart') renderCart();
        });
        return;
      }
      if (t.closest('[data-stop]')) return;
      const sec = t.closest('a[href="#services"],a[href="#visit"],a[href="#reviews"]'); if (sec && location.hash === sec.getAttribute('href')) { e.preventDefault(); route(); return; }
      const home = t.closest('a[href="#"]'); if (home) { e.preventDefault(); if (location.hash && location.hash !== '#') { history.pushState(null, '', location.pathname + location.search); } route(); if (!location.hash) window.scrollTo({ top: 0, behavior: RM ? 'auto' : 'smooth' }); return; }
      const op = t.closest('[data-open]'); if (op && !t.closest('a,button:not([data-open])')) { location.hash = '#p=' + encodeURIComponent(op.dataset.open); return; }
      const so = t.closest('[data-sort]'); if (so) { st.sort = so.dataset.sort; renderList(); return; }
      const ss = t.closest('[data-ssort]'); if (ss) { st.sort = ss.dataset.ssort; closeSheet(); renderList(); return; }
      const fc = t.closest('[data-fcat]'); if (fc) { const c = fc.dataset.fcat; location.hash = c === 'all' ? '#shop' : '#shop/' + encodeURIComponent(c); return; }
      if (t.closest('[data-fclear]')) { clearFilters(true); if (location.hash !== '#shop') { location.hash = '#shop'; } else refreshListing(); return; }
      const ch = t.closest('[data-chip]'); if (ch) { const k = ch.dataset.chip, v = ch.dataset.v; if (k === 'brands' || k === 'procs' || k === 'ram' || k === 'ssd') st[k].delete(v); else if (k === 'q' || k === 'brandQ' || k === 'deals') { location.hash = st.cat !== 'all' ? '#shop/' + encodeURIComponent(st.cat) : '#shop'; return; } else st[k] = k === 'inStock' ? false : 0; refreshListing(); return; }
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
      const cab = t.closest('#custAuthBtn'); if (cab) { const a = cab.parentNode; const open = a.classList.toggle('open'); cab.setAttribute('aria-expanded', String(open)); $('#contactAcctWrap')?.classList.remove('open'); $('#acctBtn')?.setAttribute('aria-expanded', 'false'); return; }
      const ab = t.closest('#acctBtn'); if (ab) { const a = ab.parentNode; const open = a.classList.toggle('open'); ab.setAttribute('aria-expanded', String(open)); $('#custAcctWrap')?.classList.remove('open'); $('#custAuthBtn')?.setAttribute('aria-expanded', 'false'); return; }
      if (!t.closest('.acct')) {
        $$('.acct').forEach((a) => a.classList.remove('open'));
        $('#acctBtn')?.setAttribute('aria-expanded', 'false');
        $('#custAuthBtn')?.setAttribute('aria-expanded', 'false');
      }
      if (!t.closest('#searchBox')) $('#suggest').hidden = true;
      if (t.closest('.cat-sheet a')) closeSheet();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAiModal();
        closeCustModal();
        closeSheet(); $('#suggest').hidden = true;
        $$('.acct').forEach((a) => a.classList.remove('open'));
        $('#acctBtn')?.setAttribute('aria-expanded', 'false');
        $('#custAuthBtn')?.setAttribute('aria-expanded', 'false');
      }
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open][tabindex]')) { e.preventDefault(); location.hash = '#p=' + encodeURIComponent(e.target.dataset.open); }
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('[data-f]')) { setFilterFromInput(t); refreshListing(); return; }
      if (t.name === 'mode') { readCust(); ckDelivery = cust.mode === 'Home delivery' ? 'Home delivery' : 'Store pickup'; renderCart(); return; }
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

  /* ---------- Compact AI Computer Shopping Assistant + Smart Pop-up Nudge ---------- */
  const AI_NUDGES = [
    ['Yida Expert · Ask me!', 'Coding, video editing or gaming PC? I’ll compare live stock.'],
    ['Need a coding laptop?', 'Tell me your budget — e.g. under ₹60,000 — I’ll pick the best.'],
    ['Video editing or 4K PC?', 'Compare RAM, GPU & SSD side-by-side in 1 click.'],
    ['Student / Office budget?', 'Ask Yida Expert for best value laptops in stock right now!'],
  ];
  let nudgeIdx = 0;
  let nudgeTimer = null;
  let nudgeDismissed = false;
  try { nudgeDismissed = sessionStorage.getItem('yida_ai_nudge_off') === '1'; } catch {}

  function hideAiNudge(persist = false) {
    const el = $('#aiNudge');
    if (el) el.hidden = true;
    clearTimeout(nudgeTimer);
    if (persist) {
      nudgeDismissed = true;
      try { sessionStorage.setItem('yida_ai_nudge_off', '1'); } catch {}
    }
  }

  function scheduleAiNudge(delayMs = 5500) {
    if (nudgeDismissed || aiState.open) return;
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => {
      if (nudgeDismissed || aiState.open || document.hidden || view === 'checkout') {
        scheduleAiNudge(12000);
        return;
      }
      const el = $('#aiNudge');
      const t = $('#aiNudgeTitle');
      const tx = $('#aiNudgeText');
      if (!el || !t || !tx) return;
      const [head, body] = AI_NUDGES[nudgeIdx % AI_NUDGES.length];
      nudgeIdx++;
      t.textContent = head;
      tx.textContent = body;
      el.hidden = false;
      nudgeTimer = setTimeout(() => {
        if (el) el.hidden = true;
        scheduleAiNudge(22000);
      }, 6500);
    }, delayMs);
  }

  function initAiNudge() {
    $('#aiNudgeClose')?.addEventListener('click', (e) => { e.stopPropagation(); hideAiNudge(true); });
    $('#aiNudgeBtn')?.addEventListener('click', () => { hideAiNudge(false); openAiModal(); });
    scheduleAiNudge(4500);
  }

  const YE_CHAT_KEY = 'yida_expert_chat_v1';
  let yeBound = false;
  let yeFiltersOpen = false;
  function defaultWelcomeMsg() {
    return {
      role: 'bot',
      text: 'Namaskar! Mi Yida Expert. Coding, gaming, video editing ki office sathi PC/laptop pahije? Tumcha budget sanga — Marathi, Hinglish ki English madhe!',
      recommendations: [],
      followUpPrompts: ['Coding laptop under ₹60,000', 'Video editing PC', 'Gaming laptop under ₹80,000', 'Budget laptop under ₹50,000'],
      isWelcome: true,
    };
  }
  function loadYeMessages() {
    try {
      const raw = sessionStorage.getItem(YE_CHAT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) return parsed.slice(-20);
      }
    } catch {}
    return [defaultWelcomeMsg()];
  }
  let yeMessages = loadYeMessages();
  function saveYeMessages() {
    try { sessionStorage.setItem(YE_CHAT_KEY, JSON.stringify(yeMessages.slice(-20))); } catch {}
  }
  function setYeBadge(text) {
    const badge = $('#aiEngineBadge');
    if (badge) badge.innerHTML = `<i></i>${esc(text)}`;
  }
  function renderYeFilters() {
    const box = $('#yeFilters');
    const btn = $('#yeFilterBtn');
    if (!box) return;
    box.hidden = !yeFiltersOpen;
    if (btn) btn.classList.toggle('on', yeFiltersOpen);
    if (!yeFiltersOpen) return;
    const eng = AI_ENG();
    const useCases = eng ? eng.USE_CASES : [];
    const presets = eng ? eng.BUDGET_PRESETS : [];
    const liveProds = (D && Array.isArray(D.products) ? D.products : []).filter((p) => p && p.active !== false && Number(p.stock) > 0);
    const brands = [...new Set(liveProds.map((p) => p.brand).filter(Boolean))].sort();
    const cats = D && Array.isArray(D.categories) ? D.categories : [];
    box.innerHTML = `
      <select id="yeUseSel" aria-label="Use case" class="ye-flt-wide">
        <option value="">Any purpose</option>
        ${useCases.map((u) => `<option value="${esc(u.id)}" ${aiState.useCase === u.id ? 'selected' : ''}>${esc(u.label)}</option>`).join('')}
      </select>
      <select id="aiBudgetSel" aria-label="Budget range">
        <option value="">Any budget</option>
        ${presets.map((b) => `<option value="${b.min}-${b.max}" ${aiState.minBudget === b.min && aiState.maxBudget === b.max ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
      </select>
      <select id="aiCatSel" aria-label="Category">
        <option value="">All categories</option>
        ${cats.map((c) => `<option value="${esc(c.id)}" ${aiState.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select id="aiBrandSel" aria-label="Brand" class="ye-flt-wide">
        <option value="">Any brand</option>
        ${brands.map((b) => `<option value="${esc(b)}" ${aiState.brand === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}
      </select>`;
    $('#yeUseSel', box)?.addEventListener('change', (ev) => { aiState.useCase = ev.target.value || ''; });
    $('#aiBudgetSel', box)?.addEventListener('change', (ev) => {
      const [mn, mx] = String(ev.target.value || '0-0').split('-').map(Number);
      aiState.minBudget = mn || 0;
      aiState.maxBudget = mx || 0;
    });
    $('#aiCatSel', box)?.addEventListener('change', (ev) => { aiState.category = ev.target.value || ''; });
    $('#aiBrandSel', box)?.addEventListener('change', (ev) => { aiState.brand = ev.target.value || ''; });
  }
  function bindYeChrome() {
    if (yeBound) return;
    yeBound = true;
    $('#yeFilterBtn')?.addEventListener('click', () => {
      yeFiltersOpen = !yeFiltersOpen;
      renderYeFilters();
    });
    $('#yeClearBtn')?.addEventListener('click', () => {
      aiState.useCase = '';
      aiState.minBudget = 0;
      aiState.maxBudget = 0;
      aiState.category = '';
      aiState.brand = '';
      aiState.error = '';
      yeMessages = [defaultWelcomeMsg()];
      saveYeMessages();
      if (yeFiltersOpen) renderYeFilters();
      renderAiModal();
      setYeBadge('Online · Yida Computers Support');
    });
    $('#yeComposer')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const inp = $('#aiQueryIn');
      const text = String(inp?.value || '').trim();
      if (!text && !aiState.useCase && !aiState.maxBudget && !aiState.category && !aiState.brand) {
        inp?.focus();
        return;
      }
      if (inp) inp.value = '';
      aiState.query = text;
      runAiQuery();
    });
    const salesLink = $('#yeSalesLink');
    if (salesLink) {
      const num = salesPhoneText();
      salesLink.textContent = num;
      salesLink.href = 'tel:+91' + String(num).replace(/\D/g, '').slice(-10);
    }
  }
  function openAiModal() {
    const m = $('#aiModal');
    const fab = $('#aiFab');
    if (!m) return;
    bindYeChrome();
    hideAiNudge(false);
    aiState.open = true;
    m.hidden = false;
    if (fab) fab.hidden = true;
    if (window.innerWidth <= 860) document.body.style.overflow = 'hidden';
    renderYeFilters();
    renderAiModal();
    setTimeout(() => $('#aiQueryIn')?.focus(), 100);
  }
  function closeAiModal() {
    const m = $('#aiModal');
    const fab = $('#aiFab');
    if (!m) return;
    aiState.open = false;
    m.hidden = true;
    if (fab) fab.hidden = false;
    document.body.style.overflow = '';
    scheduleAiNudge(20000);
  }
  function renderBotRecsHtml(msg) {
    const eng = AI_ENG();
    const recs = Array.isArray(msg.recommendations) ? msg.recommendations : [];
    const liveRecs = recs.filter((rec) => {
      const p = prodById(rec.id) || rec.product;
      return Boolean(p && Number(p.stock) > 0);
    });
    const cardsHtml = liveRecs.length ? `<div class="ye-prod-list">${liveRecs.map((rec, idx) => {
      const p = prodById(rec.id) || rec.product;
      const isBest = Boolean(rec.bestPick || (idx === 0 && !liveRecs.some((x) => x.bestPick)));
      const whyText = rec.aiSummary || rec.why || (Array.isArray(rec.reasons) ? rec.reasons.slice(0, 2).join(' · ') : '');
      return `<article class="ye-prod-card${isBest ? ' best' : ''}">
        <img class="ye-prod-img" src="${esc(img0(p))}" alt="${esc(p.name)}">
        <div class="ye-prod-info">
          ${isBest ? `<span class="ai-best-badge">★ Best match</span>` : ''}
          <h3 class="ye-prod-title"><a href="#p=${encodeURIComponent(p.id)}" data-ai-close>${esc(p.name)}</a></h3>
          <div class="ye-prod-meta"><b>${fmt(p.price)}</b><span>In stock (${Number(p.stock)})</span></div>
          ${whyText ? `<p class="ye-prod-why">${esc(whyText)}</p>` : ''}
          <div class="ye-prod-acts">
            <button type="button" class="btn btn-amber" data-ai-add="${esc(p.id)}">Add to cart</button>
            <button type="button" class="btn btn-line" data-cmp="${esc(p.id)}">${isCompared(p.id) ? '✓ Comparing' : '+ Compare'}</button>
            <a class="btn btn-line" href="#p=${encodeURIComponent(p.id)}" data-ai-close>View</a>
          </div>
        </div>
      </article>`;
    }).join('')}</div>` : '';

    const cmpHtml = liveRecs.length >= 2 ? `<div class="ye-cmp-wrap"><table class="ye-cmp-tbl">
      <thead><tr><th>Compare</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<th>${esc(p ? p.name.split('(')[0].trim() : '')}</th>`; }).join('')}</tr></thead>
      <tbody>
        <tr><th>Price</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<td><b>${p ? fmt(p.price) : '—'}</b></td>`; }).join('')}</tr>
        <tr><th>CPU</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<td>${esc(p ? (procOf(p) || p.specs?.Processor || '—') : '—')}</td>`; }).join('')}</tr>
        <tr><th>RAM/SSD</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<td>${p ? `${p.ram ? p.ram + 'G' : '—'}/${p.ssd ? (p.ssd >= 1000 ? (p.ssd / 1000) + 'T' : p.ssd + 'G') : '—'}` : '—'}</td>`; }).join('')}</tr>
        <tr><th>GPU</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<td>${esc(p && eng ? (eng.extractGpuSummary(p) || 'Integrated') : '—')}</td>`; }).join('')}</tr>
        <tr><th>Stock</th>${liveRecs.slice(0, 3).map((rec) => { const p = prodById(rec.id) || rec.product; return `<td>${p ? `${Number(p.stock)} left` : '—'}</td>`; }).join('')}</tr>
      </tbody>
    </table></div>` : '';

    const waHtml = liveRecs.length ? (() => {
      const top = prodById(liveRecs[0].id) || liveRecs[0].product;
      const waNum = String(S().whatsapp || '919921949444').replace(/\D/g, '');
      const txt = `Hello ${shopName()}! Yida Expert suggested *${top.name}* (${fmt(top.price)}). Is it available? Can you share best offer / custom options?`;
      return `<div class="ye-wa-row"><a class="ye-wa-btn" href="https://wa.me/${waNum}?text=${encodeURIComponent(txt)}" target="_blank" rel="noopener">${icon('wa')} Send to Sales on WhatsApp</a></div>`;
    })() : '';

    const chips = Array.isArray(msg.followUpPrompts) ? msg.followUpPrompts.slice(0, 4) : [];
    const chipsHtml = chips.length ? `<div class="ye-chips">${chips.map((qText) => `<button type="button" class="ye-chip" data-ai-followup="${esc(qText)}">${esc(qText)}</button>`).join('')}</div>` : '';
    return cardsHtml + cmpHtml + waHtml + chipsHtml;
  }
  function renderAiModal() {
    const body = $('#aiModalBody');
    const sendBtn = $('#yeSendBtn');
    if (!body) return;
    if (sendBtn) { sendBtn.disabled = aiState.loading; sendBtn.textContent = aiState.loading ? '…' : 'Send'; }
    setYeBadge(aiState.loading ? 'Typing…' : 'Online · Yida Computers Support');

    const html = yeMessages.map((msg) => {
      if (msg.role === 'user') {
        return `<div class="ye-row ye-row-user"><div class="ye-bubble ye-bubble-user">${esc(msg.text)}</div></div>`;
      }
      return `<div class="ye-row ye-row-bot">
        <img class="ye-mini-av" src="img/yida-expert.webp" alt="Yida Expert" width="26" height="26">
        <div class="ye-bubble ye-bubble-bot${msg.warn ? ' warn' : ''}">
          <div>${esc(msg.text)}</div>
          ${renderBotRecsHtml(msg)}
        </div>
      </div>`;
    }).join('');

    const typingHtml = aiState.loading ? `<div class="ye-row ye-row-bot">
      <img class="ye-mini-av" src="img/yida-expert.webp" alt="Yida Expert" width="26" height="26">
      <div class="ye-bubble ye-bubble-bot"><span class="ye-typing" aria-label="Yida Expert is typing"><i></i><i></i><i></i></span></div>
    </div>` : '';

    body.innerHTML = html + typingHtml;
    body.scrollTop = body.scrollHeight;

    $$('[data-ai-followup]', body).forEach((b) => b.addEventListener('click', () => {
      if (aiState.loading) return;
      aiState.query = b.dataset.aiFollowup || '';
      runAiQuery();
    }));
    $$('[data-ai-close]', body).forEach((a) => a.addEventListener('click', () => closeAiModal()));
    $$('[data-ai-add]', body).forEach((btn) => btn.addEventListener('click', () => {
      const id = btn.dataset.aiAdd;
      const p = prodById(id);
      if (!p || Number(p.stock) <= 0) { toast('This product is currently out of stock.', { iconName: 'info' }); return; }
      openCustModal('Confirm Add to Cart', `<p style="margin:0;font-size:13.5px">Add <b>${esc(p.name)}</b> (${fmt(p.price)}) to your cart?</p>
        <div class="ecom-modal-acts"><button type="button" class="btn btn-line" data-mclose>Cancel</button><button type="button" class="btn btn-amber" id="confirmAiAdd">${icon('cart')} Yes, add to cart</button></div>`, (m) => {
        $('#confirmAiAdd', m).addEventListener('click', () => {
          closeCustModal();
          addToCart(id, 1, btn);
        });
      });
    }));
  }
  let yeConvId = '';
  let yeUnsubChat = null;
  let yeSyncBusy = false;

  function teardownYeLiveChat() {
    if (yeUnsubChat) {
      try { yeUnsubChat(); } catch {}
      yeUnsubChat = null;
    }
    yeConvId = '';
  }

  async function syncYeLiveMessages() {
    if (!yeConvId || yeSyncBusy || !Store.currentUser?.()) return;
    yeSyncBusy = true;
    try {
      const res = await Store.getCustomerChatMessages(yeConvId);
      const list = Array.isArray(res?.messages) ? res.messages : [];
      if (!list.length) return;
      // Preserve product cards attached to matching assistant replies in current session
      const cardCache = new Map();
      for (const m of yeMessages) {
        if (m.role === 'bot' && Array.isArray(m.recommendations) && m.recommendations.length && m.text) {
          cardCache.set(String(m.text).slice(0, 120), {
            recommendations: m.recommendations,
            followUpPrompts: m.followUpPrompts || [],
            warn: Boolean(m.warn),
          });
        }
      }
      yeMessages = list.slice(-40).map((m) => {
        const role = m.sender === 'customer' ? 'user' : 'bot';
        const cached = role === 'bot' ? cardCache.get(String(m.message || '').slice(0, 120)) : null;
        return {
          id: m.id,
          role,
          text: m.message,
          at: m.createdAt || '',
          recommendations: cached ? cached.recommendations : [],
          followUpPrompts: cached ? cached.followUpPrompts : [],
          warn: cached ? cached.warn : false,
        };
      });
      saveYeMessages();
      if (!$('#aiModal')?.hidden) renderAiModal();
    } catch {
      // Keep current view silently if offline
    } finally {
      yeSyncBusy = false;
    }
  }

  async function ensureYeLiveChat() {
    const user = Store.currentUser ? Store.currentUser() : null;
    if (!user || !Store.startOrGetChatConversation) return '';
    if (yeConvId) return yeConvId;
    try {
      const conv = await Store.startOrGetChatConversation({
        customerName: custProfile?.name || user.displayName || '',
        customerPhone: custProfile?.phone || '',
      });
      if (!conv?.id) return '';
      yeConvId = conv.id;
      if (yeUnsubChat) { try { yeUnsubChat(); } catch {} }
      yeUnsubChat = Store.subscribeCustomerChat(yeConvId, () => {
        syncYeLiveMessages();
      });
      await syncYeLiveMessages();
      return yeConvId;
    } catch {
      return '';
    }
  }

  async function runAiQuery() {
    const eng = AI_ENG();
    if (!eng || !D || aiState.loading) return;
    const rawQuery = aiState.query.trim();
    const labelParts = [];
    if (aiState.useCase) labelParts.push(aiState.useCase);
    if (aiState.maxBudget) labelParts.push(`under ₹${aiState.maxBudget.toLocaleString('en-IN')}`);
    if (aiState.category) labelParts.push(aiState.category);
    if (aiState.brand) labelParts.push(aiState.brand);
    const displayQuery = rawQuery || (labelParts.length ? `Show best options (${labelParts.join(', ')})` : 'Recommend a computer');

    // Keep short conversation history before adding the new message
    const history = yeMessages
      .filter((m) => !m.isWelcome)
      .slice(-6)
      .map((m) => ({ role: m.role, text: String(m.text || '').slice(0, 260) }));

    const clientMsgId = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const replyClientId = 'a_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);

    yeMessages.push({ role: 'user', text: displayQuery, at: new Date().toISOString() });
    saveYeMessages();
    aiState.loading = true;
    aiState.error = '';
    renderAiModal();

    const liveCatalog = (D.products || []).filter((p) => p && p.active !== false);
    const prefs = {
      useCase: aiState.useCase,
      budgetMin: aiState.minBudget,
      budgetMax: aiState.maxBudget,
      brand: aiState.brand,
      category: aiState.category,
    };
    const edgeUrl = Store.aiAdvisorUrl || '';
    try {
      const user = Store.currentUser ? Store.currentUser() : null;
      let activeConvId = '';
      if (user) {
        activeConvId = await ensureYeLiveChat();
        if (activeConvId && Store.sendCustomerChatMessage) {
          await Store.sendCustomerChatMessage({
            conversationId: activeConvId,
            message: displayQuery,
            clientMsgId,
            customerName: custProfile?.name || user.displayName || '',
            customerPhone: custProfile?.phone || '',
          }).catch(() => {});
        }
      }

      if (!edgeUrl) throw new Error('local');
      const token = Store.getAccessToken ? await Store.getAccessToken() : '';
      if (!token) {
        const local = eng.recommendProducts(liveCatalog, rawQuery || displayQuery, prefs, 3);
        aiState.result = local;
        yeMessages.push({
          role: 'bot',
          text: 'Sign in for full support from Yida Expert! Meanwhile, here are live in-stock catalog matches:',
          recommendations: local.recommendations || [],
          followUpPrompts: ['Compare top 2 options', 'Gaming laptop under ₹80,000', 'Video editing PC'],
          warn: true,
        });
        return;
      }
      const headers = { 'Content-Type': 'application/json' };
      headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(edgeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: rawQuery || displayQuery,
          prefs,
          history,
          ...(activeConvId ? { conversationId: activeConvId, replyClientId } : {}),
        }),
      });
      if (resp.status === 401) {
        const local = eng.recommendProducts(liveCatalog, rawQuery || displayQuery, prefs, 3);
        aiState.result = local;
        yeMessages.push({
          role: 'bot',
          text: 'Sign in for full support from Yida Expert! Meanwhile, here are live in-stock catalog matches:',
          recommendations: local.recommendations || [],
          followUpPrompts: ['Compare top 2 options', 'Gaming laptop under ₹80,000', 'Video editing PC'],
          warn: true,
        });
        return;
      }
      if (resp.status === 429) {
        const errBody = await resp.json().catch(() => ({}));
        yeMessages.push({
          role: 'bot',
          text: errBody?.error || 'You are sending messages too fast. Please wait a moment and try again.',
          recommendations: [],
          followUpPrompts: [],
          warn: true,
        });
        return;
      }
      if (!resp.ok) throw new Error('fallback');
      const data = await resp.json();
      // Backend-enforced handover: when HUMAN_ACTIVE or CLOSED, silently skip AI reply.
      // Owner's reply arrives via Supabase Realtime as "Yida Expert".
      if (data && data.skipped === true) {
        return;
      }
      if (!data || !Array.isArray(data.recommendations)) throw new Error('fallback');
      aiState.result = data;
      yeMessages.push({
        role: 'bot',
        text: data.summary || 'Here are the best in-stock matches I found for you!',
        recommendations: data.showProducts === false ? [] : data.recommendations,
        followUpPrompts: data.followUpPrompts || [],
        warn: data.exactMatches === false || data.usedAlternatives === true,
      });
    } catch {
      const local = eng.recommendProducts(liveCatalog, rawQuery || displayQuery, prefs, 3);
      aiState.result = local;
      yeMessages.push({
        role: 'bot',
        text: local.summary || 'Here are the best in-stock matches from Yida Computers:',
        recommendations: local.recommendations || [],
        followUpPrompts: ['Compare top 2 options', 'Gaming laptop under ₹80,000', 'Video editing PC'],
        warn: local.exactMatches === false || local.usedAlternatives === true,
      });
    } finally {
      aiState.loading = false;
      aiState.query = '';
      saveYeMessages();
      renderAiModal();
      setTimeout(() => $('#aiQueryIn')?.focus(), 40);
    }
  }

  /* ---------- live data ---------- */
  function renderAll() {
    applySettings(); renderCats(); renderBanner(); renderHome(); renderFooterCats(); renderCartCount(); renderWishCount(); updateCustHeader(); updateCompareBar();
    if (view === 'shop') refreshListing(); else if (view === 'product') renderProduct(); else if (view === 'cart') renderCart(); else if (view === 'checkout') renderCheckout();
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
    events(); bannerEvents(); initPwa(); initAiNudge();
    try { D = await Store.init(); }
    catch (e) { console.warn(e); $('#dealsTrack').innerHTML = '<div class="empty"><b>Could not load products</b>Please check your connection and refresh.</div>'; return; }
    Store.onChange((d, why) => { D = d; onData(why); });
    if (Store.onAuthChange) {
      Store.onAuthChange((snap) => {
        if (snap && snap.authReady === false) return;
        syncCustomerStateOnAuth();
      });
    }
    show(parseHash().v);
    onData('init');
    route();
  }
  boot();
})();
