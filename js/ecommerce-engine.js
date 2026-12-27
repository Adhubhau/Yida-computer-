// Shared pure e-commerce domain engine for YIDA Computers.
// Used as an ES module by js/firebase-client.js (and Node tests) and exposed on
// window.YidaEcommerce for js/app.js and js/admin.js.

export const ORDER_STATUSES = Object.freeze([
  'Pending',
  'Payment Verification',
  'Confirmed',
  'Processing',
  'Packed',
  'Shipped',
  'Out for Delivery',
  'Delivered',
  'Cancelled',
  'Return Requested',
  'Returned',
  'Refund Pending',
  'Refunded',
]);

export const PAYMENT_STATUSES = Object.freeze([
  'Pending',
  'Submitted',
  'Verified',
  'Rejected',
  'Refund Pending',
  'Refunded',
]);

export const DELIVERY_METHODS = Object.freeze([
  'Home delivery',
  'Store pickup',
]);

export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  'Pending': Object.freeze(['Payment Verification', 'Confirmed', 'Cancelled']),
  'Payment Verification': Object.freeze(['Confirmed', 'Cancelled', 'Pending']),
  'Confirmed': Object.freeze(['Processing', 'Packed', 'Cancelled']),
  'Processing': Object.freeze(['Packed', 'Shipped', 'Cancelled']),
  'Packed': Object.freeze(['Shipped', 'Out for Delivery', 'Delivered', 'Cancelled']),
  'Shipped': Object.freeze(['Out for Delivery', 'Delivered', 'Returned']),
  'Out for Delivery': Object.freeze(['Delivered', 'Returned']),
  'Delivered': Object.freeze(['Return Requested', 'Returned']),
  'Cancelled': Object.freeze(['Refund Pending', 'Refunded']),
  'Return Requested': Object.freeze(['Returned', 'Delivered', 'Cancelled']),
  'Returned': Object.freeze(['Refund Pending', 'Refunded']),
  'Refund Pending': Object.freeze(['Refunded']),
  'Refunded': Object.freeze([]),
});

export const ALLOWED_PAYMENT_TRANSITIONS = Object.freeze({
  'Pending': Object.freeze(['Submitted', 'Verified', 'Rejected']),
  'Submitted': Object.freeze(['Verified', 'Rejected']),
  'Verified': Object.freeze(['Refund Pending', 'Refunded']),
  'Rejected': Object.freeze(['Submitted', 'Verified']),
  'Refund Pending': Object.freeze(['Refunded']),
  'Refunded': Object.freeze([]),
});

export const CUSTOMER_CANCELLABLE_STATUSES = Object.freeze([
  'Pending',
  'Payment Verification',
]);

export const CUSTOMER_RETURNABLE_STATUSES = Object.freeze([
  'Delivered',
]);

export function canTransitionOrderStatus(fromStatus, toStatus) {
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_ORDER_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function canTransitionPaymentStatus(fromStatus, toStatus) {
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_PAYMENT_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function canCustomerCancelOrder(order) {
  return Boolean(order && CUSTOMER_CANCELLABLE_STATUSES.includes(order.status));
}

export function canCustomerRequestReturn(order) {
  return Boolean(order && CUSTOMER_RETURNABLE_STATUSES.includes(order.status));
}

export function generateOrderId(prefix = 'YIDA', now = new Date()) {
  const cleanPrefix = String(prefix || 'YIDA').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'YIDA';
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length; i++) rand += chars[buf[i] % chars.length];
  } else {
    for (let i = 0; i < 6; i++) rand += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${cleanPrefix}-${y}${m}${d}-${rand}`;
}

export function normalizeUtr(raw) {
  return String(raw == null ? '' : raw).trim().toUpperCase().replace(/\s+/g, '');
}

export function validateUtr(raw) {
  const utr = normalizeUtr(raw);
  if (!utr) return { ok: false, error: 'Enter your UPI UTR / transaction reference ID.' };
  if (utr.length < 6 || utr.length > 40) {
    return { ok: false, error: 'UTR / transaction ID must be between 6 and 40 characters.' };
  }
  if (!/^[A-Z0-9\-_]+$/.test(utr)) {
    return { ok: false, error: 'UTR / transaction ID may only contain letters, numbers, hyphens, or underscores.' };
  }
  return { ok: true, utr };
}

export function validateMobile(raw) {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    return { ok: false, error: 'Enter a valid 10-digit mobile number.' };
  }
  return { ok: true, phone: digits };
}

export function validatePincode(raw) {
  const pin = String(raw == null ? '' : raw).replace(/\D/g, '');
  if (!/^\d{6}$/.test(pin)) {
    return { ok: false, error: 'Enter a valid 6-digit PIN code.' };
  }
  return { ok: true, pincode: pin };
}

export function validateAddress(addr) {
  if (!addr || typeof addr !== 'object') {
    return { ok: false, error: 'Please fill in your delivery address.' };
  }
  const fullName = String(addr.fullName || '').trim().slice(0, 100);
  const mobileRes = validateMobile(addr.phone || '');
  const line1 = String(addr.line1 || '').trim().slice(0, 240);
  const landmark = String(addr.landmark || '').trim().slice(0, 120);
  const city = String(addr.city || '').trim().slice(0, 80);
  const state = String(addr.state || '').trim().slice(0, 80);
  const pinRes = validatePincode(addr.pincode || '');

  if (fullName.length < 2) return { ok: false, error: 'Enter recipient full name.' };
  if (!mobileRes.ok) return { ok: false, error: mobileRes.error };
  if (line1.length < 5) return { ok: false, error: 'Enter complete street / house address.' };
  if (city.length < 2) return { ok: false, error: 'Enter city name.' };
  if (state.length < 2) return { ok: false, error: 'Enter state name.' };
  if (!pinRes.ok) return { ok: false, error: pinRes.error };

  return {
    ok: true,
    address: {
      fullName,
      phone: mobileRes.phone,
      line1,
      landmark,
      city,
      state,
      pincode: pinRes.pincode,
    },
  };
}

export function calculateDeliveryCharge(subtotal, deliveryMethod, paymentSettings = {}) {
  if (deliveryMethod !== 'Home delivery') return 0;
  const flat = Math.max(0, Math.round(Number(paymentSettings?.deliveryCharge) || 0));
  const freeAbove = Math.max(0, Math.round(Number(paymentSettings?.freeDeliveryAbove) || 0));
  if (flat === 0) return 0;
  if (freeAbove > 0 && subtotal >= freeAbove) return 0;
  return flat;
}

/**
 * Recompute authoritative order totals from live catalog product records.
 * Rejects inactive, missing, or insufficient-stock items to prevent overselling and price tampering.
 */
export function calculateOrderTotals(cartItems, productsById, paymentSettings = {}, deliveryMethod = 'Home delivery') {
  const mode = deliveryMethod === 'Store pickup' ? 'Store pickup' : 'Home delivery';
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    return { ok: false, error: 'Your cart is empty.' };
  }
  if (cartItems.length > 50) {
    return { ok: false, error: 'Maximum 50 unique items per order.' };
  }

  const getProd = (id) => {
    if (productsById instanceof Map) return productsById.get(id);
    if (productsById && typeof productsById === 'object') return productsById[id];
    return null;
  };

  const items = [];
  const seen = new Set();
  let mrpTotal = 0;
  let subtotal = 0;
  let itemCount = 0;

  for (const raw of cartItems) {
    if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) continue;
    const id = raw.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);

    const qty = Math.floor(Number(raw.qty));
    if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
      return { ok: false, error: `Invalid quantity for item "${id}".` };
    }

    const p = getProd(id);
    if (!p) {
      return { ok: false, error: `Product "${id}" is no longer available in the catalog.` };
    }
    if (p.active === false) {
      return { ok: false, error: `"${p.name}" is currently unavailable for ordering.` };
    }
    const available = Math.max(0, Math.floor(Number(p.stock) || 0));
    if (available <= 0) {
      return { ok: false, error: `"${p.name}" is currently out of stock.` };
    }
    if (qty > available) {
      return { ok: false, error: `Only ${available} unit(s) available for "${p.name}".` };
    }

    const unitPrice = Math.max(0, Math.round(Number(p.price) || 0));
    const unitMrp = Math.max(unitPrice, Math.round(Number(p.mrp) || unitPrice));
    const lineTotal = unitPrice * qty;
    const lineMrp = unitMrp * qty;

    mrpTotal += lineMrp;
    subtotal += lineTotal;
    itemCount += qty;

    items.push({
      id: p.id,
      sku: String(p.sku || '').slice(0, 64),
      name: String(p.name || 'Product').slice(0, 160),
      brand: String(p.brand || '').slice(0, 80),
      image: Array.isArray(p.images) && typeof p.images[0] === 'string' ? p.images[0].slice(0, 500) : 'favicon.svg',
      price: unitPrice,
      mrp: unitMrp,
      qty,
      lineTotal,
    });
  }

  if (items.length === 0) {
    return { ok: false, error: 'Your cart has no valid orderable items.' };
  }

  const discount = Math.max(0, mrpTotal - subtotal);
  const deliveryCharge = calculateDeliveryCharge(subtotal, mode, paymentSettings);
  const total = subtotal + deliveryCharge;

  return {
    ok: true,
    items,
    itemCount,
    mrpTotal,
    subtotal,
    discount,
    deliveryCharge,
    total,
    deliveryMethod: mode,
  };
}

export function validateUpiId(raw) {
  const upi = String(raw == null ? '' : raw).trim();
  if (!upi) return { ok: true, upiId: '' };
  if (upi.length > 100 || !/^[a-zA-Z0-9._\-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(upi)) {
    return { ok: false, error: 'Enter a valid UPI ID (for example: name@okaxis or merchant@upi).' };
  }
  return { ok: true, upiId: upi };
}

export function buildUpiDeepLink({ upiId, payeeName = 'Yida Computers', amount = 0, orderId = '' } = {}) {
  const check = validateUpiId(upiId);
  if (!check.ok || !check.upiId) return '';
  const cleanName = String(payeeName || 'Yida Computers').trim().slice(0, 80);
  const amt = Math.max(0, Number(amount) || 0).toFixed(2);
  const note = String(orderId ? `Order ${orderId}` : 'Yida Computers Order').slice(0, 80);
  const params = new URLSearchParams({
    pa: check.upiId,
    pn: cleanName,
    am: amt,
    cu: 'INR',
    tn: note,
  });
  return `upi://pay?${params.toString()}`;
}

export function computeOrderStats(orders = []) {
  const list = Array.isArray(orders) ? orders : [];
  const stats = {
    totalOrders: list.length,
    newOrders: 0,
    pendingPayment: 0,
    confirmed: 0,
    processing: 0,
    shipped: 0,
    delivered: 0,
    cancelled: 0,
    returnedRefunded: 0,
    verifiedSales: 0,
  };

  for (const o of list) {
    if (!o || typeof o !== 'object') continue;
    const st = o.status;
    const ps = o.paymentStatus;
    if (st === 'Pending' || st === 'Payment Verification') stats.newOrders++;
    if (ps === 'Pending' || ps === 'Submitted') stats.pendingPayment++;
    if (st === 'Confirmed') stats.confirmed++;
    if (st === 'Processing' || st === 'Packed') stats.processing++;
    if (st === 'Shipped' || st === 'Out for Delivery') stats.shipped++;
    if (st === 'Delivered') stats.delivered++;
    if (st === 'Cancelled') stats.cancelled++;
    if (['Return Requested', 'Returned', 'Refund Pending', 'Refunded'].includes(st)) stats.returnedRefunded++;
    if (ps === 'Verified' && st !== 'Cancelled' && st !== 'Refunded') {
      stats.verifiedSales += Math.max(0, Number(o.total) || 0);
    }
  }
  return stats;
}

export function aggregateOrderRestoreItems(items = []) {
  const list = Array.isArray(items) ? items : [];
  const totals = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId || !/^[a-zA-Z0-9_\-]{1,64}$/.test(rawId)) continue;
    const rawQty = Number(item.qty);
    if (!Number.isFinite(rawQty)) continue;
    const qty = Math.floor(rawQty);
    if (qty <= 0) continue;
    totals.set(rawId, (totals.get(rawId) || 0) + qty);
  }
  return [...totals.entries()].map(([id, qty]) => ({ id, qty }));
}

function clampStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

/**
 * Executes an admin order update inside a Firestore transaction with strict
 * reads-before-writes ordering:
 * 1) Read order, tracking, and (when cancelling with restoreStock) ALL unique product docs.
 * 2) Validate snapshots and compute stock restoration + tracking updates.
 * 3) Perform ALL tx.update() writes only after every read and check finishes.
 */
export async function executeAdminOrderUpdateTx({
  tx,
  orderRef,
  trackingRef,
  getProductRef,
  status,
  cancelReason,
  adminNote,
  courierName,
  trackingNumber,
  trackingUrl = '',
  estimatedDelivery,
  restoreStock = false,
  adminEmail = 'Admin',
  nowIso = new Date().toISOString(),
  serverTimestamp,
}) {
  // Phase 1: ALL transaction reads first
  const [oSnap, tSnap] = await Promise.all([
    tx.get(orderRef),
    tx.get(trackingRef),
  ]);
  if (!oSnap.exists()) throw new Error('Order not found.');

  const live = oSnap.data() || {};
  const nextStatus = status || live.status;

  if (!canTransitionOrderStatus(live.status, nextStatus)) {
    throw new Error(`Invalid status transition from "${live.status}" to "${nextStatus}".`);
  }

  const nextCourier = clampStr(courierName ?? live.courierName ?? '', 100);
  const nextTrackNo = clampStr(trackingNumber ?? live.trackingNumber ?? '', 100);
  const nextEta = clampStr(estimatedDelivery ?? live.estimatedDelivery ?? '', 80);
  const nextNote = clampStr(adminNote ?? live.adminNote ?? '', 800);
  const nextCancelReason = clampStr(cancelReason ?? live.cancelReason ?? '', 400);

  // Prevent duplicate restoration if the order is already Cancelled
  const shouldRestoreStock = Boolean(
    nextStatus === 'Cancelled' &&
    live.status !== 'Cancelled' &&
    restoreStock &&
    Array.isArray(live.items),
  );

  const fetchedProducts = [];
  if (shouldRestoreStock) {
    const uniqueItems = aggregateOrderRestoreItems(live.items);
    const refs = uniqueItems.map((item) => ({
      ...item,
      ref: getProductRef(item.id),
    }));
    const snaps = await Promise.all(refs.map((entry) => tx.get(entry.ref)));
    for (let i = 0; i < refs.length; i++) {
      fetchedProducts.push({ ...refs[i], snap: snaps[i] });
    }
  }

  // Phase 2: Validate all fetched product snapshots & prepare write payloads
  const productUpdates = [];
  const missingProductIds = [];
  for (const entry of fetchedProducts) {
    if (!entry.snap || !entry.snap.exists()) {
      missingProductIds.push(entry.id);
      continue;
    }
    const pData = entry.snap.data() || {};
    const numericStock = Number(pData.stock);
    const currentStock = Number.isFinite(numericStock) ? Math.max(0, Math.floor(numericStock)) : 0;
    const nextStock = Math.min(100000, currentStock + entry.qty);
    const currentRev = Number.isInteger(pData.rev) && pData.rev >= 0 ? pData.rev : 0;
    const nextRev = Math.min(1000000000, currentRev + 1);
    productUpdates.push({
      id: entry.id,
      qty: entry.qty,
      ref: entry.ref,
      previousStock: currentStock,
      nextStock,
      nextRev,
    });
  }

  const orderUpdate = {
    status: nextStatus,
    cancelReason: nextCancelReason,
    adminNote: nextNote,
    courierName: nextCourier,
    trackingNumber: nextTrackNo,
    trackingUrl,
    estimatedDelivery: nextEta,
    updatedAt: serverTimestamp(),
  };

  let trackingUpdate = null;
  if (tSnap && tSnap.exists()) {
    const tData = tSnap.data() || {};
    const evs = Array.isArray(tData.events) ? tData.events.slice(-39) : [];
    let noteText = `Status updated to ${nextStatus}`;
    if (nextStatus === 'Cancelled' && nextCancelReason) noteText += ` — Reason: ${nextCancelReason}`;
    else if (nextTrackNo) noteText += ` (${nextCourier || 'Courier'}: ${nextTrackNo})`;
    if (
      nextStatus !== live.status ||
      nextTrackNo !== (live.trackingNumber || '') ||
      nextCourier !== (live.courierName || '')
    ) {
      evs.push({
        status: nextStatus,
        note: clampStr(noteText, 300),
        by: adminEmail || 'Admin',
        at: nowIso,
      });
    }
    trackingUpdate = {
      currentStatus: nextStatus,
      courierName: nextCourier,
      trackingNumber: nextTrackNo,
      trackingUrl,
      estimatedDelivery: nextEta,
      events: evs,
      updatedAt: serverTimestamp(),
    };
  }

  // Phase 3: ALL transaction writes only (zero tx.get calls allowed here)
  for (const upd of productUpdates) {
    tx.update(upd.ref, {
      stock: upd.nextStock,
      rev: upd.nextRev,
      updatedAt: serverTimestamp(),
    });
  }
  tx.update(orderRef, orderUpdate);
  if (trackingUpdate) {
    tx.update(trackingRef, trackingUpdate);
  }

  return {
    ok: true,
    status: nextStatus,
    stockRestored: productUpdates.length > 0,
    restoredItems: productUpdates.map(({ id, qty, previousStock, nextStock }) => ({
      id,
      qty,
      previousStock,
      nextStock,
    })),
    missingProductIds,
  };
}

if (typeof window !== 'undefined') {
  window.YidaEcommerce = Object.freeze({
    ORDER_STATUSES,
    PAYMENT_STATUSES,
    DELIVERY_METHODS,
    ALLOWED_ORDER_TRANSITIONS,
    ALLOWED_PAYMENT_TRANSITIONS,
    CUSTOMER_CANCELLABLE_STATUSES,
    CUSTOMER_RETURNABLE_STATUSES,
    canTransitionOrderStatus,
    canTransitionPaymentStatus,
    canCustomerCancelOrder,
    canCustomerRequestReturn,
    generateOrderId,
    normalizeUtr,
    validateUtr,
    validateMobile,
    validatePincode,
    validateAddress,
    calculateDeliveryCharge,
    calculateOrderTotals,
    validateUpiId,
    buildUpiDeepLink,
    computeOrderStats,
    aggregateOrderRestoreItems,
    executeAdminOrderUpdateTx,
  });
}
